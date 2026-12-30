import { vi } from 'vitest';
import worker from '../src/worker.js';

const origin = 'https://example.com';

export function createWorkerRuntime() {
  const cache = new Map<string, Response>();
  const pending: Promise<unknown>[] = [];
  const status = vi.fn(async (_request: Request) => new Response(null, { status: 204 }));
  const put = vi.fn(async (key: string, response: Response) => {
    cache.set(key, response.clone());
  });
  vi.stubGlobal('caches', {
    open: async () => ({ match: async (key: string) => cache.get(key)?.clone(), put }),
  });

  return {
    put,
    status,
    wait: () => Promise.all(pending),
    fetch(path: string, headers?: HeadersInit) {
      return worker.fetch(
        new Request(new URL(path, origin), { headers }),
        { SESSION_A: 'test-a', SESSION_B: 'test-b', STATUS: { fetch: status } },
        { waitUntil: (promise) => pending.push(promise) },
      );
    },
  };
}
