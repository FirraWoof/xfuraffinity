import { generateImageEmbed, generateImageTelegramEmbed } from './embedGenerator/imageEmbed.js';
import { generateMessageEmbed, unexpectedErrorEmbed } from './embedGenerator/messageEmbed.js';
import { generateMusicEmbed, generateMusicTelegramEmbed } from './embedGenerator/musicEmbed.js';
import { OpenGraphBuilder } from './embedGenerator/openGraphBuilder.js';
import { generateStoryEmbed, generateStoryTelegramEmbed } from './embedGenerator/storyEmbed.js';
import type { ServerErrorDetail } from './furaffinity/submissionInfo.js';
import { classifyRequester } from './requester.js';
import type { SubmissionSource } from './submissionSource.js';

export type RequestMeta = {
  requester: 'human' | 'telegram' | 'otherBot';
  cached: boolean | null;
  submissionResult: string;
  serverError?: ServerErrorDetail;
  error?: unknown;
};

export type HandlerResult =
  | { type: 'redirect'; url: string; meta: RequestMeta }
  | { type: 'embed'; html: string; meta: RequestMeta };

export function submissionCacheControl(submissionResult: string): string {
  switch (submissionResult) {
    case 'image':
    case 'story':
    case 'music':
    case 'external':
    case 'flash':
    case 'notFound':
      return 'public, max-age=86400';
    case 'serverError':
    case 'unauthenticated':
    case 'blocked':
      return 'public, max-age=60';
    default:
      return 'no-store';
  }
}

export function invalidSubmissionEmbed(): string {
  return generateMessageEmbed('User Error', 'Please use a valid submission URL to generate an embed.');
}

export async function handleSubmission(
  id: number,
  userAgent: string,
  publicUrl: string,
  getSubmission: SubmissionSource,
): Promise<HandlerResult> {
  const requester = classifyRequester(userAgent);

  if (requester === 'human') {
    return {
      type: 'redirect',
      url: `https://www.furaffinity.net/view/${id}`,
      meta: { requester, cached: null, submissionResult: 'redirect' },
    };
  }

  try {
    const { result, cached } = await getSubmission(id);
    const meta: RequestMeta = { requester, cached, submissionResult: result.type };
    const oEmbedUrl = publicUrl ? `${publicUrl}/oembed?id=${id}` : undefined;

    switch (result.type) {
      case 'image': {
        const html =
          requester === 'telegram'
            ? generateImageTelegramEmbed(result.info)
            : generateImageEmbed(result.info, oEmbedUrl);
        return { type: 'embed', html, meta };
      }
      case 'story': {
        const html =
          requester === 'telegram'
            ? generateStoryTelegramEmbed(result.info)
            : generateStoryEmbed(result.info, oEmbedUrl);
        return { type: 'embed', html, meta };
      }
      case 'music': {
        const html =
          requester === 'telegram'
            ? generateMusicTelegramEmbed(result.info)
            : generateMusicEmbed(result.info, oEmbedUrl);
        return { type: 'embed', html, meta };
      }
      case 'external': {
        const { url, title, description, thumbnail } = result.info;
        const builder = new OpenGraphBuilder()
          .withDefaultMetadata()
          .withTwitterCard(thumbnail ? 'summary_large_image' : 'summary')
          .withTitle(title)
          .withDescription(description)
          .withUrl(url);
        if (thumbnail) builder.withImage(thumbnail.url, thumbnail.contentType);
        if (oEmbedUrl && requester !== 'telegram') builder.withOEmbed(oEmbedUrl);
        return { type: 'embed', html: builder.build(), meta };
      }
      case 'flash':
        return {
          type: 'embed',
          html: generateMessageEmbed('Unsupported Submission', 'Flash content cannot be shown as a preview'),
          meta,
        };
      case 'notFound':
        return {
          type: 'embed',
          html: generateMessageEmbed('Not Found', `The submission ${id} was not found on FurAffinity`),
          meta,
        };
      case 'pendingDeletion':
        return {
          type: 'embed',
          html: generateMessageEmbed(
            'Pending Deletion',
            "This submission is pending deletion on FurAffinity at the owner's request.",
          ),
          meta,
        };
      case 'serverError':
        return {
          type: 'embed',
          html: generateMessageEmbed(
            'FA Down',
            "FurAffinity responded with a server error, which means it's probably down at the moment, or encountered an error",
          ),
          meta: { ...meta, serverError: result.detail },
        };
      case 'unauthenticated':
        return {
          type: 'embed',
          html: generateMessageEmbed(
            'Session Expired',
            "FurAffinity has invalidated xfuraffinity's session, please try again later.",
          ),
          meta,
        };
      case 'accountDisabled':
        return {
          type: 'embed',
          html: generateMessageEmbed(
            'Account Disabled',
            'Access to this account and its content has been disabled on FurAffinity',
          ),
          meta,
        };
      case 'blocked':
        return {
          type: 'embed',
          html: generateMessageEmbed('Blocked by FurAffinity', 'FurAffinity is blocking automated access'),
          meta,
        };
      case 'temporarilyOffline':
        return {
          type: 'embed',
          html: generateMessageEmbed(
            'FurAffinity Offline',
            'FurAffinity is temporarily offline. Please try again later.',
          ),
          meta,
        };
    }
  } catch (err) {
    return {
      type: 'embed',
      html: unexpectedErrorEmbed('xfuraffinity Error'),
      meta: { requester, cached: null, submissionResult: 'error', error: err },
    };
  }
}
