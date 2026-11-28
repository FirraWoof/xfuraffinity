import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { ensureCacheDir } from '../src/cache.js';
import { noticeError, recordSubmissionEvent } from '../src/metrics.js';

vi.mock('../src/metrics.js', () => ({
  noticeError: vi.fn(),
  recordSubmissionEvent: vi.fn(),
}));

const fixturesDir = fileURLToPath(new URL('./fixtures', import.meta.url));
const fixture = (name: string) => readFileSync(join(fixturesDir, name), 'utf-8');

const DISCORD_UA = 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)';

const server = setupServer(
  http.get('https://www.furaffinity.net/view/130', () => HttpResponse.text(fixture('unauthenticated.html'))),
  http.get('https://www.furaffinity.net/view/131', () => HttpResponse.text(fixture('blocked.html'))),
  http.get('https://www.furaffinity.net/view/900', () => HttpResponse.error()),
);

let app: FastifyInstance;
let cacheDir: string;

beforeAll(async () => {
  server.listen({ onUnhandledRequest: 'error' });
  cacheDir = await mkdtemp(join(tmpdir(), 'xfuraffinity-observability-test-'));
  await ensureCacheDir(cacheDir);
  app = buildApp({ sessionA: 'test-a', sessionB: 'test-b', port: 0, cacheDir, publicUrl: 'https://example.com' });
  await app.ready();
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(app.log, 'error');
  vi.spyOn(app.log, 'warn');
});

afterEach(() => {
  vi.restoreAllMocks();
  server.resetHandlers();
});

afterAll(async () => {
  server.close();
  await app.close();
  await rm(cacheDir, { recursive: true });
});

describe('expected FurAffinity outcomes', () => {
  it.each([
    ['unauthenticated', 130],
    ['blocked', 131],
  ])('records %s as a SubmissionRequest event without noticing an error', async (submissionResult, id) => {
    const response = await app.inject({ method: 'GET', url: `/view/${id}`, headers: { 'user-agent': DISCORD_UA } });

    expect(response.statusCode).toBe(200);
    expect(recordSubmissionEvent).toHaveBeenCalledTimes(1);
    expect(recordSubmissionEvent).toHaveBeenCalledWith(expect.objectContaining({ submissionId: id, submissionResult }));
    expect(noticeError).not.toHaveBeenCalled();
    expect(app.log.error).not.toHaveBeenCalled();
    expect(app.log.warn).toHaveBeenCalledWith(expect.objectContaining({ submissionResult }), 'request');
  });
});

describe('unexpected request errors', () => {
  it('notices the exception exactly once and still serves the fallback embed', async () => {
    const response = await app.inject({ method: 'GET', url: '/view/900', headers: { 'user-agent': DISCORD_UA } });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toContain('xfuraffinity Error');
    expect(response.body).toContain('An unexpected error occurred');

    expect(noticeError).toHaveBeenCalledTimes(1);
    expect(noticeError).toHaveBeenCalledWith(expect.any(Error));
    expect(recordSubmissionEvent).toHaveBeenCalledTimes(1);
    expect(recordSubmissionEvent).toHaveBeenCalledWith(
      expect.objectContaining({ submissionId: 900, submissionResult: 'error', cached: false }),
    );
    expect(app.log.error).toHaveBeenCalledTimes(1);
  });
});
