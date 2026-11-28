import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export function unexpectedPagesDir(cacheDir: string): string {
  return join(cacheDir, 'unexpected-pages');
}

export async function saveUnexpectedPage(directory: string, submissionId: number, html: string): Promise<string> {
  await mkdir(directory, { recursive: true, mode: 0o700 });

  const timestamp = new Date().toISOString().replaceAll(':', '-');
  const path = join(directory, `submission-${submissionId}-${timestamp}-${randomUUID()}.html`);
  await writeFile(path, html, { encoding: 'utf-8', flag: 'wx', mode: 0o600 });
  return path;
}
