import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/statusWorker.js';

const env = {
  PROBE_ORIGIN: 'https://app.example.com',
  EMBED_PROBE_TOKEN: 'probe-key',
  STATUSPAGE_PUBLISH: 'true',
  STATUSPAGE_ORIGIN: 'https://status.example.com',
  STATUSPAGE_PAGE_ID: 'page',
  STATUSPAGE_COMPONENT_ID: 'embeds',
  STATUSPAGE_API_TOKEN: 'status-key',
};

function summary(status: string, incidents: { status: string }[] = []) {
  return Response.json({ components: [{ id: 'embeds', status }], incidents, scheduled_maintenances: [] });
}

function expectPatch(fetchMock: ReturnType<typeof vi.fn>, call: number, status: string) {
  expect(fetchMock).toHaveBeenNthCalledWith(
    call,
    'https://api.statuspage.io/v1/pages/page/components/embeds',
    expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ component: { status } }),
    }),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('scheduled embed monitoring', () => {
  it('retries a failed probe before changing the service component', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(summary('operational'))
      .mockResolvedValueOnce(new Response(null));
    vi.stubGlobal('fetch', fetchMock);

    await worker.scheduled({}, env);

    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      new URL('https://app.example.com/_probe/embed'),
      expect.objectContaining({ headers: { Authorization: 'Bearer probe-key' }, cache: 'no-store' }),
    );
    expectPatch(fetchMock, 4, 'partial_outage');
  });

  it('restores the component on a successful probe', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ status: 'ok' }))
      .mockResolvedValueOnce(summary('partial_outage'))
      .mockResolvedValueOnce(new Response(null));
    vi.stubGlobal('fetch', fetchMock);

    await worker.scheduled({}, env);

    expectPatch(fetchMock, 3, 'operational');
  });

  it('checks only the embed in dry-run mode', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ status: 'ok' }));
    vi.stubGlobal('fetch', fetchMock);

    await worker.scheduled({}, { ...env, STATUSPAGE_PUBLISH: 'false' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('leaves the page alone during an active incident', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ status: 'ok' }))
      .mockResolvedValueOnce(summary('partial_outage', [{ status: 'investigating' }]));
    vi.stubGlobal('fetch', fetchMock);

    await worker.scheduled({}, env);

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('leaves the page alone if the monitored endpoint is unconfigured', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);

    await worker.scheduled({}, env);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
