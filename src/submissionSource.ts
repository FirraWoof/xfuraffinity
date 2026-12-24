import { fetchSubmissionInfo, type SaveUnexpectedPage, type Session } from './furaffinity/client.js';
import type { SubmissionResult } from './furaffinity/submissionInfo.js';

export const SUBMISSION_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;
const CACHEABLE_TYPES = new Set(['image', 'story', 'music', 'external', 'flash', 'notFound']);

export type SubmissionCache = {
  get(id: number): Promise<SubmissionResult | null>;
  put(id: number, result: SubmissionResult): Promise<void>;
};

export type SubmissionSource = (id: number) => Promise<{ result: SubmissionResult; cached: boolean }>;

export function createSubmissionSource(
  session: Session,
  cache: SubmissionCache,
  saveUnexpectedPage?: SaveUnexpectedPage,
): SubmissionSource {
  return async (id) => {
    const cached = await cache.get(id);
    if (cached) return { result: cached, cached: true };

    const result = await fetchSubmissionInfo(id, session, saveUnexpectedPage);
    if (CACHEABLE_TYPES.has(result.type)) await cache.put(id, result);
    return { result, cached: false };
  };
}
