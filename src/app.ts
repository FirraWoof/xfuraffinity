import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { getCached, setCached } from './cache.js';
import type { Config } from './config.js';
import { unexpectedErrorEmbed } from './embedGenerator/messageEmbed.js';
import { noticeError, recordSubmissionEvent } from './metrics.js';
import { getOEmbed } from './oembed.js';
import { identifyService } from './requester.js';
import { handleSubmission, invalidSubmissionEmbed, submissionCacheControl } from './submissionHandler.js';
import { createSubmissionSource } from './submissionSource.js';
import { saveUnexpectedPage, unexpectedPagesDir } from './unexpectedPages.js';

export function buildApp(config: Config): FastifyInstance {
  const app = Fastify({
    logger: { formatters: { level: (label) => ({ level: label }) } },
    disableRequestLogging: true,
  });
  const getSubmission = createSubmissionSource(
    { a: config.sessionA, b: config.sessionB },
    {
      get: (id) => getCached(config.cacheDir, id),
      put: (id, result) => setCached(config.cacheDir, id, result),
    },
    (id, html) => saveUnexpectedPage(unexpectedPagesDir(config.cacheDir), id, html),
  );

  app.setErrorHandler((error, _req, reply) => {
    noticeError(error);
    app.log.error({ err: error }, 'unhandled fastify error');
    reply.type('text/html; charset=utf-8').send(unexpectedErrorEmbed());
  });

  app.get('/', (_req, reply) => {
    reply.redirect('https://firrawoof.github.io/xfuraffinity/');
  });

  async function handleRoute(req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) {
    const start = Date.now();
    const id = parseInt(req.params.id, 10);
    const country = (req.headers['cf-ipcountry'] as string | undefined) ?? 'unknown';
    const userAgent = req.headers['user-agent'] ?? '';

    if (Number.isNaN(id)) {
      app.log.warn({ url: req.url, country, userAgent }, 'invalid submission id');
      reply.type('text/html; charset=utf-8').send(invalidSubmissionEmbed());
      return;
    }

    const result = await handleSubmission(id, userAgent, config.publicUrl, getSubmission);

    const event = {
      submissionId: id,
      url: req.url,
      requester: result.meta.requester,
      service: identifyService(userAgent),
      userAgent,
      country,
      cached: result.meta.cached ?? false,
      submissionResult: result.meta.submissionResult,
      durationMs: Date.now() - start,
      ...(result.meta.serverError && {
        upstreamStatus: result.meta.serverError.status,
        upstreamStatusText: result.meta.serverError.statusText,
        upstreamCfRay: result.meta.serverError.cfRay ?? undefined,
        upstreamBody: result.meta.serverError.bodySnippet,
      }),
    };

    recordSubmissionEvent(event);

    if (result.meta.error) {
      noticeError(result.meta.error);
      app.log.error({ ...event, err: result.meta.error }, 'request');
    } else if (
      result.meta.submissionResult === 'unauthenticated' ||
      result.meta.submissionResult === 'blocked' ||
      result.meta.submissionResult === 'serverError'
    ) {
      app.log.warn(event, 'request');
    } else {
      app.log.info(event, 'request');
    }

    if (result.type === 'redirect') {
      reply.redirect(result.url);
    } else {
      reply
        .type('text/html; charset=utf-8')
        .header('cache-control', submissionCacheControl(result.meta.submissionResult))
        .send(result.html);
    }
  }

  app.get('/health', (_req, reply) => {
    reply.send({ status: 'ok' });
  });

  app.get('/view/:id', handleRoute);
  app.get('/view/:id/', handleRoute);
  app.get('/full/:id', handleRoute);
  app.get('/full/:id/', handleRoute);

  app.get('/oembed', async (request, reply) => {
    const { id } = request.query as { id?: string };
    const { body, status } = await getOEmbed(id, getSubmission);
    reply.status(status).send(body);
  });

  return app;
}
