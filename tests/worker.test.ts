import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/worker.js';

function runtime(cached?: Response) {
  const requests: Promise<unknown>[] = [];
  const status = vi.fn(async (_request: Request) => new Response(null, { status: 204 }));
  vi.stubGlobal('caches', {
    open: async () => ({ match: async () => cached, put: async () => {} }),
  });
  return {
    status,
    wait: () => Promise.all(requests),
    fetch(path: string) {
      return worker.fetch(
        new Request(`https://app.example.com${path}`),
        { SESSION_A: 'test-a', SESSION_B: 'test-b', STATUS: { fetch: status } },
        { waitUntil: (promise) => requests.push(promise) },
      );
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('Workers upstream observations', () => {
  it.each(['/view/123', '/oembed?id=123'])('reports an upstream 5xx from %s', async (path) => {
    const app = runtime();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 503 })),
    );

    await app.fetch(path);
    await app.wait();

    expect(app.status).toHaveBeenCalledTimes(1);
    expect(await app.status.mock.calls[0][0].text()).toBe('failed');
  });

  it('reports a FurAffinity connection failure', async () => {
    const app = runtime();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connection closed')));

    await app.fetch('/view/123');
    await app.wait();

    expect(app.status).toHaveBeenCalledTimes(1);
    expect(await app.status.mock.calls[0][0].text()).toBe('failed');
  });

  it('leaves the upstream status alone on a cache hit', async () => {
    const app = runtime(Response.json({ type: 'notFound' }));
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);

    await app.fetch('/view/123');
    await app.wait();

    expect(upstream).not.toHaveBeenCalled();
    expect(app.status).not.toHaveBeenCalled();
  });
});
