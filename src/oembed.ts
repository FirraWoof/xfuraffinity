import type { SubmissionResult } from './furaffinity/submissionInfo.js';
import { escapeHtml } from './html.js';
import type { SubmissionSource } from './submissionSource.js';

export async function getOEmbed(idParam: string | undefined, getSubmission: SubmissionSource) {
  const id = parseInt(idParam ?? '', 10);
  if (Number.isNaN(id)) return { status: 400, body: { error: 'Missing or invalid id parameter' } };

  const { result } = await getSubmission(id);
  const body = buildOEmbed(result);
  if (!body) return { status: 404, body: { error: 'Submission not found or not embeddable' } };

  return { status: 200, body };
}

function buildOEmbed(result: SubmissionResult) {
  if (result.type !== 'image' && result.type !== 'story' && result.type !== 'music' && result.type !== 'external')
    return null;

  const common = {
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
    return {
      ...common,
      type: 'video',
      html: `<video controls="controls" width="${width}" height="${height}" poster="${posterUrl}"><source src="${videoUrl}" type="video/mp4" /></video>`,
      width,
      height,
    };
  }

  if (result.type === 'image' && result.info.width !== null && result.info.height !== null) {
    return {
      ...common,
      type: 'photo',
      url: result.info.imageUrl,
      width: result.info.width,
      height: result.info.height,
    };
  }

  return { ...common, type: 'link' };
}
