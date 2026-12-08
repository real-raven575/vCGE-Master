// Uploads the signed Play bundle to a Google Play TESTING track as a DRAFT release (raven575 ask 2026-12-07).
// Runs only in CI's play-sign job (main only, raven575 approves each run in the "play-upload" environment).
// Uses Google's own Android Publisher API v3 with Node's built-in crypto and fetch: no third-party action or package.
//
// Safety rules this file keeps (tests in tests/wrappers.test.mjs):
// - never production: only testing tracks (the service account also has no production right in Play Console);
// - the new release is a DRAFT: nothing reaches testers until raven575 presses "Review release" / "Start rollout";
// - the track's other releases are kept as they are, and testers are never touched (they live in edits.testers,
//   which this file never calls), so the closed-test streak and tester list stay as they were;
// - the service account key is read from an environment variable and never printed.
//
// Usage: PLAY_SERVICE_ACCOUNT_JSON=... node scripts/play-upload.mjs <file.aab> [track]
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const PACKAGE = 'app.vcge.vcge';
export const ALLOWED_TRACKS = ['alpha', 'beta', 'internal'];
const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/' + PACKAGE;
const UPLOAD = 'https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/' + PACKAGE;
const SCOPE = 'https://www.googleapis.com/auth/androidpublisher';

export function checkTrack(track) {
  if (!ALLOWED_TRACKS.includes(track)) throw new Error(`Refusing track "${track}": only testing tracks (${ALLOWED_TRACKS.join(', ')}) are allowed, never production.`);
  return track;
}

export function readServiceAccount(text) {
  let sa;
  try { sa = JSON.parse(text || ''); } catch { throw new Error('PLAY_SERVICE_ACCOUNT_JSON is missing or is not valid JSON.'); }
  if (sa.type !== 'service_account' || !sa.client_email || !sa.private_key) throw new Error('PLAY_SERVICE_ACCOUNT_JSON is not a service account key (needs type, client_email, private_key).');
  return sa;
}

const b64url = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

// A signed JWT (RS256) that Google's token endpoint trades for a one-hour access token.
export function makeAssertion(sa, now = Math.floor(Date.now() / 1000)) {
  const head = b64url({ alg: 'RS256', typ: 'JWT' });
  const body = b64url({ iss: sa.client_email, scope: SCOPE, aud: sa.token_uri || 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(sa.private_key).toString('base64url');
  return `${head}.${body}.${sig}`;
}

// Keeps every release on the track except an old draft, then adds the new draft.
export function nextReleases(track, versionCode, name) {
  const kept = (track?.releases || []).filter(r => r.status !== 'draft');
  return [...kept, { name, versionCodes: [String(versionCode)], status: 'draft' }];
}

export async function upload({ aab, track = 'alpha', saJson, fetch = globalThis.fetch, readFile = readFileSync, log = console.log }) {
  checkTrack(track);
  const sa = readServiceAccount(saJson);
  const call = async (what, url, init = {}) => {
    const res = await fetch(url, init);
    const text = await res.text();
    // Google's error bodies name the problem, never the key; still, cut them short.
    if (!res.ok) throw new Error(`${what} failed: HTTP ${res.status} ${text.slice(0, 400)}`);
    return text ? JSON.parse(text) : {};
  };
  const tok = await call('Sign-in', sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: makeAssertion(sa) }).toString(),
  });
  const auth = { authorization: `Bearer ${tok.access_token}` };
  const json = { ...auth, 'content-type': 'application/json' };

  const edit = await call('Open edit', `${API}/edits`, { method: 'POST', headers: json, body: '{}' });
  const bundle = await call('Upload bundle', `${UPLOAD}/edits/${edit.id}/bundles?uploadType=media`, {
    method: 'POST', headers: { ...auth, 'content-type': 'application/octet-stream' }, body: readFile(aab),
  });
  log(`Uploaded bundle: version code ${bundle.versionCode}`);
  const current = await call('Read track', `${API}/edits/${edit.id}/tracks/${track}`, { headers: auth });
  const releases = nextReleases(current, bundle.versionCode, `A${bundle.versionCode}`);
  await call('Set draft release', `${API}/edits/${edit.id}/tracks/${track}`, {
    method: 'PUT', headers: json, body: JSON.stringify({ track, releases }),
  });
  await call('Save edit', `${API}/edits/${edit.id}:commit`, { method: 'POST', headers: auth });
  log(`Draft release A${bundle.versionCode} is on the ${track} track. Nothing reaches testers until it is reviewed and rolled out in Play Console.`);
  return { versionCode: bundle.versionCode, releases };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [aab, track = 'alpha'] = process.argv.slice(2);
  if (!aab) { console.error('Usage: node scripts/play-upload.mjs <file.aab> [track]'); process.exit(2); }
  upload({ aab, track, saJson: process.env.PLAY_SERVICE_ACCOUNT_JSON })
    .catch(e => { console.error(e.message); process.exit(1); });
}
