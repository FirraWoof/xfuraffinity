import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { getCached, setCached } from './cache.js';
import type { Config } from './config.js';
import { generateMessageEmbed } from './embedGenerator/messageEmbed.js';
import { fetchSubmissionInfo } from './furaffinity/client.js';
import { escapeHtml } from './html.js';
import { noticeError, recordSubmissionEvent } from './metrics.js';
import { identifyService } from './requester.js';
import { handleSubmission } from './submissionHandler.js';
import { unexpectedPagesDir } from './unexpectedPages.js';

function cacheControl(submissionResult: string | null): string {
  switch (submissionResult) {
    case 'image':
    case 'story':
    case 'music':
    case 'flash':
    case 'notFound':
      return 'public, max-age=86400';
    case 'serverError':
    case 'unauthenticated':
    case 'blocked':
      return 'public, max-age=60';
    default:
      // Unexpected errors — don't let anything cache these
      return 'no-store';
  }
}

export function buildApp(config: Config): FastifyInstance {
  const app = Fastify({
    logger: { formatters: { level: (label) => ({ level: label }) } },
    disableRequestLogging: true,
  });

  app.setErrorHandler((error, _req, reply) => {
    noticeError(error);
    app.log.error({ err: error }, 'unhandled fastify error');
    reply
      .type('text/html; charset=utf-8')
      .send(
        generateMessageEmbed(
          'Error',
          'An unexpected error occurred. Please report this at github.com/FirraWoof/xfuraffinity',
        ),
      );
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
      reply
        .type('text/html; charset=utf-8')
        .send(generateMessageEmbed('User Error', 'Please use a valid submission URL to generate an embed.'));
      return;
    }

    const result = await handleSubmission(id, userAgent, config);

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
        .header('cache-control', cacheControl(result.meta.submissionResult))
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
    const { id: idStr } = request.query as { id?: string };
    const id = parseInt(idStr ?? '', 10);

    if (Number.isNaN(id)) {
      reply.status(400).send({ error: 'Missing or invalid id parameter' });
      return;
    }

    const cached = await getCached(config.cacheDir, id);
    const result =
      cached ??
      (await fetchSubmissionInfo(id, { a: config.sessionA, b: config.sessionB }, unexpectedPagesDir(config.cacheDir)));
    if (!cached) await setCached(config.cacheDir, id, result);

    if (result.type !== 'image' && result.type !== 'story' && result.type !== 'music') {
      reply.status(404).send({ error: 'Submission not found or not embeddable' });
      return;
    }

    const oEmbed = {
      version: '1.0',
      title: result.info.title,
      author_name: result.info.artistName,
      author_url: result.info.artistUrl,
      provider_name: 'FurAffinity',
      provider_url: 'https://www.furaffinity.net',
    };

    if (result.type === 'image' && result.info.contentType === 'video/mp4') {
      const width = result.info.width ?? 640;
      const height = result.info.height ?? 360;
      const videoUrl = escapeHtml(result.info.imageUrl);
      const posterUrl = escapeHtml(result.info.thumbnailUrl);
      reply.type('application/json').send({
        ...oEmbed,
        type: 'video',
        html: `<video controls="controls" width="${width}" height="${height}" poster="${posterUrl}"><source src="${videoUrl}" type="video/mp4" /></video>`,
        width,
        height,
      });
      return;
    }

    if (result.type === 'image' && result.info.width !== null && result.info.height !== null) {
      reply.type('application/json').send({
        ...oEmbed,
        type: 'photo',
        url: result.info.imageUrl,
        width: result.info.width,
        height: result.info.height,
      });
      return;
    }

    reply.type('application/json').send({ ...oEmbed, type: 'link' });
  });

  return app;
}
