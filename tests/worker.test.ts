import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkerRuntime } from './workerRuntime.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Workers upstream observations', () => {
  it.each(['/view/123', '/oembed?id=123'])('reports an upstream 5xx from %s', async (path) => {
    const app = createWorkerRuntime();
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
    const app = createWorkerRuntime();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connection closed')));

    const response = await app.fetch('/view/123');
    await app.wait();

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.text()).toContain('An unexpected error occurred');
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'SubmissionRequest',
        submissionId: 123,
        submissionResult: 'error',
        cached: false,
      }),
      expect.any(Error),
    );
    expect(app.status).toHaveBeenCalledTimes(1);
    expect(await app.status.mock.calls[0][0].text()).toBe('failed');
  });

  it.each([
    ['unauthenticated', '<title>Login Required</title>'],
    ['blocked', '<form id="challenge-form"></form>'],
  ])('logs a %s preview as an upstream warning', async (submissionResult, html) => {
    const app = createWorkerRuntime();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', async () => new Response(html));

    const response = await app.fetch('/view/123');
    await app.wait();

    expect(response.status).toBe(200);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'SubmissionRequest', submissionId: 123, submissionResult }),
    );
    expect(error).not.toHaveBeenCalled();
  });

  it('leaves the upstream status alone on a cache hit', async () => {
    const app = createWorkerRuntime();
    await app.put('https://example.com/__submission-cache/123', Response.json({ type: 'notFound' }));
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);

    await app.fetch('/view/123');
    await app.wait();

    expect(upstream).not.toHaveBeenCalled();
    expect(app.status).not.toHaveBeenCalled();
  });

  it('serves a pending-deletion notice without treating it as an upstream failure', async () => {
    const notice = `
      <section class="aligncenter notice-message">
        <div class="section-body alignleft">
          <h2>System Message</h2>
          <p>The page you are trying to reach is currently pending deletion by a request from its owner.</p>
        </div>
      </section>`;
    const app = createWorkerRuntime();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', async () => new Response(notice));

    try {
      const preview = await app.fetch('/view/123/', { 'User-Agent': 'TelegramBot (like TwitterBot)' });
      const oEmbed = await app.fetch('/oembed?id=123');
      await app.wait();

      expect(preview.status).toBe(200);
      expect(preview.headers.get('Cache-Control')).toBe('no-store');
      expect(await preview.text()).toContain('Pending Deletion');
      expect(oEmbed.status).toBe(404);
      expect(app.put).not.toHaveBeenCalled();
      expect(app.status).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});

describe('Workers submission diagnostics', () => {
  it.each([
    ['/view/123/', 'preview'],
    ['/oembed?id=123', 'oembed'],
  ])('records the original upstream notice and response for %s', async (path, route) => {
    const app = createWorkerRuntime();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const html = `
      <meta property="og:title" content="Private submission title">
      <meta property="og:description" content="Private submission description">
      <div id="standardpage">
        <section class="notice-message">
          <div class="section-body">
            <h2>System Message</h2>
            <p>This content is rated Mature or Adult. You must log in to view it.</p>
            <p>Contact user@example.test or see https://example.test/?token=private.</p>
            <p hidden>Private hidden content</p>
          </div>
        </section>
      </div>`;
    vi.stubGlobal('fetch', async () => {
      const response = new Response(html, {
        headers: { 'Content-Type': 'text/html; charset=UTF-8', 'CF-Ray': 'abc123-YYZ' },
      });
      Object.defineProperty(response, 'url', { value: 'https://www.furaffinity.net/view/123?private=secret' });
      return response;
    });

    try {
      const response = await app.fetch(path);

      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(await response.text()).toContain('An unexpected error occurred');
      expect(error).toHaveBeenCalledTimes(1);
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'SubmissionRequest',
          route,
          submissionId: 123,
          submissionResult: 'error',
          parseFailure: 'missing fields (url, thumbnail, artist)',
          upstreamStatus: 200,
          upstreamHost: 'www.furaffinity.net',
          upstreamContentType: 'text/html',
          upstreamCfRay: 'abc123-YYZ',
          upstreamChallenge: false,
          upstreamBodyLength: html.length,
          upstreamSystemNotice: expect.stringContaining('You must log in to view it.'),
        }),
        expect.any(Error),
      );
      expect(JSON.stringify(error.mock.calls)).not.toMatch(/Private |secret|private|example\.test/);
      expect(app.put).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});
