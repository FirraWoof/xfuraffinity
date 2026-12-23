import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';

const [origin, submission, canonicalOrigin = origin] = process.argv.slice(2);
const base = new URL(origin);
const sample = submission ?? '61378430';
const request = (path, options) =>
  fetch(new URL(path, base), { redirect: 'manual', signal: AbortSignal.timeout(10_000), ...options });

let health;
for (let attempt = 0; attempt < 20; attempt++) {
  try {
    health = await request('/health');
    if (health.ok) break;
    await health.body?.cancel();
  } catch {
    // The local server or a new Worker deployment may still be starting.
  }
  await setTimeout(1000);
}
assert.equal(health?.status, 200, 'Worker health check');
assert.deepEqual(await health.json(), { status: 'ok' });

const browser = await request(`/view/${sample}`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
assert.equal(browser.status, 302);
assert.equal(browser.headers.get('location'), `https://www.furaffinity.net/view/${sample}`);

const invalid = await request('/oembed');
assert.equal(invalid.status, 400);
assert.equal((await request('/_probe/embed')).status, 404);

if (submission) {
  const embed = await request(`/view/${sample}`, { headers: { 'User-Agent': 'Discordbot/2.0' } });
  assert.equal(embed.status, 200);
  const html = await embed.text();
  assert.ok(html.includes('property="og:image"'), 'Submission image is present');
  assert.ok(
    html.includes(`${new URL(canonicalOrigin).origin}/oembed?id=${sample}`),
    'oEmbed discovery points to the canonical host',
  );

  const response = await request(`/oembed?id=${sample}`);
  assert.equal(response.status, 200);
  const photo = await response.json();
  assert.equal(photo.type, 'photo');
  assert.equal(new URL(photo.url).hostname, 'd.furaffinity.net');
  assert.ok(photo.width > 0 && photo.height > 0);
}

console.log(`Worker smoke checks passed for ${base.origin}`);
