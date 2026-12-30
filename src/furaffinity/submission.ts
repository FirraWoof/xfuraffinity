import * as cheerio from 'cheerio';
import { stripBbcode } from './bbcode.js';
import { cleanDescriptionHtml, plainToHtml } from './description.js';
import type { ExternalInfo, SubmissionInfo } from './submissionInfo.js';

type SubmissionPageInfo = Omit<SubmissionInfo, 'sizeBytes' | 'contentType' | 'width' | 'height'>;
type CommonPageInfo = Omit<SubmissionPageInfo, 'imageUrl'>;
type StoryPageInfo = CommonPageInfo & { contentUrl: string; extension: string };
type MusicPageInfo = CommonPageInfo & { audioUrl: string };

export type SubmissionPageResult =
  | { type: 'image'; info: SubmissionPageInfo }
  | { type: 'story'; info: StoryPageInfo }
  | { type: 'music'; info: MusicPageInfo }
  | { type: 'external'; info: ExternalInfo }
  | { type: 'flash' }
  | { type: 'notFound' }
  | { type: 'pendingDeletion' }
  | { type: 'unauthenticated' }
  | { type: 'accountDisabled' }
  | { type: 'blocked' }
  | { type: 'temporarilyOffline' };

const SUBMISSION_NOT_FOUND_TEXT = 'not in our database';
const PENDING_DELETION_TEXT = 'pending deletion by a request from its owner';
const UNAUTHENTICATED_TEXT = 'please log in';
const LOGIN_REQUIRED_TITLE = 'login required';
const ACCOUNT_DISABLED_TITLE = 'account disabled';
const FA_OFFLINE_TITLE = 'temporarily offline';
const CLOUDFLARE_JS_REQUIRED_TEXT = 'enable javascript and cookies to continue';
const CLOUDFLARE_CHECKING_TEXT = 'checking your browser';

export class SubmissionPageParseError extends Error {
  readonly #systemNotice?: string;

  constructor(
    readonly reason: string,
    systemNotice?: string,
  ) {
    super(`Failed to parse submission page: ${reason}`);
    this.#systemNotice = systemNotice;
  }

  get systemNotice(): string | undefined {
    return this.#systemNotice;
  }
}

function readSystemNotice($: cheerio.CheerioAPI): string | undefined {
  const notice = $('#standardpage section.notice-message .section-body').first().clone();
  if (notice.find('h2').first().text().trim() !== 'System Message') return undefined;

  notice.find('h2, script, style, [hidden], .alignright').remove();
  return (
    notice
      .text()
      .replace(/https?:\/\/[^\s<>]+|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '[redacted]')
      .replace(/\b(a|b|token|session|password)\s*=\s*[^\s;]+/gi, '$1=[redacted]')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 240) || undefined
  );
}

function externalThumbnail(src: string | undefined, contentType: string | undefined): ExternalInfo['thumbnail'] {
  if (!src || !URL.canParse(src, 'https://www.furaffinity.net')) return null;
  if (contentType !== 'image/jpeg' && contentType !== 'image/png' && contentType !== 'image/gif') return null;

  const url = new URL(src, 'https://www.furaffinity.net');
  if (url.origin !== 'https://t.furaffinity.net' && url.origin !== 'https://d.furaffinity.net') return null;
  if (url.pathname === '/' || url.username || url.password) return null;
  return { url: url.href, contentType };
}

export function parseSubmissionPage(html: string): SubmissionPageResult {
  const $ = cheerio.load(html);
  const parseError = (reason: string) => new SubmissionPageParseError(reason, readSystemNotice($));

  if ($('#challenge-form').length > 0) {
    return { type: 'blocked' };
  }

  const pageText = $.root().text().toLowerCase();
  if (pageText.includes(CLOUDFLARE_JS_REQUIRED_TEXT) || pageText.includes(CLOUDFLARE_CHECKING_TEXT)) {
    return { type: 'blocked' };
  }

  // Check for login required page (expired/invalid session)
  const pageTitle = $('title').text().toLowerCase();
  if (pageTitle.startsWith(LOGIN_REQUIRED_TITLE)) {
    return { type: 'unauthenticated' };
  }
  if (pageTitle.startsWith(ACCOUNT_DISABLED_TITLE)) {
    return { type: 'accountDisabled' };
  }
  if (pageTitle.includes(FA_OFFLINE_TITLE)) {
    return { type: 'temporarilyOffline' };
  }

  const noticeText = $('.notice-message .section-body').text().replace(/\s+/g, ' ').toLowerCase();
  if (noticeText.includes(PENDING_DELETION_TEXT)) {
    return { type: 'pendingDeletion' };
  }

  const sectionBodyText = $('.section-body').text();
  if (sectionBodyText.includes(SUBMISSION_NOT_FOUND_TEXT)) {
    return { type: 'notFound' };
  }
  if (sectionBodyText.toLowerCase().includes(UNAUTHENTICATED_TEXT)) {
    return { type: 'unauthenticated' };
  }

  if ($('#flash_embed').length > 0) {
    return { type: 'flash' };
  }

  const url = $('meta[property*="og:url"]').attr('content');
  const title = $('meta[property*="og:title"]').attr('content');
  const rawDescription = $('meta[property*="og:description"]').attr('content');
  const newArtistLink = $('.submission-description-artist .c-usernameBlockSimple a[href^="/user/"]').first();
  const artistLink = newArtistLink.length ? newArtistLink : $('.submission-id-sub-container a[href^="/user/"]').first(); // fallback old layout
  const artistName = artistLink.text().trim();
  const artistHref = artistLink.attr('href');
  const script = $('script[data-content-type]').first();
  const faContentType = script.attr('data-content-type');
  const thumbnailSrc = $('#submissionImg').attr('data-preview-src');

  if (
    !url ||
    !title ||
    rawDescription === undefined ||
    (!thumbnailSrc && faContentType !== 'embed') ||
    !artistName ||
    !artistHref
  ) {
    const missing = [
      !url && 'url',
      !title && 'title',
      rawDescription === undefined && 'description',
      !thumbnailSrc && faContentType !== 'embed' && 'thumbnail',
      (!artistName || !artistHref) && 'artist',
    ].filter(Boolean);
    throw parseError(`missing fields (${missing.join(', ')})`);
  }

  const description = stripBbcode(rawDescription);
  const artistUrl = `https://www.furaffinity.net${artistHref}`;
  if (faContentType === 'embed') {
    return {
      type: 'external',
      info: {
        url,
        title,
        description,
        artistName,
        artistUrl,
        thumbnail: externalThumbnail(script.attr('data-thumbnail-src'), script.attr('data-thumbnail-mimetype')),
      },
    };
  }

  const viewCountText =
    $('.submission-page-stats div[title="Views"] div').first().text().trim() || $('div.views span').first().text(); // fallback old layout
  const commentCountText =
    $('.submission-page-stats div[title="Comments"] div').first().text().trim() ||
    $('section.stats-container div.comments span').first().text();
  const faveCountText =
    $('.submission-page-stats div[title="Favorites"] div').first().text().trim() ||
    $('div.favorites span').first().text();
  const descriptionTextEl = $('.submission-description-text').first();
  const descriptionHtml = descriptionTextEl.length
    ? cleanDescriptionHtml(descriptionTextEl.html() ?? '')
    : plainToHtml(description);

  const viewCount = parseInt(viewCountText, 10);
  const commentCount = parseInt(commentCountText, 10);
  const faveCount = parseInt(faveCountText, 10);

  if (Number.isNaN(viewCount) || Number.isNaN(commentCount) || Number.isNaN(faveCount)) {
    const invalid = [
      Number.isNaN(viewCount) && 'views',
      Number.isNaN(commentCount) && 'comments',
      Number.isNaN(faveCount) && 'faves',
    ].filter(Boolean);
    throw parseError(`invalid counts (${invalid.join(', ')})`);
  }

  const commonInfo: CommonPageInfo = {
    url,
    title,
    description,
    descriptionHtml,
    viewCount,
    commentCount,
    faveCount,
    thumbnailUrl: `https:${thumbnailSrc}`,
    artistName,
    artistUrl,
  };

  if (faContentType === 'music') {
    const audioSrc = $('#c-musicPlayer_inner').attr('src');
    if (!audioSrc) {
      throw parseError('missing audio URL');
    }
    return { type: 'music', info: { ...commonInfo, audioUrl: `https:${audioSrc}` } };
  }

  if (faContentType === 'text') {
    const contentUrl = script.attr('data-content-url');
    const extension = script.attr('data-content-extension');
    if (!contentUrl || !extension) {
      throw parseError('missing story content URL or extension');
    }
    return { type: 'story', info: { ...commonInfo, contentUrl: `https:${contentUrl}`, extension } };
  }

  // New FA layout: Download button in #submission-options
  const downloadHref =
    $('#submission-options a[href^="//d.furaffinity.net"]').attr('href') || $('div.download a').attr('href'); // fallback old layout
  if (!downloadHref) {
    throw parseError('missing download URL');
  }

  return {
    type: 'image',
    info: { ...commonInfo, imageUrl: `https:${downloadHref}` },
  };
}
