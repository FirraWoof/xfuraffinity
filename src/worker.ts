import { unexpectedErrorEmbed } from './embedGenerator/messageEmbed.js';
import { fetchSubmissionInfo } from './furaffinity/client.js';
import type { SubmissionResult } from './furaffinity/submissionInfo.js';
import { getOEmbed } from './oembed.js';
import { identifyService } from './requester.js';
import { handleSubmission, invalidSubmissionEmbed, submissionCacheControl } from './submissionHandler.js';
import { createSubmissionSource, SUBMISSION_CACHE_TTL_SECONDS, type SubmissionCache } from './submissionSource.js';

type WorkerEnv = {
  SESSION_A?: string;
  SESSION_B?: string;
  PUBLIC_URL?: string;
  EMBED_PROBE_TOKEN?: string;
  EMBED_PROBE_SUBMISSION?: string;
};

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

async function checkEmbed(request: Request, env: WorkerEnv): Promise<Response> {
  const headers = { 'Cache-Control': 'no-store' };
  if (!env.EMBED_PROBE_TOKEN || request.headers.get('Authorization') !== `Bearer ${env.EMBED_PROBE_TOKEN}`) {
    return new Response(null, { status: 404, headers });
  }

  const id = Number(env.EMBED_PROBE_SUBMISSION);
  if (!env.SESSION_A || !env.SESSION_B || !Number.isSafeInteger(id) || id <= 0) {
    return Response.json({ status: 'unconfigured' }, { status: 503, headers });
  }

  try {
    const result = await fetchSubmissionInfo(id, { a: env.SESSION_A, b: env.SESSION_B });
    const healthy =
      result.type === 'image' &&
      result.info.contentType.startsWith('image/') &&
      result.info.width !== null &&
      result.info.height !== null;
    if (healthy) return Response.json({ status: 'ok' }, { headers });

    return Response.json({ status: 'failed', outcome: result.type }, { status: 502, headers });
  } catch (error) {
    console.error('Embed probe failed', error);
    return Response.json({ status: 'failed', outcome: 'error' }, { status: 502, headers });
  }
}

async function handleRequest(request: Request, env: WorkerEnv): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return notFound(request, url);
  }
  if (url.pathname === '/') return Response.redirect('https://firrawoof.github.io/xfuraffinity/');
  if (url.pathname === '/_probe/embed' && request.method === 'GET') return checkEmbed(request, env);

  const viewRoute = /^\/(?:view|full)\/([^/]+)\/?$/.exec(url.pathname);
  if (!viewRoute && url.pathname !== '/oembed' && url.pathname !== '/health') {
    return notFound(request, url);
  }
  if (!env.SESSION_A || !env.SESSION_B) {
    return Response.json({ status: 'unconfigured' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  if (url.pathname === '/health') return Response.json({ status: 'ok' });

  const publicUrl = env.PUBLIC_URL ?? url.origin;
  const getSubmission = createSubmissionSource({ a: env.SESSION_A, b: env.SESSION_B }, edgeCache(url.origin));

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
    console.error(event, meta.error);
  } else if (['blocked', 'unauthenticated', 'serverError', 'temporarilyOffline'].includes(meta.submissionResult)) {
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
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    let response: Response;
    try {
      response = await handleRequest(request, env);
    } catch (error) {
      console.error('Unexpected request error', error);
      response = embedResponse(unexpectedErrorEmbed());
    }
    return request.method === 'HEAD' ? new Response(null, response) : response;
  },
};
