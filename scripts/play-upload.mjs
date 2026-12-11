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
// Release notes (raven575 2026-12-09): store/play-release-notes/<language>.txt, e.g. en-US.txt, go with every upload.
// Each file says what changed since the last build testers got; Play allows 500 characters per language.
//
// Usage: PLAY_SERVICE_ACCOUNT_JSON=... node scripts/play-upload.mjs <file.aab> [track] [notes folder]
import { createSign } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';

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

// The release name raven575 uses in Play Console (e.g. "775 (0.8.1)"): version code, then the app version.
export const releaseName = (versionCode, versionName) => versionName ? `${versionCode} (${versionName})` : String(versionCode);
export const appVersion = (read = (f) => readFileSync(f, 'utf8')) => JSON.parse(read('src-tauri/tauri.conf.json')).version;

export const NOTES_DIR = 'store/play-release-notes';
export const NOTES_MAX = 500;

// Reads <language>.txt files into Play's releaseNotes list. A missing folder means no notes; a bad file stops the upload.
export function readNotes(dir, { exists = existsSync, list = readdirSync, read = (f) => readFileSync(f, 'utf8') } = {}) {
  if (!exists(dir)) return [];
  return list(dir).filter(f => f.endsWith('.txt')).sort().map(f => {
    const language = f.slice(0, -4);
    if (!/^[a-z]{2,3}(-[A-Z]{2})?$/.test(language)) throw new Error(`Release notes file "${f}" must be named like en-US.txt.`);
    const text = read(`${dir}/${f}`).trim();
    if (!text) throw new Error(`Release notes ${f} is empty.`);
    if ([...text].length > NOTES_MAX) throw new Error(`Release notes ${f} is ${[...text].length} characters; Play allows ${NOTES_MAX}.`);
    return { language, text };
  });
}

// Keeps every release on the track except an old draft, then adds the new draft.
export function nextReleases(track, versionCode, name, notes = []) {
  const kept = (track?.releases || []).filter(r => r.status !== 'draft');
  const draft = { name, versionCodes: [String(versionCode)], status: 'draft' };
  if (notes.length) draft.releaseNotes = notes;
  return [...kept, draft];
}

export async function upload({ aab, track = 'alpha', saJson, notes = [], versionName = '', fetch = globalThis.fetch, readFile = readFileSync, log = console.log }) {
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
  const releases = nextReleases(current, bundle.versionCode, releaseName(bundle.versionCode, versionName), notes);
  log(notes.length ? `Release notes: ${notes.map(n => n.language).join(', ')}` : 'No release notes (none in the repo).');
  await call('Set draft release', `${API}/edits/${edit.id}/tracks/${track}`, {
    method: 'PUT', headers: json, body: JSON.stringify({ track, releases }),
  });
  await call('Save edit', `${API}/edits/${edit.id}:commit`, { method: 'POST', headers: auth });
  log(`Draft release ${releaseName(bundle.versionCode, versionName)} is on the ${track} track. Nothing reaches testers until it is reviewed and rolled out in Play Console.`);
  return { versionCode: bundle.versionCode, releases };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [aab, track = 'alpha', notesDir = NOTES_DIR] = process.argv.slice(2);
  if (!aab) { console.error('Usage: node scripts/play-upload.mjs <file.aab> [track]'); process.exit(2); }
  Promise.resolve().then(() => upload({ aab, track, saJson: process.env.PLAY_SERVICE_ACCOUNT_JSON, notes: readNotes(notesDir), versionName: appVersion() }))
    .catch(e => { console.error(e.message); process.exit(1); });
}
