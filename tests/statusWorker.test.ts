import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { HealthState } from '../src/statusWorker.js';

const env = {
  HEALTH_STATE: { getByName: vi.fn() },
  STATUSPAGE_PUBLISH: 'true',
  STATUSPAGE_ORIGIN: 'https://status.example.com',
  STATUSPAGE_PAGE_ID: 'page',
  STATUSPAGE_COMPONENT_ID: 'embeds',
  STATUSPAGE_API_TOKEN: 'status-key',
};

function createHealthState(config = env) {
  const data = new Map<string, unknown>();
  return new HealthState(
    {
      storage: {
        async get<T>(key: string) {
          return data.get(key) as T | undefined;
        },
        async put(key, value) {
          data.set(key, structuredClone(value));
        },
      },
      blockConcurrencyWhile: (callback) => callback(),
    },
    config,
  );
}

function observation(outcome: string) {
  return new Request('https://status.internal/observations', { method: 'POST', body: outcome });
}

function summary(status: string, incidents: { status: string }[] = []) {
  return Response.json({ components: [{ id: 'embeds', status }], incidents, scheduled_maintenances: [] });
}

function expectPatch(fetchMock: ReturnType<typeof vi.fn>, status: string) {
  expect(fetchMock).toHaveBeenCalledWith(
    'https://api.statuspage.io/v1/pages/page/components/embeds',
    expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ component: { status } }) }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('observed embed health', () => {
  it('performs a single status update after two recent failures', async () => {
    const state = createHealthState();
    const fetchMock = vi.fn().mockResolvedValueOnce(summary('operational')).mockResolvedValueOnce(new Response(null));
    vi.stubGlobal('fetch', fetchMock);

    await state.fetch(observation('failed'));
    expect(fetchMock).not.toHaveBeenCalled();
    await state.fetch(observation('failed'));
    await state.fetch(observation('failed'));

    expectPatch(fetchMock, 'partial_outage');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not combine failures observed more than five minutes apart', async () => {
    const state = createHealthState();
    const clock = vi.spyOn(Date, 'now').mockReturnValueOnce(0).mockReturnValueOnce(301_000);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await state.fetch(observation('failed'));
    await state.fetch(observation('failed'));

    expect(clock).toHaveBeenCalledTimes(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('restores the component after two recent successful uncached requests', async () => {
    const state = createHealthState();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(summary('partial_outage'))
      .mockResolvedValueOnce(new Response(null));
    vi.stubGlobal('fetch', fetchMock);

    await state.fetch(observation('healthy'));
    await state.fetch(observation('healthy'));

    expectPatch(fetchMock, 'operational');
  });

  it('records dry-run observations without calling Statuspage', async () => {
    const config = { ...env, STATUSPAGE_PUBLISH: 'false' };
    const state = createHealthState(config);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    config.HEALTH_STATE.getByName.mockReturnValue(state);

    await worker.fetch(observation('failed'), config);
    const response = await worker.fetch(observation('failed'), config);

    expect(response.status).toBe(204);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps observation state separate for each Statuspage component', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    const getByName = vi.fn().mockReturnValue({ fetch });
    const config = { ...env, HEALTH_STATE: { getByName } };

    await worker.fetch(observation('healthy'), { ...config, STATUSPAGE_COMPONENT_ID: 'upstream' });
    await worker.fetch(observation('healthy'), { ...config, STATUSPAGE_COMPONENT_ID: 'service' });

    expect(getByName.mock.calls).toEqual([['statuspage:upstream'], ['statuspage:service']]);
  });

  it('leaves the page alone during an active incident', async () => {
    const state = createHealthState();
    const fetchMock = vi.fn().mockResolvedValueOnce(summary('partial_outage', [{ status: 'investigating' }]));
    vi.stubGlobal('fetch', fetchMock);

    await state.fetch(observation('healthy'));
    await state.fetch(observation('healthy'));

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
