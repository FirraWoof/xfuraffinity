import { guessContentType, sniffContentType } from './contentType.js';
import { parseImageDimensions } from './imageDimensions.js';
import { parseSubmissionPage, SubmissionPageParseError, type SubmissionPageResult } from './submission.js';
import type { AudioContentType, ContentType, SubmissionResult } from './submissionInfo.js';

export type Session = { a: string; b: string };
export type SaveUnexpectedPage = (id: number, html: string) => Promise<string>;

export class FurAffinityConnectionError extends Error {
  constructor(cause: unknown) {
    super('Could not reach FurAffinity', { cause });
  }
}

export class FurAffinityPageError extends Error {
  constructor(
    readonly diagnostics: {
      submissionId: number;
      parseFailure: string;
      upstreamStatus: number;
      upstreamHost: string;
      upstreamContentType?: string;
      upstreamCfRay?: string;
      upstreamChallenge: boolean;
      upstreamBodyLength: number;
      upstreamSystemNotice?: string;
    },
    cause: unknown,
  ) {
    super(`Failed to parse submission page: ${diagnostics.parseFailure}`, { cause });
  }
}

const BASE_URL = 'https://www.furaffinity.net';
const MEDIA_ORIGIN = 'https://d.furaffinity.net';

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-User': '?1',
  'Upgrade-Insecure-Requests': '1',
};

export async function fetchSubmissionInfo(
  id: number,
  session: Session,
  saveUnexpectedPage?: SaveUnexpectedPage,
): Promise<SubmissionResult> {
  const submissionUrl = `${BASE_URL}/view/${id}`;
  const cookieHeader = `a=${session.a}; b=${session.b}`;

  const response = await fetchWithSession(submissionUrl, BASE_URL, cookieHeader).catch((error) => {
    throw new FurAffinityConnectionError(error);
  });

  if (response.status >= 500) {
    return {
      type: 'serverError',
      detail: {
        status: response.status,
        statusText: response.statusText,
        cfRay: response.headers.get('cf-ray'),
        bodySnippet: await readBodySnippet(response),
      },
    };
  }

  const html = await response.text();
  let result: SubmissionPageResult;
  try {
    result = parseSubmissionPage(html);
  } catch (err) {
    const pageFailure = err instanceof SubmissionPageParseError ? err : undefined;
    const finalUrl = new URL(response.url || submissionUrl);
    const parseError = new FurAffinityPageError(
      {
        submissionId: id,
        parseFailure: pageFailure?.reason ?? 'unexpected parser error',
        upstreamStatus: response.status,
        upstreamHost: finalUrl.hostname,
        upstreamContentType: response.headers.get('content-type')?.split(';')[0].trim().slice(0, 80),
        upstreamCfRay: response.headers.get('cf-ray')?.slice(0, 40),
        upstreamChallenge: response.headers.get('cf-mitigated') === 'challenge',
        upstreamBodyLength: html.length,
        upstreamSystemNotice: finalUrl.origin === BASE_URL ? pageFailure?.systemNotice : undefined,
      },
      err,
    );
    if (saveUnexpectedPage) {
      try {
        Object.assign(parseError, { unexpectedPagePath: await saveUnexpectedPage(id, html) });
      } catch (saveErr) {
        Object.assign(parseError, {
          unexpectedPageSaveError: saveErr instanceof Error ? saveErr.message : String(saveErr),
        });
      }
    }
    throw parseError;
  }

  if (result.type === 'image') {
    const { sizeBytes, contentType, width, height } = await fetchImageMeta(result.info.imageUrl, cookieHeader);
    return { type: 'image', info: { ...result.info, sizeBytes, contentType, width, height } };
  }

  if (result.type === 'story') {
    const excerpt = result.info.extension === 'txt' ? await fetchTextExcerpt(result.info.contentUrl) : null;
    return { type: 'story', info: { ...result.info, excerpt } };
  }

  if (result.type === 'music') {
    const { audioContentType, audioSizeBytes } = await fetchAudioMeta(result.info.audioUrl);
    return { type: 'music', info: { ...result.info, audioContentType, audioSizeBytes } };
  }

  return result;
}

const IMAGE_HEADER_BYTES = 65536;

async function fetchWithSession(url: string, origin: string, cookie: string, extraHeaders?: Record<string, string>) {
  const headers = { ...BROWSER_HEADERS, ...extraHeaders };
  const options = { cache: 'no-store', signal: AbortSignal.timeout(10_000) } as const;
  let target = new URL(url);
  for (let redirects = 0; redirects <= 20; redirects++) {
    if (target.origin !== origin) return fetch(target, { ...options, headers });

    // Workers can forward a Cookie header across origins when following redirects automatically.
    const response = await fetch(target, { ...options, headers: { ...headers, Cookie: cookie }, redirect: 'manual' });
    const location = response.headers.get('location');
    if (!location || ![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    target = new URL(location, target);
  }
  throw new Error('Too many redirects from FurAffinity');
}

async function fetchImageMeta(
  imageUrl: string,
  cookieHeader: string,
): Promise<{ sizeBytes: number | null; contentType: ContentType; width: number | null; height: number | null }> {
  const response = await fetchWithSession(imageUrl, MEDIA_ORIGIN, cookieHeader, {
    Range: `bytes=0-${IMAGE_HEADER_BYTES - 1}`,
  });

  const sizeBytes = parseImageSize(response);
  const header = await readPrefix(response, IMAGE_HEADER_BYTES);
  const contentType = parseContentType(header, response, imageUrl);
  const dimensions = parseImageDimensions(header, contentType);

  return { sizeBytes, contentType, width: dimensions?.width ?? null, height: dimensions?.height ?? null };
}

function parseImageSize(response: Response): number | null {
  const total = response.headers.get('content-range')?.split('/')[1];
  const parsedTotal = total ? parseInt(total, 10) : NaN;
  if (!Number.isNaN(parsedTotal)) return parsedTotal;

  const contentLength = response.headers.get('content-length');
  const parsed = contentLength ? parseInt(contentLength, 10) : NaN;
  return Number.isNaN(parsed) ? null : parsed;
}

async function readPrefix(response: Response, maxBytes: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);

  const chunks: Buffer[] = [];
  let received = 0;
  while (received < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    received += value.length;
  }
  await reader.cancel();
  return Buffer.concat(chunks);
}

function parseContentType(bytes: Buffer, response: Response, imageUrl: string): ContentType {
  const sniffed = sniffContentType(bytes);
  if (sniffed) return sniffed;

  const header = response.headers.get('content-type');
  const mimeType = header?.split(';')[0].trim();
  if (mimeType === 'image/jpeg' || mimeType === 'image/png' || mimeType === 'image/gif' || mimeType === 'video/mp4') {
    return mimeType;
  }

  const fallback = guessContentType(imageUrl);
  if (fallback.isErr()) {
    throw new Error(
      `Could not determine content type for ${imageUrl} (status=${response.status}, content-type=${header}): ${fallback.error}`,
    );
  }
  return fallback.value;
}

async function fetchTextExcerpt(contentUrl: string): Promise<string> {
  const response = await fetch(contentUrl, {
    headers: { Range: 'bytes=0-2048' },
  });

  const text = await response.text();
  return trimToWordBoundary(text.trim(), 400);
}

function trimToWordBoundary(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const trimmed = text.slice(0, maxLen);
  const lastSpace = trimmed.lastIndexOf(' ');
  return lastSpace > 0 ? `${trimmed.slice(0, lastSpace)}…` : `${trimmed}…`;
}

async function fetchAudioMeta(
  audioUrl: string,
): Promise<{ audioContentType: AudioContentType; audioSizeBytes: number }> {
  const response = await fetch(audioUrl, { method: 'HEAD' });

  const contentLength = response.headers.get('content-length');
  if (!contentLength) {
    throw new Error(`content-length header missing from HEAD ${audioUrl}`);
  }

  const sizeBytes = parseInt(contentLength, 10);
  if (Number.isNaN(sizeBytes)) {
    throw new Error(`Could not parse content-length "${contentLength}" from HEAD ${audioUrl}`);
  }

  const mimeType = response.headers.get('content-type')?.split(';')[0].trim();
  if (!isAudioContentType(mimeType)) {
    throw new Error(`Unexpected audio content type "${mimeType}" from HEAD ${audioUrl}`);
  }

  return { audioContentType: mimeType, audioSizeBytes: sizeBytes };
}

async function readBodySnippet(response: Response, maxLen = 500): Promise<string> {
  try {
    const text = await response.text();
    return text.slice(0, maxLen).replace(/\s+/g, ' ').trim();
  } catch {
    return '<failed to read body>';
  }
}

function isAudioContentType(mimeType: string | undefined): mimeType is AudioContentType {
  return (
    mimeType === 'audio/mpeg' ||
    mimeType === 'audio/ogg' ||
    mimeType === 'audio/wav' ||
    mimeType === 'audio/flac' ||
    mimeType === 'audio/mp4'
  );
}
