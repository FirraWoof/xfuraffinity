import { unexpectedErrorEmbed } from './embedGenerator/messageEmbed.js';
import { FurAffinityConnectionError, FurAffinityPageError } from './furaffinity/client.js';
import type { SubmissionResult } from './furaffinity/submissionInfo.js';
import { getOEmbed } from './oembed.js';
import { identifyService } from './requester.js';
import { handleSubmission, invalidSubmissionEmbed, submissionCacheControl } from './submissionHandler.js';
import {
  createSubmissionSource,
  SUBMISSION_CACHE_TTL_SECONDS,
  type SubmissionCache,
  type SubmissionSource,
} from './submissionSource.js';

type WorkerEnv = {
  SESSION_A?: string;
  SESSION_B?: string;
  PUBLIC_URL?: string;
  STATUS?: { fetch(request: Request): Promise<Response> };
};

type WorkerContext = { waitUntil(promise: Promise<unknown>): void };
const UPSTREAM_FAILURES = new Set(['blocked', 'unauthenticated', 'serverError', 'temporarilyOffline']);
const EMBEDDABLE = new Set(['image', 'story', 'music', 'external']);

function edgeCache(origin: string): SubmissionCache {
  let cache: Promise<Cache> | undefined;
  const open = () => (cache ??= caches.open('xfuraffinity-submissions-v1'));
  const key = (id: number) => `${origin}/__submission-cache/${id}`;

  return {
    async get(id) {
      try {
        const response = await (await open()).match(key(id));
        return response ? ((await response.json()) as SubmissionResult) : null;
      } catch {
        return null;
      }
    },
    async put(id, result) {
      try {
        await (await open()).put(
          key(id),
          Response.json(result, { headers: { 'Cache-Control': `max-age=${SUBMISSION_CACHE_TTL_SECONDS}` } }),
        );
      } catch (error) {
        console.warn('Submission cache write failed', error);
      }
    },
  };
}

function embedResponse(html: string, cacheControl = 'no-store'): Response {
  return new Response(html, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': cacheControl, Vary: 'User-Agent' },
  });
}

function observeSubmissions(read: SubmissionSource, status: WorkerEnv['STATUS'], ctx: WorkerContext): SubmissionSource {
  if (!status) return read;

  const report = (outcome: 'healthy' | 'failed', reason: string) => {
    const event = { event: 'FurAffinityObservation', outcome, reason };
    if (outcome === 'failed') console.warn(event);
    else console.info(event);
    const notification = new Request('https://status.internal/observations', {
      method: 'POST',
      body: outcome,
    });
    ctx.waitUntil(
      status
        .fetch(notification)
        .then(async (response) => {
          await response.body?.cancel();
          if (!response.ok) throw new Error(`Status Worker returned HTTP ${response.status}`);
        })
        .catch((error: unknown) => console.error('Could not record FurAffinity observation', error)),
    );
  };

  return async (id) => {
    try {
      const submission = await read(id);
      if (!submission.cached) {
        const type = submission.result.type;
        if (UPSTREAM_FAILURES.has(type)) report('failed', type);
        else if (EMBEDDABLE.has(type)) report('healthy', type);
      }
      return submission;
    } catch (error) {
      if (error instanceof FurAffinityConnectionError) report('failed', 'connectionError');
      throw error;
    }
  };
}

async function handleRequest(request: Request, env: WorkerEnv, ctx: WorkerContext): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return notFound(request, url);
  }
  if (url.pathname === '/') return Response.redirect('https://firrawoof.github.io/xfuraffinity/');

  const viewRoute = /^\/(?:view|full)\/([^/]+)\/?$/.exec(url.pathname);
  if (!viewRoute && url.pathname !== '/oembed' && url.pathname !== '/health') {
    return notFound(request, url);
  }
  if (!env.SESSION_A || !env.SESSION_B) {
    return Response.json({ status: 'unconfigured' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  if (url.pathname === '/health') return Response.json({ status: 'ok' });

  const publicUrl = env.PUBLIC_URL ?? url.origin;
  const source = createSubmissionSource({ a: env.SESSION_A, b: env.SESSION_B }, edgeCache(url.origin));
  const getSubmission = observeSubmissions(source, env.STATUS, ctx);

  if (!viewRoute) {
    const { status, body } = await getOEmbed(url.searchParams.get('id') ?? undefined, getSubmission);
    return Response.json(body, { status });
  }

  let id: number;
  try {
    id = parseInt(decodeURIComponent(viewRoute[1]), 10);
  } catch {
    return new Response(null, { status: 400 });
  }
  if (Number.isNaN(id)) return embedResponse(invalidSubmissionEmbed());

  const start = Date.now();
  const userAgent = request.headers.get('User-Agent') ?? '';
  const { meta, ...result } = await handleSubmission(id, userAgent, publicUrl, getSubmission);
  const event = {
    event: 'SubmissionRequest',
    route: 'preview',
    submissionId: id,
    requester: meta.requester,
    service: identifyService(userAgent),
    country: request.headers.get('CF-IPCountry') ?? 'unknown',
    cached: meta.cached ?? false,
    submissionResult: meta.submissionResult,
    durationMs: Date.now() - start,
    upstreamStatus: meta.serverError?.status,
    upstreamCfRay: meta.serverError?.cfRay,
  };
  if (meta.error) {
    const diagnostics = meta.error instanceof FurAffinityPageError ? meta.error.diagnostics : undefined;
    console.error({ ...event, ...diagnostics }, meta.error);
  } else if (UPSTREAM_FAILURES.has(meta.submissionResult)) {
    console.warn(event);
  } else {
    console.info(event);
  }

  if (result.type === 'redirect') {
    return new Response(null, { status: 302, headers: { Location: result.url, Vary: 'User-Agent' } });
  }
  return embedResponse(result.html, submissionCacheControl(meta.submissionResult));
}

function notFound(request: Request, url: URL): Response {
  return Response.json(
    {
      message: `Route ${request.method}:${url.pathname}${url.search} not found`,
      error: 'Not Found',
      statusCode: 404,
    },
    { status: 404 },
  );
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: WorkerContext): Promise<Response> {
    let response: Response;
    try {
      response = await handleRequest(request, env, ctx);
    } catch (error) {
      if (error instanceof FurAffinityPageError) {
        console.error(
          { event: 'SubmissionRequest', route: 'oembed', submissionResult: 'error', ...error.diagnostics },
          error,
        );
      } else {
        console.error('Unexpected request error', error);
      }
      response = embedResponse(unexpectedErrorEmbed());
    }
    return request.method === 'HEAD' ? new Response(null, response) : response;
  },
};
