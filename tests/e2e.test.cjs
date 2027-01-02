// vCGE end-to-end tests in a headless browser (`npm run test:e2e`).
// Needs devDependencies (`npm install`) and the browser for Playwright (`npx playwright install chromium`).
// SERVE_DIR=dist runs the same suite against the Vite build (`npm run build` first).
// VCGE_BROWSER picks the browser: chromium (default), firefox, webkit, or the branded chrome / msedge.
// VCGE_DEVICE makes it a phone, by Playwright device name (e.g. "iPhone 15" with webkit, "Galaxy S24" with chromium).
// The edition is read from the served index.html (the plain branch sets <html data-edition="plain">); VCGE_EDITION=plain
// runs the plain edition from the working branch by adding that attribute to every page load (test only).
const path = require('path'), fs = require('fs'), { spawn } = require('child_process');
const playwright = require('playwright');
const jsQR = require('jsqr');

const ROOT = path.resolve(__dirname, '..');
const PORT = String(18000 + Math.floor(Math.random() * 2000));
const ORIGIN = `http://localhost:${PORT}/`;
const FORCE_PLAIN = process.env.VCGE_EDITION === 'plain';
let EDITION_PLAIN = FORCE_PLAIN;   // settled once the server is up
// The 0.8 shelf (raven575, 2026-11-02): <html data-shelf="on"> switches the earlier flourishes off; their checks become "stays off" checks
let SHELVED = false;

// The sample contacts as the edition under test lists them (card3dView.js PRESETS / PLAIN_PRESETS): first, last, company
const SAMPLES_BRANDED = [['Shutout', 'the Box Turtle'], ['Ghost', 'the Raccoon'], ['Iris', 'the Lynx'], ['Glyph', 'the Owl'], ['Pidge', 'the Octopus'], ['Flipside', 'the Chameleon'],
  ['Checkers', 'the Zebra'], ['Airlock', 'the Falcon'], ['Tally', 'the Hamster'], ['Cornerstone', 'the Elephant']].map(n => [...n, 'Team vCGE']);
const SAMPLES_PLAIN = [['Avery', 'Collins', 'Northwind Design'], ['Jordan', 'Patel', 'Brightline Legal'], ['Maya', 'Rivera', 'Rivera Photography'],
  ['Samuel', 'Okafor', 'Lakeside Clinic'], ['Priya', 'Nair', 'Harbor Logistics'], ['Lena', 'Fischer', 'Fischer and Co.'], ['Marcus', 'Chen', 'Summit Realty'],
  ['Grace', 'Thompson', 'Oakridge Bank'], ['Rosa', 'Delgado', 'Delgado Bookkeeping'], ['Daniel', 'Brooks', 'Brooks Consulting']];
const ANIMALS = ['🐢', '🦝', '🐈', '🦉', '🐙', '🦎', '🦓', '🦅', '🐹', '🐘'];
const samples = () => (EDITION_PLAIN ? SAMPLES_PLAIN : SAMPLES_BRANDED);
const samplePrompt = () => (EDITION_PLAIN ? 'Sample contact' : 'Sample vCGE pilot contact');
const sampleList = () => [samplePrompt(), ...samples().map(([f, l, o], i) => (EDITION_PLAIN ? `${f} ${l}, ${o}` : `${ANIMALS[i]} ${f} ${l}`))].join('|');

// Renders a business card image in the page so OCR runs on real pixels.
// `blur` (px, the Gaussian's standard deviation) simulates a shaky or out-of-focus photo. The blur is computed here
// (three box blurs) rather than with the canvas `filter`, which WebKit ignores, so every engine gets the same photo.
async function renderCardImage(page, blur = 0, logo = false) {
  const dataUrl = await page.evaluate(([blur, logo]) => {
    const c = document.createElement('canvas'); c.width = 1050; c.height = 600;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#111';
    const lines = [['bold 56px Arial', 'Maria Gonzalez'], ['34px Arial', 'Director of Engineering'], ['34px Arial', 'Northwind Systems'],
      ['30px Arial', '+1 (312) 555-0147'], ['30px Arial', 'maria.gonzalez@northwind.com'], ['30px Arial', 'https://northwind.com'],
      ['30px Arial', '233 South Wacker Drive'], ['30px Arial', 'Chicago, IL 60606']];
    let y = 80; for (const [f, t] of lines) { x.font = f; x.fillText(t, 70, y); y += f.startsWith('bold') ? 80 : 62; }
    // A made-up logo (the logo guess tests): a red disc with a white bar, top right, clear of the lines
    if (logo) { x.fillStyle = '#c8102e'; x.beginPath(); x.arc(890, 150, 85, 0, Math.PI * 2); x.fill(); x.fillStyle = '#fff'; x.fillRect(845, 135, 90, 30); x.fillStyle = '#111'; }
    if (blur) {
      const w = c.width, h = c.height, img = x.getImageData(0, 0, w, h);
      let g = new Float32Array(w * h).map((_, i) => img.data[i * 4]);
      const at = (a, i, n) => a[Math.min(n - 1, Math.max(0, i))];
      const box = (a, r) => {   // separable running-sum box blur, edges clamped
        const t = new Float32Array(a.length), o = new Float32Array(a.length), n = 2 * r + 1;
        for (let yy = 0; yy < h; yy++) {
          const row = a.subarray(yy * w, yy * w + w); let s = 0;
          for (let k = -r; k <= r; k++) s += at(row, k, w);
          for (let xx = 0; xx < w; xx++) { t[yy * w + xx] = s / n; s += at(row, xx + r + 1, w) - at(row, xx - r, w); }
        }
        for (let xx = 0; xx < w; xx++) {
          const col = (i) => t[Math.min(h - 1, Math.max(0, i)) * w + xx]; let s = 0;
          for (let k = -r; k <= r; k++) s += col(k);
          for (let yy = 0; yy < h; yy++) { o[yy * w + xx] = s / n; s += col(yy + r + 1) - col(yy - r); }
        }
        return o;
      };
      // Box widths whose three passes approximate a Gaussian of this standard deviation.
      let wl = Math.floor(Math.sqrt(4 * blur * blur + 1)); if (wl % 2 === 0) wl--;
      const m = Math.round((12 * blur * blur - 3 * wl * wl - 12 * wl - 9) / (-4 * wl - 4));
      for (let i = 0; i < 3; i++) g = box(g, ((i < m ? wl : wl + 2) - 1) / 2);
      for (let i = 0; i < w * h; i++) img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = g[i];
      x.putImageData(img, 0, 0);
    }
    return c.toDataURL('image/png');
  }, [blur, logo]);
  return { name: 'card.png', mimeType: 'image/png', buffer: Buffer.from(dataUrl.split(',')[1], 'base64') };
}

// Renders the card's top lines upside down and mirrored: sharp strokes the reader can't make words of (a stand-in for
// the handwriting-style card raven575 read on 2026-10-22, which was sharp but got "too blurry").
async function renderMirroredCard(page) {
  const dataUrl = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 1050; c.height = 600;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#111';
    // Mirrored left to right: no quarter turn makes it readable (an upside-down card is read since Play 695's turn retry)
    x.translate(c.width, 0); x.scale(-1, 1);
    const lines = [['bold 56px Arial', 'Maria Gonzalez'], ['34px Arial', 'Director of Engineering'], ['30px Arial', '+1 (312) 555-0147'], ['30px Arial', 'maria.gonzalez@northwind.com']];
    let y = 120; for (const [f, t] of lines) { x.font = f; x.fillText(t, 70, y); y += 110; }
    return c.toDataURL('image/png');
  });
  return { name: 'mirrored.png', mimeType: 'image/png', buffer: Buffer.from(dataUrl.split(',')[1], 'base64') };
}

// raven575's phone run (2026-12-07): a two-column staffing card (contact lines left, a bulleted services list right),
// shot sideways on a grey desk. A made-up card: no real company, number or address.
async function renderSidewaysListCard(page) {
  const dataUrl = await page.evaluate(() => {
    const card = document.createElement('canvas'); card.width = 1050; card.height = 600;
    const x = card.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 1050, 600); x.fillStyle = '#111';
    const left = [['bold 64px Arial', 'Nexpoint', 95], ['bold 24px Arial', 'STAFFING PARTNERS', 140], ['30px Arial', '616.555.0142', 230],
      ['26px Arial', 'grandrapidsmi@nexpointstaff.com', 300], ['26px Arial', 'nexpointstaff.com/grandrapidsmi', 340],
      ['26px Arial', '4410 Maple Court Suite B Grand Rapids', 420], ['26px Arial', 'MI 49503', 460]];
    for (const [f, t, y] of left) { x.font = f; x.fillText(t, 50, y); }
    const right = [['bold 26px Arial', 'SERVICES INCLUDE:', 95], ['26px Arial', '• Light Industrial', 160], ['26px Arial', '• Direct Hire', 210],
      ['26px Arial', '• Office Services', 260], ['26px Arial', '• Skilled Trades', 310]];
    for (const [f, t, y] of right) { x.font = f; x.fillText(t, 680, y); }
    // The photo: the card turned a quarter (sideways) on a grey desk, portrait like a phone holds it
    const c = document.createElement('canvas'); c.width = 900; c.height = 1300;
    const p = c.getContext('2d'); p.fillStyle = '#6b7280'; p.fillRect(0, 0, c.width, c.height);
    p.translate(c.width / 2, c.height / 2); p.rotate(-Math.PI / 2); p.drawImage(card, -525, -300);
    return c.toDataURL('image/png');
  });
  return { name: 'sideways-list.png', mimeType: 'image/png', buffer: Buffer.from(dataUrl.split(',')[1], 'base64') };
}

// Renders the same card rotated and sheared on a grey background (a crooked photo) and returns the card's corners.
async function renderSkewedCard(page) {
  const { dataUrl, corners } = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 1600; c.height = 1200;
    const x = c.getContext('2d'); x.fillStyle = '#6b7280'; x.fillRect(0, 0, c.width, c.height);
    const m = new DOMMatrix().translate(820, 600).rotate(-24).skewX(-12).translate(-525, -300);
    x.setTransform(m);
    x.fillStyle = '#fff'; x.fillRect(0, 0, 1050, 600); x.fillStyle = '#111';
    const lines = [['bold 56px Arial', 'Maria Gonzalez'], ['34px Arial', 'Director of Engineering'], ['34px Arial', 'Northwind Systems'],
      ['30px Arial', '+1 (312) 555-0147'], ['30px Arial', 'maria.gonzalez@northwind.com'], ['30px Arial', 'https://northwind.com'],
      ['30px Arial', '233 South Wacker Drive'], ['30px Arial', 'Chicago, IL 60606']];
    let y = 80; for (const [f, t] of lines) { x.font = f; x.fillText(t, 70, y); y += f.startsWith('bold') ? 80 : 62; }
    const corners = [[0, 0], [1050, 0], [1050, 600], [0, 600]].map(([px, py]) => { const p = m.transformPoint({ x: px, y: py }); return { x: p.x, y: p.y }; });
    return { dataUrl: c.toDataURL('image/png'), corners };
  });
  return { file: { name: 'crooked.png', mimeType: 'image/png', buffer: Buffer.from(dataUrl.split(',')[1], 'base64') }, corners };
}

// Whether a control shows on its own screen (0.8 shell: the other screens are hidden while one is in view, so this
// looks only at the control and its boxes up to its screen)
const onScreen = (page, sel) => page.$eval(sel, el => { for (let e = el; e && !e.classList.contains('deck-card'); e = e.parentElement) { const c = getComputedStyle(e); if (c.display === 'none' || c.visibility === 'hidden') return false; } return true; }).catch(() => false);

// Drags each crop handle onto a point given in the photo's own pixels.
// Waits until the screen in view has finished sliding in (positions measured after this hold).
const deckSettled = (page) => page.waitForFunction(() => {
  const t = document.getElementById('deck'), c = document.querySelector('.deck-card.is-current');
  return !!c && !c.hidden && t.dataset.deck === 'still' && !c.getAnimations().length;
});

async function dragCorners(page, corners) {
  await deckSettled(page);
  const box = await page.locator('#reviewImage').boundingBox();
  const natural = await page.$eval('#reviewImage', i => ({ w: i.naturalWidth, h: i.naturalHeight }));
  for (let i = 0; i < 4; i++) {
    const h = await page.locator(`[data-corner="${i}"]`).boundingBox();
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2); await page.mouse.down();
    await page.mouse.move(box.x + corners[i].x / natural.w * box.width, box.y + corners[i].y / natural.h * box.height, { steps: 5 });
    await page.mouse.up();
  }
}

// Typed rows of a list ('phone' | 'email' | 'website') as [{ type, value }].
const rows = (page, id) => page.evaluate((id) => Array.from(document.getElementById(`${id}List`).children)
  .map((_, i) => ({ type: document.getElementById(`${id}Type${i}`).value, value: document.getElementById(`${id}Value${i}`).value })), id);
const rowValue = async (page, id, type) => ((await rows(page, id)).find(r => r.type === type) || {}).value;
// Proceed on the Read card: the review text blinks out first (MOD04), then the deck moves to Fields and the form fills.
// The card's spin runs in JS (26 fps steps); waits for it to settle on a face.
const settled = (page) => page.waitForFunction(() => !/moving|drag/.test(document.getElementById('card3DFlipper').dataset.spin || ''), null, { timeout: 3000 });
// Where a read stopped (the Read card's label, the wash, which dialog, prompt or toast is up, and the reader's last log
// lines), for the message of a check that waited for a read in vain.
const readStage = (page) => page.evaluate(() => {
  const v = (id) => { const e = document.getElementById(id); return !!e && !!(e.offsetWidth || e.offsetHeight); };
  const bar = document.getElementById('ocrProgressBar'), toast = document.getElementById('toastMessage');
  return 'read stopped at ' + JSON.stringify({ card: document.documentElement.dataset.card, label: (document.getElementById('ocrProgressLabel') || {}).textContent,
    wash: bar && bar.getAttribute('aria-valuenow'), reading: v('ocrProgress'), review: v('ocrStepText'), timeoutPrompt: v('ocrTimeoutModal'), retakePrompt: v('ocrRetakeNotice'),
    toast: toast && toast.textContent, log: (window.__readerLog || []).slice(-16) });   // 16: a crash, its retry's start-up and the retry's end (job 137281776598 showed only the retry)
}).catch(e => 'read stage unknown: ' + e.message);
// Waits up to 90 s for a read to end at `sel`; if it does not, the error says where the read stopped.
async function readEnds(page, sel = '#ocrStepText') {
  try { await page.waitForSelector(sel, { state: 'visible', timeout: 90000 }); }
  catch (e) { throw new Error(`${e.message}\n${await readStage(page)}`); }
}
// The toast's Undo is tapped only once the toast has landed: it slides in over 0.26 s, and since Play 562 finding 10 it
// slides down over the screen's content, so a tap mid-slide on the slow iPhone job hit the Details form under it
// (job 137879315210). Waits on the toast's own transition ending, not a clock.
const toastUndo = async (page) => {
  await page.waitForFunction(() => { const t = document.getElementById('toast'), a = document.getElementById('toastAction');
    return t && a && !t.classList.contains('opacity-0') && !a.classList.contains('hidden') && t.getAnimations().length === 0; }, null, { timeout: 5000 }).catch(() => {});
  await page.click('#toastAction');
};
const proceed = async (page) => { await page.click('#dockNext'); await page.waitForSelector('#cropReviewModal', { state: 'hidden', timeout: 5000 }); };

async function decodeQr(page) {
  const qr = await page.evaluate(() => { const c = document.getElementById('qrCanvas'); return { w: c.width, h: c.height, data: Array.from(c.getContext('2d').getImageData(0, 0, c.width, c.height).data) }; });
  const r = jsQR(Uint8ClampedArray.from(qr.data), qr.w, qr.h);
  return r && r.data;
}

// The Security panel is the Vault page, a sheet over the deck: the header padlock icon opens it, its X (or Esc) closes it.
const vaultOpen = (page) => page.isVisible('#vaultPage');
// The logo (a CSS background, edition.js): in the branded edition drawn from the bundled file and named vCGE for screen
// readers; in plain not shown, with no background to fetch.
async function logoMarkShown(page, sel) {
  return page.$eval(sel, async (el) => {
    // (Its size is checked by the caller: on a phone the header's brand is hidden by design, deck.css)
    const m = /url\("?([^")]+)"?\)/.exec(getComputedStyle(el).backgroundImage);
    if (!m || !m[1].startsWith(location.origin) || el.getAttribute('role') !== 'img' || el.getAttribute('aria-label') !== 'vCGE') return false;
    const img = new Image(); img.src = m[1];
    return img.decode().then(() => img.naturalWidth > 0, () => false);
  });
}
async function logoMarkGone(page, sel) {
  return page.$$eval(sel, els => els.every(el => getComputedStyle(el).display === 'none' && getComputedStyle(el).backgroundImage === 'none'));
}
async function openVault(page) { if (!(await vaultOpen(page))) { await page.click('#navVault'); await page.waitForSelector('#vaultPage', { state: 'visible' }); } }
// Settings padlocks (raven575 21:46:37 UTC 2026-12-10, "Padlock per control" 21:59:58 UTC; sliders and dials only since 17:54 UTC
// 2026-12-15): every Settings slider starts locked, and a person taps its padlock before using it. A test that uses a control makes the same tap first: every page's click, check,
// selectOption and the rest do it (showsScreenFirst, below). The padlock tests tap padlocks themselves and use the mouse, so they
// still meet the lock; a fixed control (data-fixed) is left alone.
const tapPadlockFirst = (p, sel) => typeof sel !== 'string' ? null : p.evaluate((sel) => {
  let el; try { el = document.querySelector(sel); } catch { return; }
  if (!el || el.closest('.r5-padlock')) return;
  if (el.tagName === 'LABEL' && el.htmlFor) el = document.getElementById(el.htmlFor) || el;
  const row = el.closest('.r5-lockable');
  if (row && row.dataset.locked !== '0' && !el.hasAttribute('data-fixed')) row.querySelector('.r5-padlock')?.click();
}, sel).catch(() => {});
// Settings (0.8 redo R5): a theme by its fixed code is its swatch plus, for a palette with both versions, the Appearance chip
async function setTheme(page, code) {
  const sel = await page.evaluate((c) => { const b = [...document.querySelectorAll('#settingsSheet [data-family]')].find(x => x.dataset.light === String(c) || x.dataset.dark === String(c));
    if (!b) return null; for (let d = b.closest('details'); d; d = d.parentElement.closest('details')) d.open = true;
    return { fam: b.dataset.family, mode: b.dataset.light === String(c) ? 'light' : 'dark', both: !!b.dataset.light && !!b.dataset.dark }; }, code);
  await page.click(`#settingsSheet [data-family="${sel.fam}"]`);
  if (sel.both) await page.click(`#appearanceChips [data-v="${sel.mode}"]`);
}
const setHand = (page, left) => page.setChecked('#handToggle', left);
const setSize = (page, name) => page.$eval('#sizeRange', (r, n) => { r.value = String(['Smallest', 'Small', 'Normal', 'Large', 'Larger', 'Big', 'Bigger', 'Huge', 'Largest'].indexOf(n)); r.dispatchEvent(new Event('input', { bubbles: true })); }, name);
async function closeVault(page) { if (await vaultOpen(page)) { await page.click('#vaultPage [data-sheet-close]'); await page.waitForSelector('#vaultPage', { state: 'hidden' }); } }

// On phones the header has no room for the Lock button, so Lock lives on the Vault page ("Lock now") instead.
const isPhone = () => !!(deviceOptions.viewport && deviceOptions.viewport.width < 600);
// Presses the lock control this layout shows (on a phone: on the Vault page, which closes itself on Lock now).
async function pressLock(page) {
  if (!isPhone()) return page.click('#lockVaultBtn');
  await openVault(page);
  await page.click('#vaultLockNowBtn');
  await page.waitForSelector('#vaultPage', { state: 'hidden' });
}
// Whether a lock control is offered: the header button, or on a phone the Vault page's Lock now (looked at and closed again).
async function lockOffered(page) {
  if (!isPhone()) return page.isVisible('#lockVaultBtn');
  const wasOpen = await vaultOpen(page);
  await openVault(page);
  const offered = await page.isVisible('#vaultLockNowBtn');
  if (!wasOpen) await closeVault(page);
  return offered;
}

// Sets a session PIN from the Security panel (opens the Vault page, and closes it again if it was closed).
async function setPin(page, pin) {
  const wasOpen = await vaultOpen(page);
  await openVault(page);
  await page.click('#pinSwitch');
  await page.fill('#sessionPinInput', pin); await page.click('#quickSetupSaveBtn');
  await page.waitForSelector('#quickSetupModal', { state: 'hidden' });
  if (!wasOpen) await closeVault(page);
}

// Holds the green Yes of the hold-to-wipe dialog for `ms` (real time, or fake-clock time when `clock` is given).
// A full hold (1.5 s or more) wipes and reloads the page: the call returns once the new page has loaded.
async function holdYes(page, ms, clock = null) {
  await page.evaluate(() => { window.__vcgeOldPage = true; });
  const box = await page.locator('#wipeYesBtn').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
  if (clock) await clock.runFor(ms);
  else if (ms < 1500) await page.waitForTimeout(ms);
  // A full hold: let go as soon as the dialog says the hold is complete (data-hold="done"), as a person does when the
  // sweep shows. Letting go later would race the page reload that follows the sweep (WebKit stalls on a mouse event
  // sent while the page is replaced). If the hold never completes the wait fails, so nothing is loosened.
  else await page.waitForFunction(() => document.getElementById('wipeDialog').dataset.hold === 'done', null, { timeout: ms + 1500 });
  await page.mouse.up();
  if (ms < 1500) return;
  if (clock) await clock.runFor(600);
  await page.waitForFunction(() => !window.__vcgeOldPage, null, { timeout: 5000 });
  await page.waitForLoadState('load');
}

// Moves the page's fake clock forward by `ms` and makes sure the time really moved.
// Playwright 1.56's clock keeps running in real time, and a real-time tick that is still finishing when fastForward runs
// winds the clock back to where that tick began, so a whole jump can be lost (seen about 1 time in 15 in a busy page;
// a lost 2-minute jump left the card locked when it should have been wiped). After a short settle it moves on any time lost.
async function fastForward(page, ms) {
  const start = await page.evaluate(() => Date.now());
  let left = ms;
  for (let i = 0; i < 5 && left > 0; i++) {
    await page.clock.fastForward(left);
    await page.waitForTimeout(100);
    left = ms - ((await page.evaluate(() => Date.now())) - start);
  }
}

// Makes the page look hidden (another app in front, screen off) or visible again.
const setVisibility = (page, state) => page.evaluate((state) => {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  Object.defineProperty(document, 'hidden', { value: state === 'hidden', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}, state);

const BROWSER = process.env.VCGE_BROWSER || 'chromium';
const CHANNELS = { chrome: 'chrome', msedge: 'msedge' };
const ENGINE = CHANNELS[BROWSER] ? 'chromium' : BROWSER;
if (!['chromium', 'firefox', 'webkit'].includes(ENGINE)) throw new Error(`unknown VCGE_BROWSER "${BROWSER}"`);
const DEVICE = process.env.VCGE_DEVICE ? playwright.devices[process.env.VCGE_DEVICE] : {};
if (!DEVICE) throw new Error(`unknown VCGE_DEVICE "${process.env.VCGE_DEVICE}"`);
const { defaultBrowserType, ...deviceOptions } = DEVICE;
const RUN = BROWSER + (process.env.VCGE_DEVICE ? ` (${process.env.VCGE_DEVICE})` : '');

let pass = 0, fail = 0, notRun = 0, crashReruns = 0;
const ok = (n, c, d = '') => { c ? (pass++, console.log('PASS', n)) : (fail++, console.log('FAIL', n, d)); };
// A check whose test tool exists only in some engines: reported and counted, never silently dropped.
const notRunHere = (n, why) => { notRun++; console.log('NOT RUN', n, `(${why})`); };
// The camera checks hand the app a canvas stream as its camera. An engine build without canvas streams cannot do that,
// so there those checks are reported as not run, with what is missing, instead of failing on a camera that never starts.
const cameraFeedMissing = (page) => page.evaluate(() => [typeof HTMLCanvasElement.prototype.captureStream === 'function' ? '' : 'canvas.captureStream',
  typeof MediaStream === 'function' ? '' : 'MediaStream'].filter(Boolean).join(' and '));

(async () => {
  const server = spawn(process.execPath, [path.join(ROOT, 'scripts/serve.mjs')], { env: { ...process.env, PORT } });
  await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('exit', c => reject(new Error(`server exited ${c}`))); });
  { const html = await (await fetch(ORIGIN)).text();
    EDITION_PLAIN = FORCE_PLAIN || /<html[^>]*\sdata-edition="plain"/.test(html);
    SHELVED = /<html[^>]*\sdata-shelf="on"/.test(html); }
  console.log(`Browser: ${RUN}, ${EDITION_PLAIN ? 'plain' : 'branded'} edition`);
  const browser = await playwright[ENGINE].launch(CHANNELS[BROWSER] ? { channel: CHANNELS[BROWSER] } : {});
  // Every context takes the chosen device (if any), and the welcome pop-up that opens on every start is pressed
  // through (START NOW) at once, except in the welcome tests below.
  // 0.8 shell: one screen at a time. A person reaches a control on another screen through its dock step, so a press,
  // a fill or a pick on a control of a screen not in view first goes there with the dock (as the old deck scrolled a
  // control's card into view). Sheets and pop-ups are over every screen and need no move.
  const DOCK = { welcome: '#navWelcome', capture: '#navCapture', read: '#navRead', fields: '#navFields', card: '#navCard', share: '#navShare' };
  const screenOf = (p, sel) => typeof sel !== 'string' ? null : p.evaluate((sel) => {
    let el = null; try { el = document.querySelector(sel); } catch { return null; }
    const card = el && !el.closest('.vcge-sheet, [role="dialog"], [role="alertdialog"]') && el.closest('.deck-card');
    return card && !card.classList.contains('is-current') ? card.dataset.card : null;
  }, sel).catch(() => null);
  const showsScreenFirst = (p) => {
    for (const m of ['click', 'dblclick', 'tap', 'fill', 'type', 'press', 'check', 'uncheck', 'setChecked', 'selectOption', 'focus', 'hover']) {
      const f = p[m].bind(p);
      p[m] = async (sel, ...rest) => {
        const to = await screenOf(p, sel);
        if (to) {
          await p.$eval(DOCK[to], b => b.click());
          await p.waitForFunction((to) => document.documentElement.dataset.card === to && document.getElementById('deck').dataset.deck === 'still', to, { timeout: 5000 }).catch(() => {});
        }
        // (the card maker shows one category at a time: a person taps Colour, Logo, Style or Paper to reach a control)
        if (typeof sel === 'string') await p.evaluate((sel) => {
          let el = null; try { el = document.querySelector(sel); } catch { return; }
          if (!el || !el.closest('#cardCard .r4-card') || el.closest('#cardTabs') || el.getClientRects().length) return;
          for (const b of document.querySelectorAll('#cardTabs .r4-tab')) { b.click(); if (el.getClientRects().length) return; }
          document.querySelector('#cardTabs .r4-tab').click();
        }, sel).catch(() => {});
        await tapPadlockFirst(p, sel);
        return f(sel, ...rest);
      };
    }
  };
  const plainContext = browser.newContext.bind(browser);
  // 0.8: the Welcome screen has no Start button of its own; the dock's primary ("Scan a card") moves on once the
  // Welcome buttons are wired (welcome.js marks #welcomeBody)
  const pressStartNow = () => new MutationObserver((_, o) => {
    const w = document.getElementById('welcomeBody'), b = document.getElementById('dockNext');
    if (w && w.dataset.wired && b) { o.disconnect(); b.click(); }
  }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-wired'] });
  // VCGE_EDITION=plain: every load of the app's page gets <html data-edition="plain">, as the plain branch's index.html has
  const editionRoute = (c) => (FORCE_PLAIN ? c.route(u => u.origin + u.pathname === ORIGIN || u.origin + u.pathname === ORIGIN + 'index.html',
    async (route) => {
      // The fetch is tried twice: one "socket hang up" from the test server threw out of this handler, unhandled, and
      // ended the whole run (Plain edition job 137296815293). A second failure aborts the load, so only that check fails.
      let r;
      try { r = await route.fetch(); } catch (e) { r = await route.fetch().catch(err => { console.log('plain page load failed twice:', err.message); return null; }); }
      if (!r) return route.abort('failed').catch(() => {});
      await route.fulfill({ response: r, body: (await r.text()).replace('<html lang="en"', '<html lang="en" data-edition="plain"') }).catch(() => {});
    }) : null);
  // The reader's own log lines ([vCGE-MOD04]) are kept on the page, so a read that never ends can say how far it got
  const keepReaderLog = () => ['log', 'warn', 'error'].forEach(k => { const f = console[k]; console[k] = (...a) => {
    // The reader's own lines, and the error behind "Could not read that image." (an iPhone run, 2026-10-20, ended there
    // with no way to tell which error it was). WebKit's stack leaves the message out, so both are kept (CI run 39702174014).
    // Its warnings too: "reading once more with a fresh reader" shows whether a crash was retried (raven575, 2026-10-22;
    // iPhone plain job 119710466238 crashed and the log could not say).
    if (typeof a[0] === 'string' && (a[0].startsWith('[vCGE-MOD04]') || a[0].startsWith('[vCGE] OCR failed'))) (window.__readerLog = window.__readerLog || []).push(`${Math.round(performance.now())} ms ${a[0].slice(0, 160)}${a[1] ? ` ${String(a[1] && [a[1].message, a[1].stack].filter(Boolean).join(' | ') || a[1]).slice(0, 400)}` : ''}`);
    return f.apply(console, a); }; });
  browser.newContext = async (opts = {}) => { const c = await plainContext({ ...deviceOptions, ...opts }); await c.addInitScript(pressStartNow); await c.addInitScript(keepReaderLog); await editionRoute(c);
    c.on('page', p => { p.once('crash', () => { pageCrashed = true; }); showsScreenFirst(p); }); opened.push(c); return c; };
  const newContext = (options) => browser.newContext(options);
  // Print / PDF: window.print is replaced by a stand-in that notes, for each print, whether the QR picture on the sheet
  // was already decoded (raven575 2026-11-10: a PDF with the card and a blank square where the QR goes). The dialog
  // opens after the sheet's pictures are ready, so a test waits for the next print before reading what it shows.
  const stubPrint = (pg) => pg.evaluate(() => { window.__prints = []; window.print = () => {
    const img = document.querySelector('#printSheet .print-qr img');
    window.__prints.push({ qr: !!img, decoded: !!(img && img.complete && img.naturalWidth > 0) });
  }; });
  const printWith = async (pg, button) => {
    const before = await pg.evaluate(() => window.__prints.length);
    await pg.click('#printCardBtn'); await pg.click(button);
    await pg.waitForFunction(n => window.__prints.length > n, before, { timeout: 5000 });
    return pg.evaluate(() => window.__prints[window.__prints.length - 1]);
  };
  // raven575, 2026-10-22: Playwright's WebKit sometimes loses a whole page process while it reads a card ("Target
  // crashed", the F4 block on 2026-10-21); no code in the page can catch that. A block that reads cards then runs once
  // more on fresh pages, said in the log and counted in the summary. A FAIL from the crashed try still counts; a second
  // crash, any other engine, or any other error fails the run as before.
  let pageCrashed = false;
  const opened = [];
  const rerunIfPageCrashed = async (name, block) => {
    const mark = { pass, notRun, opened: opened.length };
    pageCrashed = false;
    try { await block(); }
    catch (e) {
      if (ENGINE !== 'webkit' || !pageCrashed) throw e;
      crashReruns++;
      console.log(`PAGE CRASHED in "${name}": WebKit's page process died (${String(e.message).split('\n')[0]}); running the block once more on fresh pages`);
      await Promise.all(opened.splice(mark.opened).map(c => c.close().catch(() => {})));
      pass = mark.pass; notRun = mark.notRun;
      pageCrashed = false;
      await block();
    }
  };
  const context = await newContext({ acceptDownloads: true });
  const page = await context.newPage();
  const external = [], errors = [], notFound = [];
  page.on('request', r => { if (!r.url().startsWith(ORIGIN) && !/^(data|blob):/.test(r.url())) external.push(r.url()); });
  page.on('response', r => { if (r.status() >= 400) notFound.push(`${r.status()} ${r.url()}`); });
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('dialog', d => d.accept());
  // The plain edition fetches none of the branded files: logo, Sixtyfour, the animal logos. The tab and home-screen icons
  // are the page's own <link> icons (plain ones on the plain branch), which a browser may fetch at any size (Firefox: 192)
  const brandRequests = [];
  page.on('request', r => { if (/\/assets\/brand\/|sixtyfour|\/icons\/animals\//.test(r.url())) brandRequests.push(r.url()); });
  const brandFetches = async () => { const icons = await page.$$eval('link[rel~="icon"], link[rel="apple-touch-icon"]', ls => ls.map(l => l.href)); return brandRequests.filter(u => !icons.includes(u)); };
  const base = ORIGIN;
  const val = id => page.$eval('#' + id, el => el.value);
  const text = id => page.$eval('#' + id, el => el.textContent.trim());
  const visible = id => page.isVisible('#' + id);
  const storage = () => page.evaluate(() => JSON.stringify(localStorage));

  await page.goto(base); await page.waitForTimeout(500);
  ok('loads with no 404s', notFound.length === 0, notFound.join(', '));
  const favicon = await page.evaluate(() => { const l = document.querySelector('link[rel="icon"][sizes="32x32"]'); return l ? l.href : null; });
  ok('the tab icon is a bundled file on the same origin', !!favicon && favicon.startsWith(base) && (await page.request.get(favicon)).status() === 200 && (await page.request.get(favicon)).headers()['content-type'].includes('image/png'), favicon);
  // The top bar's mark (0.8 shell, Creative's mock-up): the app icon and the colour wordmark on every screen size, in the Start button
  const wordmarkShown = () => page.$eval('#navWelcome .deck-wordmark', async (el) => {
    const m = /url\("?([^")]+)"?\)/.exec(getComputedStyle(el).backgroundImage), r = el.getBoundingClientRect();
    if (!m || !/vcge-wordmark(-[\w-]+)?\.svg$/.test(m[1]) || r.height < 20 || r.width < 40) return false;
    const img = new Image(); img.src = m[1]; return img.decode().then(() => img.naturalWidth > 0, () => false);
  });
  if (!EDITION_PLAIN) ok('the top bar shows the app icon and the blue and green vCGE wordmark beside it (both bundled and loaded), on every screen size', await page.$eval('.deck-logo', async (el) => {
      const m = /url\("?([^")]+)"?\)/.exec(getComputedStyle(el).backgroundImage), r = el.getBoundingClientRect();
      if (!m || !m[1].startsWith(location.origin) || r.width < 30) return false;
      const img = new Image(); img.src = m[1];
      return img.decode().then(() => img.naturalWidth > 0, () => false);
    }) && await wordmarkShown() && !(await page.isVisible('#navWelcome .vcge-mark-text')));
  // Plain is not unbranded (raven575, 11-02): its top bar has the app icon and the colour wordmark too; no other brand art is fetched
  else ok('plain edition: the top bar shows the app icon and the blue and green vCGE wordmark like every version, fetches no other brand art, and "vCard Generator Engine" stays as text',
    await page.$eval('.deck-logo', async (el) => { const m = /url\("?([^")]+)"?\)/.exec(getComputedStyle(el).backgroundImage), r = el.getBoundingClientRect();
      if (!m || !/vcge-app-icon-64(-[\w-]+)?\.png$/.test(m[1]) || r.width < 30) return false; const img = new Image(); img.src = m[1]; return img.decode().then(() => img.naturalWidth > 0, () => false); })
    && await wordmarkShown() && (await brandFetches()).every(u => /vcge-app-icon-64(-[\w-]+)?\.png$/.test(u)) && (await page.textContent('.deck-brand-text')).trim() === 'vCard Generator Engine', (await brandFetches()).join(' '));
  if (EDITION_PLAIN && FORCE_PLAIN) notRunHere('plain edition: every tab and home-screen icon is the plain icon', 'VCGE_EDITION=plain runs the working branch, whose icons are the branded ones; the plain branch swaps them');
  else if (EDITION_PLAIN) {
    // The plain icon is a white contact card on slate: the card's top edge, the head, slate above and inside the card.
    // The branded logo matches none of the four spots, so a branded icon slipping into plain fails here.
    const icons = await page.$$eval('link[rel~="icon"], link[rel="apple-touch-icon"]', ls => ls.map(l => l.href));
    const plainIcon = await Promise.all(icons.map(href => page.evaluate(async (href) => {
      const i = new Image(); i.src = href; await i.decode().catch(() => {}); if (!i.naturalWidth) return false;
      const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'); x.drawImage(i, 0, 0, 64, 64);
      const at = (u, v) => Array.from(x.getImageData(Math.floor(u * 64), Math.floor(v * 64), 1, 1).data);
      const light = q => q[0] > 150 && q[1] > 150 && q[2] > 150, slate = q => Math.abs(q[0] - 51) < 20 && Math.abs(q[1] - 65) < 20 && Math.abs(q[2] - 85) < 20;
      return light(at(0.5, 0.29)) && light(at(0.35, 0.44)) && slate(at(0.5, 0.5)) && slate(at(0.5, 0.12));
    }, href)));
    ok('plain edition: every tab and home-screen icon is the plain icon', icons.length === 4 && plainIcon.every(Boolean), JSON.stringify(icons.map((h, i) => [h, plainIcon[i]])));
  }
  if (EDITION_PLAIN) {
    const navNames = await page.$$eval('.deck-header button, .vcge-dock button', bs => bs.map(b => [b.id, b.getAttribute('aria-label') || '', b.title || '', (b.querySelector(':scope > span') || {}).textContent || '']));
    ok('plain edition: the top bar and the dock name each step, never a pilot, in their labels and beside their icons', navNames.every(n => !/Shutout|Ghost|Iris|Glyph|Pidge|Flipside|Checkers|Airlock/.test(n.join(' ')))
      && navNames.filter(n => n[3]).map(n => n[3]).join('|') === 'Capture|Read|Details|Card|Share|QR', JSON.stringify(navNames));
    ok('plain edition: nothing on screen names a pilot, a MOD tag or the tagline', !/Shutout|Ghost|Iris|Glyph|Pidge|Flipside|Checkers|Airlock|Cornerstone|MOD-0|Never Lose Contact|Keep the person for good|Team vCGE/.test(await page.evaluate(() => document.body.innerText)));
  }
  // 0.8 shell (Creative's mock-up): no turtle and no shell plates (shelved, raven575 2026-11-02); the head names the
  // screen, its step and its pilot; the dock lights the step in view
  ok(EDITION_PLAIN ? 'plain edition: no turtle and no shell plates' : '0.8 shelf: no turtle and no shell plates',
    await page.evaluate(() => !document.getElementById('deckTurtle') && !document.getElementById('deckPlates')));
  {
    const head = () => page.evaluate(() => ({ step: document.getElementById('hStep').textContent, pilot: document.getElementById('hName').textContent,
      title: document.getElementById('hTitle').textContent, chip: getComputedStyle(document.getElementById('hPilot')).display !== 'none',
      states: Array.from(document.querySelectorAll('.vcge-step')).map(b => b.dataset.state).join(), next: document.getElementById('dockNext').textContent,
      back: document.getElementById('dockBack').disabled }));
    const h1 = await head();
    ok('0.8 shell: START (pressed by the test harness on load) shows Capture: "Step 1 of 5 · Capture" with Iris, the dock says "Use this photo", Back on',
      h1.step === 'Step 1 of 5 · Capture' && h1.pilot === 'Iris' && h1.title === 'Capture' && h1.states === 'now,todo,todo,todo,todo' && !h1.back && h1.next === 'Use this photo' && h1.chip === !EDITION_PLAIN, JSON.stringify(h1));
    await page.click('#navWelcome'); await deckSettled(page);
    const h0 = await head();
    ok('0.8 shell: the vCGE mark goes to Welcome: the head says "Hello there", every step is still to do, Back is off, the dock says "Scan a card"',
      h0.step === 'Welcome' && h0.title === 'Hello there' && h0.states === 'todo,todo,todo,todo,todo' && h0.back && h0.next === 'Scan a card' && h0.chip === !EDITION_PLAIN, JSON.stringify(h0));
    await page.click('#navFields'); await deckSettled(page);
    const h3 = await head();
    ok('0.8 shell: a dock step shows its screen: the head says "Step 3 of 5 · Details" with Pidge and "Contact details", two steps done, Back on',
      h3.step === 'Step 3 of 5 · Details' && h3.pilot === 'Pidge' && h3.title === 'Contact details' && h3.states === 'done,done,now,todo,todo' && !h3.back && h3.next === 'Make the card', JSON.stringify(h3));
    await page.click('#dockBack'); await deckSettled(page);
    const h2 = await head();
    ok('0.8 shell: Back goes one step back (Read: "Check the text", Glyph)', h2.title === 'Check the text' && h2.pilot === 'Glyph' && h2.states === 'done,now,todo,todo,todo', JSON.stringify(h2));
    const only = await page.evaluate(() => Array.from(document.querySelectorAll('.deck-card')).filter(c => !c.hidden && c.getClientRects().length).map(c => c.id).join());
    ok('0.8 shell: one screen at a time', only === 'cardRead', only);
    await page.click('#navCapture'); await deckSettled(page);
  }
  await page.click('#navSettings'); await page.waitForSelector('#settingsSheet', { state: 'visible' });
  const sheetArt = await page.evaluate(() => {
    const panel = document.querySelector('#settingsSheet .vcge-sheet-panel'), bar = getComputedStyle(panel, '::before'), x = getComputedStyle(document.querySelector('#settingsSheet .vcge-sheet-close'));
    return { bar: bar.content !== 'none' && bar.content !== '' && parseFloat(bar.width) > 0, radius: getComputedStyle(panel).borderTopLeftRadius, pebble: x.backgroundColor !== 'rgba(0, 0, 0, 0)' && parseFloat(x.borderRadius) >= 22 };
  });
  ok(EDITION_PLAIN ? 'plain edition: sheets keep the plain frame (no grab bar, no pebble)' : 'shell art: a sheet has a rounder top with a grab bar, and its close button is a round pebble',
    EDITION_PLAIN ? !sheetArt.bar && sheetArt.radius === '20px' && !sheetArt.pebble : sheetArt.bar && sheetArt.radius === '28px' && sheetArt.pebble, JSON.stringify(sheetArt));
  await page.keyboard.press('Escape'); await page.waitForSelector('#settingsSheet', { state: 'hidden' });
  // Layout step 1 (tier.js, deck.css): the screen tier, cards that measure their own width, 44 px drop-downs, short screens
  {
    const vp = page.viewportSize();
    const want = (w) => w < 600 ? 'phone' : w < 900 ? 'small-tablet' : w < 1200 ? 'large-tablet' : w < 1600 ? 'laptop' : w < 2200 ? 'monitor' : 'wide';
    const lay = await page.evaluate(() => {
      const card = document.querySelector('.deck-card.is-current'), body = card.querySelector('.deck-card-body'), title = body.querySelector(':scope > h2.deck-title');
      // offsetHeight: the layout size (the cards beside the one in view are drawn smaller)
      const selects = Array.from(document.querySelectorAll('select')).filter(s => s.getClientRects().length && getComputedStyle(s).visibility !== 'hidden');
      return { tier: document.documentElement.dataset.tier, short: 'short' in document.documentElement.dataset, container: getComputedStyle(card).containerType,
        pad: getComputedStyle(body).paddingTop, title: title ? getComputedStyle(title).fontSize : '18px', selects: selects.length,
        lowSelects: selects.filter(s => s.offsetHeight < 44).map(s => s.id || s.name || s.className) };
    });
    ok('layout: the page names its screen tier, screens measure their own width and keep the mock-up\'s padding (4 px over the content)',
      lay.tier === want(vp.width) && !lay.short && lay.container === 'inline-size' && lay.pad === '4px' && lay.title === '18px', JSON.stringify({ vp, ...lay }));
    ok('layout: every drop-down list on screen is at least 44 px tall', lay.lowSelects.length === 0, JSON.stringify(lay));
    // A phone held sideways (390 px tall): the bar and the head tighten, the dock is one row, and the screen keeps over half the height
    await page.setViewportSize({ width: 844, height: 390 }); await page.waitForTimeout(400);
    await page.waitForFunction(() => document.documentElement.dataset.short === '1', null, { timeout: 3000 }).catch(() => {});
    const low = await page.evaluate(() => ({ short: document.documentElement.dataset.short, inner: [innerWidth, innerHeight, Math.round(document.documentElement.scrollWidth)], bar: document.querySelector('.vcge-bar').getBoundingClientRect().height,
      dock: document.querySelector('.vcge-dock').getBoundingClientRect().height, screen: document.getElementById('deck').getBoundingClientRect().height,
      buttons: Array.from(document.querySelectorAll('.vcge-bar button, .vcge-dock button')).filter(b => b.getClientRects().length && b.offsetWidth > 1).every(b => b.getBoundingClientRect().height >= 43.5) }));
    ok('layout: on a short screen the bar is 48 px, the dock one 52 px row (every button still 44 px) and the screen keeps over half the height',
      low.short === '1' && low.bar <= 48.5 && low.dock <= 53 && low.buttons && low.screen > 390 / 2, JSON.stringify(low));
    // An upright phone with its keyboard open is under 500 px tall too (raven575's S24, 2026-11-14): the dock keeps its
    // two rows there, because one row ran 22 px past the edge and the page slid sideways when the PIN box took focus
    await page.setViewportSize({ width: 412, height: 450 }); await page.waitForTimeout(400);
    await page.waitForFunction(() => document.documentElement.dataset.short === '1', null, { timeout: 3000 }).catch(() => {});
    const kb = await page.evaluate(() => ({ short: document.documentElement.dataset.short, page: document.documentElement.scrollWidth, w: innerWidth,
      dock: Math.round(Array.from(document.querySelectorAll('.vcge-dock *')).reduce((m, e) => Math.max(m, e.getBoundingClientRect().right), 0)) }));
    ok('layout: an upright phone with its keyboard open keeps the two-row dock and nothing sticks out sideways',
      kb.short === '1' && kb.page <= kb.w && kb.dock <= kb.w, JSON.stringify(kb));
    await page.setViewportSize(vp); await page.waitForTimeout(500);
  }
  ok('opens straight to an empty card (no passphrase dialog)', !(await visible('vaultModal')) && (await val('firstName')) === '');
  ok('header badge reads "Vault: UNLOCKED" and the indicator says memory only', (await text('vaultBadge')) === 'Vault: UNLOCKED' && (await text('vaultStateIndicator')) === 'UNLOCKED / memory only');
  ok('Lock button hidden until a session PIN is set', !(await lockOffered(page)));
  ok('timer strip hidden while the card is empty', !(await visible('vaultTimerStrip')));
  const secretBoxes = await page.$$eval('#vaultPin, #sessionPinInput',
    els => els.map(el => ({ type: el.type, masked: getComputedStyle(el).webkitTextSecurity, ac: el.getAttribute('autocomplete'), caps: el.getAttribute('autocapitalize') })));
  ok('PIN boxes are masked text fields, not password fields (no save-password prompt)', secretBoxes.length === 2 && secretBoxes.every(b => b.type === 'text' && b.masked === 'disc'), JSON.stringify(secretBoxes));
  ok('PIN boxes opt out of autofill and keyboard capitalisation', secretBoxes.every(b => b.ac === 'off' && b.caps === 'none'));
  ok('PIN boxes take 4 digits on a number keypad', (await page.$$eval('#vaultPin, #sessionPinInput', els => els.every(el => el.inputMode === 'numeric' && el.maxLength === 4))));
  ok('no password field anywhere on the page', (await page.$$('input[type=password]')).length === 0);
  ok('empty card shows the blank QR placeholder, not a scannable code', (await decodeQr(page)) === null && !(await visible('qrNotice')));

  // Edit contact -> preview (nothing saved)
  await page.fill('#firstName', 'Jane'); await page.fill('#lastName', 'Doe'); await page.fill('#organization', 'Smith, Jones');
  await page.waitForTimeout(800);
  ok('preview updates from form', (await text('previewFullName')) === 'Jane Doe' && (await text('previewOrg')) === 'Smith, Jones');
  const st = await storage();
  ok('nothing saved to browser storage (no vault, no card)', !st.includes('vCGE_secure_vault') && !st.includes('Jane') && !st.includes('Smith'), st.slice(0, 200));
  ok('QR rendered with bundled library (no notice)', !(await visible('qrNotice')));
  const qrText = await decodeQr(page);
  ok('on-screen QR decodes to the current vCard', qrText && qrText.includes('FN:Jane Doe\r\n') && qrText.includes('ORG:Smith\\, Jones'), qrText);
  // Step 9 (Checkers): the code is tinted to the card's theme, never pure black on pure white, and floats on a deeper shadow.
  const tint = await page.evaluate(() => {
    const c = document.getElementById('qrCanvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const seen = new Set(); for (let i = 0; i < d.length; i += 4) seen.add(`${d[i]},${d[i + 1]},${d[i + 2]}`);
    return { colours: [...seen], shadow: [...c.classList].filter(k => k.startsWith('shadow-')) };
  });
  ok('on-screen QR is tinted to the theme (two colours, neither pure black nor pure white)', tint.colours.length === 2 && !tint.colours.includes('0,0,0') && !tint.colours.includes('255,255,255'), JSON.stringify(tint.colours));
  ok('QR canvas carries the deeper drop shadow', tint.shadow.includes('shadow-xl'), JSON.stringify(tint.shadow));

  // vCard download through MOD08
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#downloadVcfBtn')]);
  const vcf = fs.readFileSync(await dl.path(), 'utf8');
  ok('.vcf downloaded with escaped ORG and CRLF', vcf.includes('ORG:Smith\\, Jones') && vcf.includes('\r\nFN:Jane Doe\r\n'), JSON.stringify(vcf.slice(0, 120)));
  ok('download filename: the full name, with its space (step 10)', dl.suggestedFilename() === 'Jane Doe.vcf', dl.suggestedFilename());

  // Richer contact fields: name parts, typed rows, unit, country-driven region picker -> preview, vCard, QR
  ok('prefix/suffix/unit suggestion lists filled', (await page.$$eval('#namePrefixOptions option', o => o.map(x => x.value))).includes('Dr.') && (await page.$$eval('#nameSuffixOptions option', o => o.length)) === 10 && (await page.$$eval('#unitTypeOptions option', o => o.map(x => x.value))).includes('Suite'));
  await page.click('#navFields'); await deckSettled(page);
  ok('US state picker shown with 56 states and territories', await visible('stateSelect') && !(await visible('stateText')) && (await page.$$eval('#stateSelect option', o => o.length)) === 57 && (await text('stateLabel')) === 'State');
  // 0.8 redo R3: the rarer boxes wait behind "+ Add a field" until it is pressed (or one of them holds something)
  ok('0.8 Details: prefix, suffix, middle name, nickname and birthday wait behind "+ Add a field"', !(await visible('namePrefix')) && !(await visible('birthday')) && await visible('fieldsAddBtn')
    && (await page.getAttribute('#fieldsAddBtn', 'aria-expanded')) === 'false' && (await text('fieldsAddBtn')) === 'Add a field');
  await page.click('#fieldsAddBtn');
  ok('0.8 Details: "+ Add a field" shows them under a "More" heading, puts the cursor in the first and steps aside', await visible('namePrefix') && await visible('middleName') && await visible('nameSuffix') && await visible('nickname') && await visible('birthday')
    && (await page.evaluate(() => document.activeElement.id)) === 'namePrefix' && !(await visible('fieldsAddBtn')) && (await text('fieldsMoreTitle')) === 'More');
  await page.fill('#namePrefix', 'Dr.'); await page.fill('#middleName', 'Q.'); await page.fill('#nameSuffix', 'PhD');
  await page.selectOption('#phoneType0', 'mobile'); await page.fill('#phoneValue0', '4155550101'); await page.press('#phoneValue0', 'Tab');
  ok('phone number formatted on leaving the box', (await val('phoneValue0')) === '+1 (415) 555-0101', await val('phoneValue0'));
  await page.click('#addPhoneBtn');
  ok('+ Add phone adds a row with the next unused type', (await page.$$('#phoneList > div')).length === 2 && (await val('phoneType1')) === 'work', await val('phoneType1'));
  await page.selectOption('#phoneType1', 'workFax'); await page.fill('#phoneValue1', '4155550109');
  await page.click('#addPhoneBtn'); await page.fill('#phoneValue2', '4155550199');
  await page.click('#phoneRemove2');
  ok('remove deletes just that row', (await rows(page, 'phone')).length === 2 && (await rows(page, 'phone'))[1].type === 'workFax');
  await page.fill('#emailValue0', 'jane@smithjones.co'); await page.click('#addEmailBtn'); await page.selectOption('#emailType1', 'personal'); await page.fill('#emailValue1', 'jane.doe@gmail.com');
  await page.fill('#websiteValue0', 'https://smithjones.co'); await page.click('#addWebsiteBtn'); await page.fill('#websiteValue1', 'https://www.linkedin.com/in/janedoe'); await page.press('#websiteValue1', 'Tab');
  ok('social link recognised: website type switches to LinkedIn', (await val('websiteType1')) === 'linkedin', await val('websiteType1'));
  await page.fill('#street', '233 South Wacker Drive'); await page.fill('#unitType', 'Suite'); await page.fill('#unitNumber', '4100'); await page.fill('#city', 'Chicago');
  await page.selectOption('#stateSelect', 'IL'); await page.fill('#zip', '60606'); await page.selectOption('#addressType', 'work');
  ok('state picker sets the stored state', (await val('state')) === 'IL');
  await page.waitForTimeout(700);
  ok('preview shows full name with prefix/suffix and the unit', (await text('previewFullName')) === 'Dr. Jane Q. Doe, PhD' && (await text('previewAddress')).includes('Suite 4100'), (await text('previewFullName')) + ' | ' + (await text('previewAddress')));
  const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('#downloadVcfBtn')]);
  const vcf2raw = fs.readFileSync(await dl2.path(), 'utf8');
  ok('.vcf lines are folded at 75 octets and the file ends with CRLF (RFC 2425)', vcf2raw.split('\r\n').every(l => Buffer.byteLength(l) <= 75) && vcf2raw.includes('\r\n ') && vcf2raw.endsWith('END:VCARD\r\n'), JSON.stringify(vcf2raw.slice(-40)));
  const vcf2 = vcf2raw.replace(/\r\n[ \t]/g, '').split('\r\n');
  ok('.vcf has name parts, typed phones and emails', vcf2.includes('N:Doe;Jane;Q.;Dr.;PhD') && vcf2.includes('TEL;TYPE=CELL,VOICE:+1 (415) 555-0101') && vcf2.includes('TEL;TYPE=WORK,FAX:+1 (415) 555-0109')
    && vcf2.includes('EMAIL;TYPE=INTERNET,WORK:jane@smithjones.co') && vcf2.includes('EMAIL;TYPE=INTERNET,HOME:jane.doe@gmail.com'), vcf2.join(' | '));
  ok('.vcf has social profile and unit address', vcf2.includes('X-SOCIALPROFILE;TYPE=linkedin:https://www.linkedin.com/in/janedoe') && vcf2.includes('ADR;TYPE=WORK:;;233 South Wacker Drive\\, Suite 4100;Chicago;IL;60606;United States'), vcf2.filter(l => /^(X-SOCIAL|ADR)/.test(l)).join(' | '));
  const qrRich = await decodeQr(page);
  ok('QR carries the richer vCard', qrRich && qrRich.includes('N:Doe;Jane;Q.;Dr.;PhD') && qrRich.includes('X-SOCIALPROFILE;TYPE=linkedin'), qrRich && qrRich.slice(0, 120));
  await page.selectOption('#country', 'Canada');
  ok('Canada: province picker and postal-code label; US state cleared', (await text('stateLabel')) === 'Province / territory' && (await text('zipLabel')) === 'Postal code' && (await page.$$eval('#stateSelect option', o => o.length)) === 14 && (await val('state')) === '');
  await page.selectOption('#country', 'Germany'); await page.fill('#stateText', 'Berlin');
  ok('other countries: free-text region box', await visible('stateText') && !(await visible('stateSelect')) && (await text('stateLabel')) === 'Region' && (await val('state')) === 'Berlin');
  await page.selectOption('#country', 'United States'); await page.selectOption('#stateSelect', 'IL');
  await page.waitForTimeout(700);
  ok('audit log records MOD08 egress', (await text('auditLog')).includes('MOD08 egress: download_vcf'));

  // Local address suggestions
  await page.fill('#street', 'Howard'); await page.waitForTimeout(200);
  ok('local address suggestions appear', await visible('addressAutocompleteList') && (await text('addressAutocompleteList')).includes('500 Howard Street'));
  await page.click('#addressAutocompleteList button'); await page.waitForTimeout(100);
  ok('choosing a suggestion fills city/zip', (await val('city')) === 'San Francisco' && (await val('zip')) === '94105');

  // OCR flow: bundled Tesseract.js reads a rendered card offline (through MOD01's worker network lock)
  // Bus payloads are signals only (source tree only: in the build the bus is bundled and cannot be imported from here)
  if (!process.env.SERVE_DIR) await page.evaluate(async () => {
    const { globalEventBus, Events } = await import('/src/share/eventBus.js');
    window.__busSeen = [];
    [Events.IMAGE_CAPTURED, Events.OCR_TEXT_EXTRACTED].forEach(ev => globalEventBus.subscribe(ev, d => window.__busSeen.push(JSON.stringify(d))));
  });
  await page.setInputFiles('#imageUpload', await renderCardImage(page)); await page.waitForTimeout(300);
  ok('upload opens the crop step on the Capture card', await visible('captureReview') && (await page.evaluate(() => document.documentElement.dataset.card)) === 'capture' && !(await visible('cropReviewModal')));
  await page.evaluate(() => {
    window.__ocrBar = { shown: false, shimmer: false, photo: false, values: [], labels: [] };
    const bar = document.getElementById('ocrProgressBar'), box = document.getElementById('ocrProgress'), label = document.getElementById('ocrProgressLabel'), photo = document.getElementById('ocrReadPhoto');
    new MutationObserver(() => {
      if (!box.classList.contains('hidden')) window.__ocrBar.shown = true;
      if (bar.classList.contains('is-reading') && getComputedStyle(bar.querySelector('.read-shimmer')).animationName === 'read-shimmer') window.__ocrBar.shimmer = true;
      if ((photo.getAttribute('src') || '').startsWith('data:image')) window.__ocrBar.photo = true;
      window.__ocrBar.values.push(Number(bar.getAttribute('aria-valuenow'))); window.__ocrBar.labels.push(label.textContent);
    }).observe(box, { attributes: true, subtree: true, childList: true, characterData: true });
  });
  await page.click('#runOcrBtn');
  await readEnds(page);
  const bar = await page.evaluate(() => window.__ocrBar);
  ok(SHELVED ? 'OK moves to the Read card, where the photo shows still while it is read (0.8 shelf: no shimmer), the label says the reader is being prepared, and the wash is full before the review opens'
    : 'OK moves to the Read card, where the photo shimmers while it is read, the label says the reader is being prepared, and the wash is full before the review opens', bar.shown && bar.shimmer === !SHELVED && bar.photo && bar.values.includes(100) && bar.labels.includes('Preparing the reader…') && !(await visible('ocrProgress')) && (await visible('ocrStepText')) && (await page.evaluate(() => document.documentElement.dataset.card)) === 'read', JSON.stringify({ shown: bar.shown, shimmer: bar.shimmer, photo: bar.photo, max: Math.max(...bar.values), labels: [...new Set(bar.labels)] }));
  // (one look, so the detail shows exactly what was checked: WebKit CI failed this now and then with no detail)
  const ind = await page.evaluate(() => ({ text: document.getElementById('ocrProgress').innerText, valuetext: document.getElementById('ocrProgressBar').getAttribute('aria-valuetext'),
    hidden: document.getElementById('ocrProgress').classList.contains('hidden'), label: document.getElementById('ocrProgressLabel').textContent }));
  ok('the reading indicator shows no number (no visible digits, screen readers hear text)', !/\d/.test(ind.text) && ind.valuetext === 'Reading the card', JSON.stringify(ind));
  ok('after the read the photo under the shimmer is dropped', !(await page.getAttribute('#ocrReadPhoto', 'src')));
  ok('first scan counts the reader\'s start-up up in percent (a slow first load is seen moving, 0.8 phone run 2026-11-03)', bar.labels.some(l => /^Preparing the reader… \d+%$/.test(l)), [...new Set(bar.labels)].join(' | '));
  ok('first scan says the reader is being prepared, then extracting', bar.labels.indexOf('Preparing the reader…') >= 0 && bar.labels.indexOf('Extracting…', bar.labels.indexOf('Preparing the reader…')) > 0, [...new Set(bar.labels)].join(' | '));
  ok('review step lists the OCR lines with a field picker each', (await page.$$('#ocrLines select')).length >= 8 && (await page.inputValue('#ocrLineRole0')) === 'name', String((await page.$$('#ocrLines select')).length));
  // 0.8 redo R3 (Creative's mock-up): each line is one rounded box with its type chip beside it; the chip is the picker
  const lineLook = await page.evaluate(() => {
    const row = document.querySelector('#ocrLines .read-line-row'), box = document.getElementById('ocrLineText0'), chip = row.querySelector('.read-type');
    const b = box.getBoundingClientRect(), c = chip.getBoundingClientRect(), pick = document.getElementById('ocrLineRole0').getBoundingClientRect();
    return { rows: document.querySelectorAll('#ocrLines .read-line-row').length, picks: document.querySelectorAll('#ocrLines select').length, radius: parseFloat(getComputedStyle(box).borderTopLeftRadius),
      chipRight: c.left >= b.right - 1, sameLine: Math.abs((c.top + c.height / 2) - (b.top + b.height / 2)) < 2, pill: parseFloat(getComputedStyle(chip).borderTopLeftRadius) >= c.height / 2 - 1,
      chipText: chip.querySelector('.read-type-label').textContent, over: pick.left <= c.left + 1 && pick.right >= c.right - 1 && pick.height >= 44, boxH: b.height };
  });
  ok('0.8 Read: each line is one rounded box (16 px corners, 52 px tall) with a round type chip beside it that names the type, the picker laid over it (44 px to tap)',
    lineLook.rows === lineLook.picks && lineLook.radius === 16 && lineLook.boxH >= 52 && lineLook.chipRight && lineLook.sameLine && lineLook.pill && lineLook.chipText === 'Name' && lineLook.over, JSON.stringify(lineLook));
  await page.selectOption('#ocrLineRole0', 'notes');
  const chipNow = await page.$eval('#ocrLines .read-type', c => c.querySelector('.read-type-label').textContent);
  await page.selectOption('#ocrLineRole0', 'ignore');
  const chipIgnored = await page.$eval('#ocrLines .read-type', c => c.classList.contains('is-ignored') && getComputedStyle(c.querySelector('.read-type-label')).textDecorationLine);
  await page.selectOption('#ocrLineRole0', 'name');
  ok('0.8 Read: tapping the chip changes the type (same roles), and the chip says so; Ignore is struck through', chipNow === 'Notes' && chipIgnored === 'line-through'
    && (await page.$eval('#ocrLines .read-type', c => c.querySelector('.read-type-label').textContent)) === 'Name' && (await text('ocrSummary')).includes('Maria'), JSON.stringify({ chipNow, chipIgnored }));
  const thumb = await page.evaluate(() => { const t = document.getElementById('ocrThumb'), r = t.getBoundingClientRect(), l = document.getElementById('ocrLines').getBoundingClientRect();
    return { src: (t.getAttribute('src') || '').slice(0, 11), w: Math.round(r.width), above: r.bottom <= l.top + 1, shown: !!(t.offsetWidth && t.offsetHeight) }; });
  ok('0.8 Read: the photo stays in view as a thumbnail above the lines', thumb.shown && thumb.src === 'data:image/' && thumb.w === 96 && thumb.above, JSON.stringify(thumb));
  ok('0.8 Read: "Fill details" is the dock\'s (the in-screen Proceed is not shown) and "What fills in" is folded away', (await page.textContent('#dockNext')).trim() === 'Fill details' && !(await visible('applyOcrBtn'))
    && !(await page.$eval('#ocrSummaryBox', d => d.open)) && await visible('ocrBackBtn'));
  ok('nothing reaches the form before Fill form', !(await rows(page, 'email')).some(r => r.value.includes('northwind')));
  ok('"Will fill" summary shows the mapped fields', (await text('ocrSummary')).includes('maria.gonzalez@northwind.com') && (await text('ocrSummary')).includes('Northwind Systems'));
  const readGap = await page.evaluate(() => {
    const label = document.getElementById('vcgeHead').getBoundingClientRect();
    const head = document.getElementById('ocrThumbRow').getBoundingClientRect();
    return { gap: Math.round(head.top - label.bottom), title: document.getElementById('hTitle').textContent, old: document.querySelectorAll('#cardRead .deck-card-body h2').length };
  });
  ok('0.8 shell: the head says "Check the text" and the photo thumbnail with its hint sits close under it (no old "Read the card" or review heading)', readGap.gap >= 0 && readGap.gap <= 24 && readGap.title === 'Check the text' && readGap.old === 0, JSON.stringify(readGap));
  ok('the review reminds that more fields can be added on the next step (the mock-up\'s tip, under the lines)', (await visible('ocrMoreFields')) && /more fields, like a birthday or a second email, on the next step/.test(await text('ocrMoreFields'))
    && (await page.$eval('#ocrMoreFields', el => el.getBoundingClientRect().top >= document.getElementById('ocrLines').getBoundingClientRect().bottom)), await text('ocrMoreFields'));
  await page.evaluate(() => {
    window.__blink = { opacities: [], cardAtClear: null };
    const step = document.getElementById('ocrStepText');
    new MutationObserver(() => { window.__blink.opacities.push(step.style.opacity); if (step.classList.contains('hidden') && window.__blink.cardAtClear === null) window.__blink.cardAtClear = document.documentElement.dataset.card; })
      .observe(step, { attributes: true, attributeFilter: ['style', 'class'] });
  });
  const photoSize = () => page.evaluate(() => { const i = document.getElementById('reviewImage'); return { w: i.naturalWidth, h: i.naturalHeight, src: i.getAttribute('src') || '' }; });
  const photoBefore = await photoSize();
  const popsBefore = Number(await page.getAttribute('#fieldsForm', 'data-pops') || 0);   // (the dock's earlier visits to Details counted too)
  await proceed(page);
  const blink = await page.evaluate(() => window.__blink);
  ok('Proceed: the review text blinks out (opacity steps down to 0) before the deck moves to Fields, then it is cleared', blink.opacities.some(o => o !== '' && Number(o) < 1) && blink.opacities.includes('0') && blink.cardAtClear === 'fields' && (await page.evaluate(() => document.documentElement.dataset.card)) === 'fields', JSON.stringify(blink));
  const got = {}; for (const f of ['firstName', 'lastName', 'jobTitle', 'organization', 'street', 'city', 'state', 'zip']) got[f] = await val(f);
  got.phoneWork = await rowValue(page, 'phone', 'work'); got.email = await rowValue(page, 'email', 'work'); got.website = await rowValue(page, 'website', 'work');
  ok('real OCR extracts name, title, organization', got.firstName === 'Maria' && got.lastName === 'Gonzalez' && got.jobTitle === 'Director of Engineering' && got.organization === 'Northwind Systems', JSON.stringify(got));
  ok('real OCR extracts phone, email, website', got.phoneWork === '+1 (312) 555-0147' && got.email === 'maria.gonzalez@northwind.com' && got.website === 'https://northwind.com', JSON.stringify(got));
  ok('real OCR extracts street, city, state, zip', got.street === '233 South Wacker Drive' && got.city === 'Chicago' && got.state === 'IL' && got.zip === '60606', JSON.stringify(got));
  ok('user told the form was filled', (await text('toastMessage')).includes('Form filled'));
  await page.waitForFunction((n) => { const i = document.getElementById('reviewImage'); return i.complete && i.naturalWidth && (i.getAttribute('src') || '') !== n; }, photoBefore.src, { timeout: 5000 }).catch(() => {});
  const photoAfter = await photoSize();
  ok('HQ-0479 f3: after Fill details the photo kept is never bigger than before, nor than the reader uses (1800 px)', photoAfter.w && Math.max(photoAfter.w, photoAfter.h) <= 1800
    && photoAfter.w * photoAfter.h <= photoBefore.w * photoBefore.h, JSON.stringify({ photoBefore: { ...photoBefore, src: photoBefore.src.slice(0, 16) }, photoAfter: { ...photoAfter, src: photoAfter.src.slice(0, 16) } }));
  if (!process.env.SERVE_DIR) {
    // The same rule on a big photo with desk around the card: right-sized as it is, and only the card once the corners are on it
    const f3 = await page.evaluate(async () => {
      const { CropEditor } = await import('/src/modules/mod03-camera/cropEditor.js');
      const box = document.createElement('div'); box.style.cssText = 'position:fixed;left:-9999px;top:0;width:400px;height:300px';
      box.innerHTML = '<div class="s"><div class="v"><img><svg><path></path><polygon></polygon></svg><button data-corner="0"></button><button data-corner="1"></button><button data-corner="2"></button><button data-corner="3"></button></div></div>';
      document.body.append(box);
      const c = document.createElement('canvas'); c.width = 2600; c.height = 1600; const x = c.getContext('2d');
      x.fillStyle = '#222'; x.fillRect(0, 0, 2600, 1600); x.fillStyle = '#fff'; x.fillRect(600, 400, 1400, 800);
      const img = box.querySelector('img');
      const ed = new CropEditor({ image: img, stage: box.querySelector('.s'), view: box.querySelector('.v'), overlay: box.querySelector('svg'), polygon: box.querySelector('polygon'), shade: box.querySelector('path') });
      await new Promise(r => { img.onload = r; img.src = c.toDataURL('image/png'); });
      const size = (url) => new Promise(r => { const i = new Image(); i.onload = () => r([i.naturalWidth, i.naturalHeight]); i.src = url; });
      const whole = await size(ed.getCroppedImage({ maxSide: 1800 }));
      const same = ed.getCroppedImage() === img.src;
      ed.setCorners([{ x: 600, y: 400 }, { x: 2000, y: 400 }, { x: 2000, y: 1200 }, { x: 600, y: 1200 }]);
      const card = await size(ed.getCroppedImage({ maxSide: 1800 }));
      // HQ-0479 f1: a held blob: photo turns into a new blob: photo, the unturned one is let go of, and readers get text
      await new Promise(r => { img.onload = r; img.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(c.toDataURL('image/png').split(',')[1]), ch => ch.charCodeAt(0))], { type: 'image/png' })); });
      const revoked = []; const keep = URL.revokeObjectURL; URL.revokeObjectURL = (u) => { revoked.push(u); keep.call(URL, u); };
      const unturned = img.getAttribute('src'); ed.rotate(1); const turned = img.getAttribute('src');
      URL.revokeObjectURL = keep;
      await new Promise(r => { if (img.complete && img.naturalWidth) r(); else img.onload = r; });
      const f1 = { blob: unturned.startsWith('blob:') && turned.startsWith('blob:') && turned !== unturned, released: revoked.length === 1 && revoked[0] === unturned,
        turnedSize: [img.naturalWidth, img.naturalHeight].join(), toRead: ed.getCroppedImage().slice(0, 15) };
      box.remove();
      return { whole, same, card, f1 };
    });
    ok('HQ-0479 f3: a 2600 px photo is brought down to 1800 px; with the corners on the card only the card is kept (1400 x 800); no size asked = unchanged', f3.whole.join() === '1800,1108' && f3.same && f3.card.join() === '1400,800', JSON.stringify(f3));
    ok('HQ-0479 f1: a photo held as a blob: URL turns into a new one, the old one is released, and the reader is handed a PNG copy', f3.f1.blob && f3.f1.released && f3.f1.turnedSize === '1600,2600' && f3.f1.toRead === 'data:image/png;', JSON.stringify(f3.f1));
  }
  ok('Fields card: the form popped in once on the hand-off (all boxes together, after the text was in them)', Number(await page.getAttribute('#fieldsForm', 'data-pops')) === popsBefore + 1, popsBefore + ' -> ' + await page.getAttribute('#fieldsForm', 'data-pops'));
  if (!process.env.SERVE_DIR) {
    const seen = await page.evaluate(() => window.__busSeen);
    ok('bus carries no photo or OCR text, only signals', seen.length === 2 && !seen.some(d => /data:image|Gonzalez|northwind/i.test(d)), seen.join(' | ').slice(0, 300));
  }
  ok('audit log records OCR (not simulated)', (await text('auditLog')).includes('OCR text extracted') && !(await text('auditLog')).includes('simulated'));
  const qrAfter = await decodeQr(page);
  ok('QR follows OCR result', qrAfter && qrAfter.includes('FN:Maria Gonzalez\r\n') && qrAfter.includes('N:Gonzalez;Maria;;;\r\n'), qrAfter);
  ok('scanned name and address replace the previous ones whole (no leftover prefix, suite)', (await val('namePrefix')) === '' && (await val('nameSuffix')) === '' && (await val('middleName')) === '' && (await val('unitNumber')) === '', [await val('namePrefix'), await val('unitNumber')].join('|'));

  // Gatekeeper
  const blocked = await page.evaluate(() => fetch('https://example.com/x').then(() => 'ALLOWED', () => 'blocked'));
  await page.waitForTimeout(100);
  ok('gatekeeper blocks external fetch and logs it', blocked === 'blocked' && (await text('auditLog')).includes('Blocked fetch'));

  const other = await page.evaluate(() => {
    const r = {};
    try { const x = new XMLHttpRequest(); x.open('GET', 'https://example.com/'); r.xhr = 'ALLOWED'; } catch (e) { r.xhr = 'blocked'; }
    try { new WebSocket('wss://example.com'); r.ws = 'ALLOWED'; } catch (e) { r.ws = 'blocked'; }
    try { new EventSource('https://example.com/s'); r.es = 'ALLOWED'; } catch (e) { r.es = 'blocked'; }
    r.beacon = navigator.sendBeacon('https://example.com/b', 'x') ? 'ALLOWED' : 'blocked';
    return r;
  });
  ok('gatekeeper blocks XHR, WebSocket, EventSource, sendBeacon', Object.values(other).every(v => v === 'blocked'), JSON.stringify(other));
  const sameOrigin = await page.evaluate(() => fetch('/index.html').then(r => r.status, () => 'blocked'));
  ok('same-origin fetch still allowed', sameOrigin === 200, String(sameOrigin));
  await page.evaluate(() => fetch('https://example.com/secret-path?name=Maria').catch(() => {})); await page.waitForTimeout(100);
  const log = await text('auditLog');
  ok('audit log names only the blocked host, never the path or query', (await page.$$eval('#auditLog li', ls => ls.map(l => l.textContent.trim().split(' → ').pop()))).some(u => u === 'https://example.com') && !log.includes('secret-path') && !log.includes('Maria'), log.slice(0, 200));
  ok('event bus is not exposed on window', await page.evaluate(() => typeof window.vCGE === 'undefined'));
  ok('network lock is the first script and installed', await page.evaluate(() => document.scripts[0].src.endsWith('/src/modules/mod01-shell/netLock.js') && !!fetch[Symbol.for('vcge.netLock')]));
  const guardRefuses = await page.evaluate(() => new Promise(resolve => {
    const w = new Worker(`src/modules/mod01-shell/workerGuard.js#${encodeURIComponent('https://example.com/evil.js')}`);
    w.onerror = (e) => { e.preventDefault(); w.terminate(); resolve('refused'); };
    setTimeout(() => { w.terminate(); resolve('loaded'); }, 2000);
  }));
  ok('OCR worker lock refuses a script from another host', guardRefuses === 'refused', guardRefuses);

  // Flip, and the Settings sheet (MOD01 step 4): hand, colour-blind mode, theme and font, saved as one small entry
  await page.click('#flipCardBtn'); await settled(page);
  ok('card flips', (await page.$eval('#card3DFlipper', el => el.style.transform)) === 'rotateY(180deg)');
  const settingsKeys = () => page.evaluate(() => Object.keys(localStorage));
  const htmlState = () => page.evaluate(() => ({ hand: document.documentElement.dataset.hand, cb: document.documentElement.dataset.cb, font: document.documentElement.dataset.font,
    dark: document.documentElement.classList.contains('dark'), body: getComputedStyle(document.body).fontFamily, entry: localStorage.getItem('vcge_settings') }));
  ok('before any change: nothing is stored, right hand, Inter, dark', (await settingsKeys()).length === 0 && (await htmlState()).hand === 'right' && (await htmlState()).dark && /Inter/.test((await htmlState()).body), JSON.stringify(await htmlState()));
  await page.click('#navSettings');
  ok('the cog opens Settings (0.8 sheet): theme swatches, Appearance, the six styles, text size, font, the Left-handed, colour-blind, texture and Plain look switches, and the disclaimer', await page.isVisible('#settingsSheet') && await page.isVisible('#handToggle') && await page.isVisible('#cbToggle') && await page.isVisible('#dyslexiaToggle') && await page.isVisible('#themeSummary')
    && await page.isVisible('#appearanceChips') && (await page.$$eval('#styleChips button', bs => bs.map(b => b.textContent).join())) === 'Herd,Material,iOS,Windows,GNOME,KDE'
    && await page.isVisible('#sizeRange') && await page.isVisible('#fontSelect') && await page.isVisible('#texToggle') && await page.$eval('#plainToggle', c => c.hasAttribute('data-fixed') === (document.documentElement.dataset.edition === 'plain')) && (EDITION_PLAIN ? /This is the Plain edition/ : /No animal characters or pictures/).test(await text('plainNote'))
    && (await text('settingsNote')) === 'vCGE keeps one small settings file on this device (hand, colors, theme, appearance, style, texture, font, text size, wipe time, Plain look, the opening splash, screen language, and whether you have seen the tour). Nothing you scan, upload or type is ever saved.');
  // raven575 (2026-11-03): the theme box starts closed, naming the theme in use; one tap shows the 3 quick picks, More themes stays closed
  ok('the theme box starts closed and names Herd; no swatch shows until it is opened', !(await page.$eval('#themePicker', d => d.open)) && (await text('themeSummaryName')) === 'Herd'
    && !(await page.isVisible('#appThemes [data-family="herd"]')));
  await page.click('#themeSummary');
  ok('one tap opens the quick picks Herd, Signal, Graphite (Herd pressed); More themes stays closed', (await page.$$eval('#appThemes [data-family]', bs => bs.filter(b => b.getBoundingClientRect().height > 0).map(b => b.dataset.family).join())) === 'herd,signal,graphite'
    && (await page.$eval('#appThemes [data-family="herd"]', b => b.getAttribute('aria-pressed'))) === 'true' && !(await page.$eval('#moreThemes', d => d.open)) && !(await page.isVisible('#moreThemesGrid [data-family="evergreen"]')));
  ok('the font list is the seven fonts, alphabetical, Inter chosen', (await page.$$eval('#fontSelect option', os => os.map(o => o.textContent).join('|'))) === 'Atkinson Hyperlegible|Comic Neue|Inter|Lexend|Macondo|OpenDyslexic|Tinos'
    && (await page.$eval('#fontSelect', s => s.selectedOptions[0].textContent)) === 'Inter');
  ok('every settings control is at least 44 px tall (the switches are 34 px tracks in a row at least 44 px tall)', (await page.$$eval('#themeSummary, #appThemes button, #appearanceChips button, #styleChips button, #fontSelect', els => els.map(e => e.getBoundingClientRect().height))).every(h => h >= 44)
    && (await page.$$eval('#dyslexiaToggle, #handToggle, #cbToggle, #texToggle, #sizeRange', els => els.map(e => e.closest('.r5-sw-row, .r5-range').getBoundingClientRect().height))).every(h => h >= 44));
  await page.click('label[for="dyslexiaToggle"]');
  ok('Dyslexia-friendly font on: OpenDyslexic is the font (code 3 saved) and the font list shows it', (await htmlState()).font === '3' && /OpenDyslexic/.test((await htmlState()).body)
    && (await page.$eval('#fontSelect', s => s.selectedOptions[0].textContent)) === 'OpenDyslexic' && (await htmlState()).entry === 'hand=0;cb=0;theme=0;font=3;size=0;wipe=0', JSON.stringify(await htmlState()));
  await page.click('label[for="dyslexiaToggle"]');
  ok('Dyslexia-friendly font off: back to Inter (code 0)', (await htmlState()).font === '0' && /Inter/.test((await htmlState()).body) && !(await page.$eval('#dyslexiaToggle', c => c.checked)) && (await htmlState()).entry === 'hand=0;cb=0;theme=0;font=0;size=0;wipe=0');
  await setTheme(page, 1);
  ok('theme Light: light mode and the entry appears, one key, name=number pairs', !(await htmlState()).dark && (await settingsKeys()).join() === 'vcge_settings' && (await htmlState()).entry === 'hand=0;cb=0;theme=1;font=0;size=0;wipe=0');
  // App themes (raven575's test report, 2026-10-22): Basic, the Autumn colours and, in the branded edition only, a dark and a light per character
  const themeState = () => page.evaluate(() => ({ id: document.documentElement.dataset.appTheme || '', dark: document.documentElement.classList.contains('dark'),
    bg: getComputedStyle(document.body).backgroundColor, primary: getComputedStyle(document.getElementById('dockNext')).backgroundColor,
    on: getComputedStyle(document.querySelector('.vcge-step[data-state="now"]')).color, entry: localStorage.getItem('vcge_settings') }));
  const themeGroups = await page.evaluate(() => [...document.querySelectorAll('#appThemes > *, #moreThemesGrid > *')].reduce((a, el) => { if (el.classList.contains('r5-tgroup')) a.push([el.textContent, 0]); else a[a.length - 1][1]++; return a; }, []).map(g => g.join(':')).join('|'));
  ok(EDITION_PLAIN ? 'the theme swatches are 3 quick picks (Herd = Dark + Light, Signal, Graphite), then Everyday (2), Seasonal (7) and Autumn (8) under More themes, no characters in plain' : 'the theme swatches are 3 quick picks (Herd = Dark + Light, Signal, Graphite), then Everyday (2), Seasonal (7), Autumn (8) and Team vCGE (9 characters, each light and dark) under More themes',
    themeGroups === (EDITION_PLAIN ? 'Quick picks:3|Everyday:2|Seasonal:7|Autumn:8' : 'Quick picks:3|Everyday:2|Seasonal:7|Autumn:8|Team vCGE:9'), themeGroups);
  // Phone test 562 (11-23): five fixed columns let "Cornerstone" run into "Shutout"; the font box cut "OpenDyslexi"
  const fitState = await page.evaluate(async () => {
    const box = document.getElementById('themePicker'), more = document.getElementById('moreThemes'), was = [box.open, more.open];
    box.open = true; more.open = true;
    const names = [...document.querySelectorAll('#appThemes .r5-swatch > span, #moreThemesGrid .r5-swatch > span')].map(s => s.getBoundingClientRect()).filter(r => r.width);
    let overlaps = 0;
    names.forEach((a, i) => names.slice(i + 1).forEach(c => { if (a.left < c.right - 0.5 && c.left < a.right - 0.5 && a.top < c.bottom - 0.5 && c.top < a.bottom - 0.5) overlaps++; }));
    const sel = document.getElementById('fontSelect'), was2 = sel.value, cs = () => getComputedStyle(sel), ctx = document.createElement('canvas').getContext('2d');
    const cut = [];
    for (const v of ['3', '1']) {
      sel.value = v; sel.dispatchEvent(new Event('change', { bubbles: true })); await document.fonts.ready;
      ctx.font = `${cs().fontWeight} ${cs().fontSize} ${cs().fontFamily}`;
      const need = ctx.measureText(sel.selectedOptions[0].textContent).width + parseFloat(cs().paddingLeft) + parseFloat(cs().paddingRight);
      if (need > sel.clientWidth) cut.push(`${sel.selectedOptions[0].textContent} ${Math.round(need)}>${sel.clientWidth}`);
    }
    sel.value = was2; sel.dispatchEvent(new Event('change', { bubbles: true }));
    [box.open, more.open] = was;
    // The Language row shares the font row's layout: its hint must wrap inside the row, never run past it
    const hint = document.getElementById('langHint'), row = hint && hint.closest('.r5-font-row');
    if (hint && row && hint.getClientRects().length) {
      const h = hint.getBoundingClientRect(), r = row.getBoundingClientRect();
      if (hint.scrollWidth > hint.clientWidth + 1 || h.right > r.right + 0.5) cut.push(`langHint ${Math.round(h.right)}>${Math.round(r.right)}`);
    }
    return { names: names.length, overlaps, cut };
  });
  ok('Settings fit (phone test 562): no two theme names overlap, and the font box shows OpenDyslexic and Atkinson Hyperlegible in full, and the Language hint wraps inside its row', fitState.names > 0 && fitState.overlaps === 0 && fitState.cut.length === 0, JSON.stringify(fitState));
  // Premium controls (raven575 11-23): in the Herd style buttons get a lift (top light line, bottom shadow) and sliders an
  // accent fill up to their value; the platform styles keep their own look
  const premium = await page.evaluate(async () => {
    const html = document.documentElement, was = html.dataset.style, quiet = document.getElementById('navSettings'), range = document.getElementById('sizeRange');
    const lang = document.getElementById('langSelect'), flip = document.getElementById('flipCardBtn');
    const look = () => ({ shadow: getComputedStyle(quiet).boxShadow, face: getComputedStyle(quiet).backgroundImage, select: getComputedStyle(lang).appearance,
      chevron: (getComputedStyle(lang).backgroundImage.match(/linear-gradient/g) || []).length, pill: getComputedStyle(flip).boxShadow });
    html.dataset.style = 'herd'; const herd = look();
    html.dataset.style = 'material'; const material = look();
    html.dataset.style = was;
    const old = range.value, fills = [];
    for (const v of [range.min, range.max]) { range.value = v; range.dispatchEvent(new Event('input', { bubbles: true })); fills.push(range.style.getPropertyValue('--ctl-fill')); }
    range.value = old; range.dispatchEvent(new Event('input', { bubbles: true }));
    return { herd, material, fills, now: range.style.getPropertyValue('--ctl-fill') };
  });
  ok('premium controls: Herd buttons and the card pills carry the lift (inset top line + shadow) and a face, drop-downs show the drawn chevron; Material does not; the text size slider fills 0% to 100% with its value',
    /inset/.test(premium.herd.shadow) && /gradient/.test(premium.herd.face) && !/gradient/.test(premium.material.face) && premium.herd.shadow !== premium.material.shadow
    && premium.herd.select === 'none' && premium.herd.chevron === 3 && premium.material.select !== 'none' && /inset/.test(premium.herd.pill) && premium.herd.pill !== premium.material.pill
    && premium.fills.join() === '0%,100%' && /%$/.test(premium.now), JSON.stringify(premium));
  // The dock's steps and buttons fade their colour (deck.css): read only once no fade is running on the step in view,
  // the primary button or the page (getAnimations() starts any pending fade first, so it can't be read too early)
  const themeSettled = () => page.waitForFunction(() => [document.querySelector('.vcge-step[data-state="now"]'), document.getElementById('dockNext'), document.body]
    .every(el => el && el.getAnimations().length === 0), null, { timeout: 5000 });
  await setTheme(page, 2); await themeSettled();
  const pumpkin = await themeState();
  ok('Pumpkin colours the page, the primary button and the step in view, stays light, and its code 2 is saved', pumpkin.id === 'pumpkin' && !pumpkin.dark && pumpkin.bg === 'rgb(243, 221, 206)'
    && pumpkin.primary === 'rgb(225, 107, 24)' && pumpkin.on === 'rgb(225, 107, 24)' && pumpkin.entry === 'hand=0;cb=0;theme=2;font=0;size=0;wipe=0', JSON.stringify(pumpkin));
  ok('the closed box names the theme in use (Pumpkin) and More themes opened itself for it', (await text('themeSummaryName')) === 'Pumpkin' && await page.$eval('#moreThemes', d => d.open));
  if (!EDITION_PLAIN) {
    await setTheme(page, 12); await themeSettled();
    const shutout = await themeState();
    ok('Shutout the Box Turtle (dark) turns dark mode on with its own colours, code 12 saved', shutout.id === 'shutout-dark' && shutout.dark && shutout.bg === 'rgb(28, 32, 14)'
      && shutout.entry === 'hand=0;cb=0;theme=12;font=0;size=0;wipe=0', JSON.stringify(shutout));
  }
  await setTheme(page, 1); await themeSettled();
  const backLight = await themeState();
  ok('back to Light: Creative\'s Herd light colours (0.8), light mode', backLight.id === 'light' && backLight.bg === 'rgb(245, 242, 250)' && !(await htmlState()).dark && (await htmlState()).entry === 'hand=0;cb=0;theme=1;font=0;size=0;wipe=0', JSON.stringify(backLight));
  // 0.8 (CRTV-0020): one Seasonal theme end to end, then the pilot emblems and the dot texture stay out of the way
  await setTheme(page, 47); await themeSettled();
  const pumpkinDark = await themeState();
  ok('Seasonal Pumpkin (dark), code 47: its colours, dark mode on, saved', pumpkinDark.id === 'pumpkin-dark' && pumpkinDark.dark && pumpkinDark.entry === 'hand=0;cb=0;theme=47;font=0;size=0;wipe=0', JSON.stringify(pumpkinDark));
  await setTheme(page, 1); await themeSettled();
  const art = await page.evaluate(() => ({ cards: [...document.querySelectorAll('.deck-card')].map(c => { const e = c.querySelector(':scope > .vcge-emblem'); return e ? c.dataset.card + ':' + e.dataset.pilot + ':' + getComputedStyle(e).pointerEvents : c.dataset.card + ':none'; }).join(),
    tex: (() => { const t = document.querySelector('svg.vcge-tex'); return t ? getComputedStyle(t).pointerEvents + '/' + t.getAttribute('aria-hidden') : 'none'; })() }));
  ok('0.8: each card shows its pilot\'s line emblem behind the content and the dot texture sits behind the deck, none of them taking a tap',
    art.cards === 'welcome:shutout:none,capture:iris:none,read:glyph:none,fields:pidge:none,card:flipside:none,share:airlock:none' && art.tex === 'none/true', JSON.stringify(art));
  // Wide windows (raven575 11-04): the current card's emblem is drawn whole behind the deck instead of cut at its edge,
  // and on big screens a sparse tile of whole small copies stays clear of the deck's column
  const vpWas = page.viewportSize();
  await page.setViewportSize({ width: 1920, height: 900 });
  await page.waitForFunction(() => document.documentElement.dataset.emblemField === 'on' && document.documentElement.dataset.tier === 'monitor' && document.querySelector('.vcge-field-tile svg'), null, { timeout: 5000 }).catch(() => {});
  const wide = await page.evaluate(() => { const d = document.getElementById('deck').getBoundingClientRect(), one = document.querySelector('.vcge-field-one svg'), r = one && one.getBoundingClientRect();
    const marks = [...document.querySelectorAll('.vcge-field-tile svg')].map(m => m.getBoundingClientRect()).filter(m => m.right > 0 && m.left < innerWidth);
    const cardEm = document.querySelector('.deck-card.is-current > .vcge-emblem');
    return { field: document.documentElement.dataset.emblemField, whole: !!r && r.width > 100 && r.left >= 0 && r.right <= innerWidth && r.top >= 0, beyond: !!r && (r.right > d.right || r.left < d.left), card: (document.querySelector('.deck-card.is-current') || {}).dataset?.card, at: r ? [Math.round(r.left), Math.round(r.right), Math.round(d.left), Math.round(d.right)].join() : '',
      marks: marks.length, clear: marks.every(m => m.right < d.left - 40 || m.left > d.right + 40), tileShown: getComputedStyle(document.querySelector('.vcge-field-tile')).display !== 'none',
      cardCopy: cardEm ? getComputedStyle(cardEm).visibility : 'none', width: innerWidth, tier: document.documentElement.dataset.tier, taps: getComputedStyle(document.querySelector('.vcge-field')).pointerEvents,
      deckWide: d.width > 1000, noRoom: Math.max(d.left, innerWidth - d.right) - 48 < 220 * 1.5 }; });
  ok('wide window: the current card\'s emblem shows whole past an edge of the deck (its clipped copy steps aside), and a sparse tile of whole small copies keeps clear of the deck, taking no taps',
    // (since the easy + premium layout, step 1, the deck itself spreads across a monitor, so the emblem sits whole inside
    // its wider column and the tile only has room in the narrow bands beside it; a phone-sized deck still shows it past the edge)
    wide.field === 'on' && wide.whole && (wide.beyond || wide.deckWide) && wide.cardCopy === 'hidden' && wide.tileShown && (wide.marks >= 2 || wide.noRoom) && wide.clear && wide.taps === 'none', JSON.stringify(wide));
  // (the layer must never widen the page: a phone browser zooms out to fit anything past the edge, and the page then
  // stays wide; iPhone CI 11-04 kept the 1920 tier after going to 1280)
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForFunction(() => document.documentElement.dataset.tier === 'laptop', null, { timeout: 5000 }).catch(() => {});
  const laptop = await page.evaluate(() => ({ field: document.documentElement.dataset.emblemField, tileShown: getComputedStyle(document.querySelector('.vcge-field-tile')).display !== 'none',
    tier: document.documentElement.dataset.tier, width: innerWidth, page: document.documentElement.scrollWidth }));
  // (a laptop's deck now fills the window, so the card keeps its own emblem and no page layer is needed)
  ok('laptop window: the deck fills the width, so the card keeps its own emblem; the small tile does not show (only from 1600 px)', laptop.field === 'off' && !laptop.tileShown && laptop.width === 1280 && laptop.page <= 1280, JSON.stringify(laptop));
  if (vpWas) { await page.setViewportSize(vpWas); await page.waitForTimeout(300); }
  await setHand(page, true);
  const headerOrder = () => page.evaluate(() => ['navSettings', 'navVault', 'navWelcome', 'navCapture', 'navShare'].map(id => document.getElementById(id).getBoundingClientRect().left));
  const [xSettings, xVault, xMark, xCapture, xShare] = await headerOrder();
  // 0.8 redo R5 (gap list 7a): the trash left the cards; the wipe lives in the Vault sheet, the same for either hand
  const trashSide = () => page.evaluate(() => document.querySelectorAll('.deck-card .vcge-trash').length === 0 && !!document.querySelector('#vaultPage #wipeVaultBtn use[href$="#trash"]') ? 'vault' : 'card');
  ok('Left hand (the Left-handed switch) mirrors the top bar (Settings far left, the session pill beside it, the vCGE mark on the right; the dock\'s steps keep their order, as in the mock-up); no card carries a trash button, the wipe is in the Vault sheet',
    (await htmlState()).hand === 'left' && xSettings < xVault && xVault < xMark && xCapture < xShare && (await trashSide()) === 'vault' && (await htmlState()).entry === 'hand=1;cb=0;theme=1;font=0;size=0;wipe=0', JSON.stringify([xSettings, xVault, xMark, xCapture, xShare, await trashSide()]));
  await setHand(page, false);
  const [rSettings, rVault, rMark] = await headerOrder();
  ok('Right hand puts it back: the mark first, the session pill then Settings at the far right, the wipe still in the Vault sheet', rMark < rVault && rVault < rSettings && (await trashSide()) === 'vault' && (await htmlState()).hand === 'right');
  await page.check('#cbToggle'); await themeSettled();
  ok('colour-blind mode sets html[data-cb="1"] (MOD02 reads it) and the step in view is marked in blue with its label underlined', (await htmlState()).cb === '1' && (await htmlState()).entry === 'hand=0;cb=1;theme=1;font=0;size=0;wipe=0'
    && await page.$eval('.vcge-step[data-state="now"]', b => getComputedStyle(b).color === 'rgb(37, 99, 235)' && /underline/.test(getComputedStyle(b.querySelector('span')).textDecorationLine)));
  // The switch knob carries no mark on or off; the word beside it says On or Off (raven575, 2026-11-10)
  const knob = await page.$eval('#cbToggle', el => getComputedStyle(el, '::after').content);
  const words = await page.$$eval('#settingsSheet .r5-onoff', ws => ws.map(w => `${w._for.id}:${w.textContent}`).join());
  ok('switches: the knob stays plain when on (no tick), and the word beside each switch says On or Off',
    (knob === '""' || knob === 'none' || knob === 'normal') && /cbToggle:On/.test(words) && /handToggle:Off/.test(words), JSON.stringify({ knob, words }));
  // Colour vision: a picture drop-down; Red-weak moves good and stop to blue and orange, keeps words and marks, saves cb=2
  await page.click('.r5-cvd-row .vcge-pick-btn');
  const cvdRows = await page.$$eval('.r5-cvd-row [role="option"]', os => os.map(o => `${o.querySelector('b').textContent}:${Math.round(o.getBoundingClientRect().height) >= 52}`).join('|'));
  await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  ok('picture drop-down: Escape closes only the list, never the Settings sheet around it (Checkers, 2026-11-10)',
    await page.$eval('.r5-cvd-row .vcge-pick-list', l => l.hidden) && await page.isVisible('#settingsSheet') && (await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('vcge-pick-btn'))));
  await page.click('.r5-cvd-row .vcge-pick-btn');
  await page.click('.r5-cvd-row [role="option"][data-value="2"]');
  const cvd = await page.evaluate(() => ({ cvd: document.documentElement.dataset.cvd, cb: document.documentElement.dataset.cb, good: document.documentElement.style.getPropertyValue('--vcge-good'), entry: localStorage.getItem('vcge_settings') }));
  ok('colour vision: five choices with a picture each, big enough for a finger; Red-weak saves cb=2, keeps words and marks and moves "good" to blue',
    cvdRows === 'Typical:true|Red-weak (protan):true|Green-weak (deutan):true|Blue-weak (tritan):true|No colour:true' && cvd.cvd === 'protan' && cvd.cb === '1' && /^#(1d4ed8|8ab4ff)$/.test(cvd.good) && /cb=2;/.test(cvd.entry), JSON.stringify({ cvdRows, cvd }));
  // Step 6 (easy + premium): the named colour set follows the choice: a real "go" (a pressed switch) and a real "stop"
  // (the wipe dialog's No) turn blue and orange, and nothing is laid over the page, so the photo and card stay true
  const swatch = (v) => page.evaluate((name) => { const d = document.createElement('i'); d.style.color = `var(${name})`; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; }, v);
  const cvdSet = { good: await swatch('--good-600'), stop: await swatch('--stop-600'), filter: await page.evaluate(() => getComputedStyle(document.documentElement).filter) };
  ok('colour vision (step 6): Red-weak swaps the named set (go blue, stop orange) and lays no filter over the page',
    cvdSet.good === 'rgb(37, 99, 235)' && cvdSet.stop === 'rgb(234, 88, 12)' && cvdSet.filter === 'none', JSON.stringify(cvdSet));
  // Blue-weak: colour-blind mode's "on" fill (the dock's main button, pressed switches) turns teal with the set, not
  // the old fixed blue (raven575's Android run, 2026-11-16: "Scan another" stayed blue)
  await page.click('.r5-cvd-row .vcge-pick-btn');
  await page.click('.r5-cvd-row [role="option"][data-value="4"]');
  // Wait for the choice to land on the page (WebKit can be slow to close the list), then on the dock's colour itself
  // (the iPhone WebKit job, slow under load, was still mid-fade at 450 ms on PR #47)
  await page.waitForFunction(() => document.documentElement.dataset.cvd === 'tritan', null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(450);   // past the button's 200 ms colour fade
  await page.waitForFunction(() => { const probe = document.createElement('i'); probe.style.color = 'var(--good-600)'; document.body.appendChild(probe);
    const good = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(document.getElementById('dockNext')).backgroundColor === good; }, null, { timeout: 3000 }).catch(() => {});
  const tritan = await page.evaluate(() => { const d = document.getElementById('dockNext'), r = document.documentElement, cs = getComputedStyle(r);
    return { bg: getComputedStyle(d).backgroundColor, cvd: r.dataset.cvd || '', cb: r.dataset.cb || '', cbOn: cs.getPropertyValue('--cb-on').trim(), disabled: d.disabled }; });
  ok('colour vision: Blue-weak turns the dock\'s main button teal (its good colour), not blue', tritan.bg === (await swatch('--good-600')) && tritan.bg === 'rgb(13, 148, 136)', JSON.stringify(tritan));
  await page.selectOption('#cvdSelect', '0');
  ok('colour vision (step 6): Typical gives the named set back its green and red', (await swatch('--good-600')) === 'rgb(22, 163, 74)' && (await swatch('--stop-600')) === 'rgb(220, 38, 38)');
  ok('colour vision: Typical goes back to plain colour-blind mode (cb=1)', !(await page.evaluate(() => document.documentElement.dataset.cvd)) && /cb=1;/.test((await htmlState()).entry));
  ok('App look says it changes the app, never the card, and points to Card design', (await page.textContent('#appThemesLabel')).trim() === 'App look' && /Your card keeps its own design/.test(await page.textContent('#appLookNote')) && await page.isVisible('#cardDesignLink'));
  await page.selectOption('#fontSelect', { label: 'Lexend' });
  ok('the UI font follows the drop-down (Lexend) and its fixed code is saved', /Lexend/.test((await htmlState()).body) && (await htmlState()).entry === 'hand=0;cb=1;theme=1;font=2;size=0;wipe=0');
  // 0.8 redo R5: the six platform styles, the texture switch and Appearance System, in the same one entry
  const look = () => page.evaluate(() => ({ style: document.documentElement.dataset.style, tex: document.documentElement.dataset.tex, texShown: getComputedStyle(document.querySelector('svg.vcge-tex')).display !== 'none',
    radius: getComputedStyle(document.querySelector('#settingsSheet .vcge-sheet-panel')).borderTopLeftRadius, entry: localStorage.getItem('vcge_settings') }));
  ok('Style starts on Herd and the texture is on', (await look()).style === 'herd' && (await look()).tex === 'on' && (await look()).texShown && await page.$eval('#styleChips [data-style="herd"]', b => b.getAttribute('aria-pressed') === 'true'));
  const styleRadius = {};
  for (const [id, code] of [['material', 1], ['ios', 2], ['windows', 3], ['gnome', 4], ['kde', 5]]) {
    await page.click(`#styleChips [data-style="${id}"]`); await page.waitForTimeout(50);
    const l = await look(); styleRadius[id] = l.radius;
    ok(`Style ${id}: html[data-style="${id}"], its chip pressed, code ${code} saved after the six older names`, l.style === id && l.entry === `hand=0;cb=1;theme=1;font=2;size=0;wipe=0;style=${code}`
      && await page.$eval(`#styleChips [data-style="${id}"]`, b => b.getAttribute('aria-pressed') === 'true'), JSON.stringify(l));
    // iOS and GNOME draw the chips as one segmented bar; on a phone it wraps into even rows so no name is cut or overlaps
    const was = page.viewportSize(); await page.setViewportSize({ width: 412, height: 915 }); await page.waitForTimeout(150);
    const cut = await page.$$eval('#styleChips button', bs => bs.filter(b => b.scrollWidth > b.clientWidth + 1).map(b => b.textContent.trim()));
    await page.setViewportSize(was); await page.waitForTimeout(150);
    ok(`Style ${id}: on a phone every style name fits inside its chip`, cut.length === 0, cut.join());
  }
  ok('each style shapes the sheets its own way (Material 28 px, iOS 34, Windows 8, GNOME 12, KDE 8 corners)', JSON.stringify(styleRadius) === '{"material":"28px","ios":"34px","windows":"8px","gnome":"12px","kde":"8px"}', JSON.stringify(styleRadius));
  await page.click('#styleChips [data-style="herd"]');
  ok('back to Herd: style leaves the entry again', (await look()).style === 'herd' && (await look()).entry === 'hand=0;cb=1;theme=1;font=2;size=0;wipe=0');
  await page.click('label[for="texToggle"]');
  ok('Background texture off: the dot texture goes and tex=1 is saved', (await look()).tex === 'off' && !(await look()).texShown && (await look()).entry === 'hand=0;cb=1;theme=1;font=2;size=0;wipe=0;tex=1', JSON.stringify(await look()));
  await page.click('label[for="texToggle"]');
  ok('Background texture on again', (await look()).tex === 'on' && (await look()).texShown && (await look()).entry === 'hand=0;cb=1;theme=1;font=2;size=0;wipe=0');
  // Camera sounds (HQ-0479 g11): the volume slider behind a padlock (raven575 21:46 UTC 2026-12-10), the switch free (sliders only,
  // 17:54 UTC 2026-12-15), with a live preview (21:47 UTC)
  await page.evaluate(() => { window.__tones = 0; const P = window.AudioContext || window.webkitAudioContext; if (P) { const make = P.prototype.createOscillator; P.prototype.createOscillator = function () { window.__tones++; return make.call(this); }; } });
  const snd = () => page.evaluate(() => ({ locked: document.getElementById('soundVolLock').dataset.locked, swPadlock: !!document.getElementById('soundsToggle').closest('.r5-lockable') || !!document.querySelector('[aria-controls="soundsToggle"]'), sw: document.getElementById('soundsToggle').disabled, vol: document.getElementById('soundVol').disabled,
    pressed: document.querySelector('#soundVolLock .r5-padlock').getAttribute('aria-pressed'), entry: localStorage.getItem('vcge_settings'), tones: window.__tones, note: document.getElementById('soundNote').textContent }));
  const locked0 = await snd();
  await page.$eval('#soundVol', el => el.scrollIntoView({ block: 'center' }));
  const box = await page.$eval('#soundVol', el => { const r = el.getBoundingClientRect(); return { x: r.right - 4, y: r.top + r.height / 2 }; });
  await page.mouse.click(box.x, box.y); await page.waitForTimeout(100);
  const tried = await snd();
  ok('g11 padlock: the volume starts locked and the sounds switch has no padlock; a tap on the locked slider changes nothing; the click note is there', locked0.locked === '1' && !locked0.swPadlock && !locked0.sw && locked0.vol && locked0.pressed === 'false' && tried.entry === locked0.entry
    && /camera click can't be turned off/.test(locked0.note), JSON.stringify({ locked0, tried }));
  await page.click('#soundVolLock .r5-padlock'); await page.waitForTimeout(50);
  await page.$eval('#soundVol', el => { el.value = '8'; el.dispatchEvent(new Event('input', { bubbles: true })); }); await page.waitForTimeout(100);
  const open = await snd();
  ok('g11 padlock: the volume\'s own padlock unlocks it; vol=8 is saved and the chime plays as a preview', open.locked === '0' && !open.vol && !open.sw && open.pressed === 'true' && /;vol=8$/.test(open.entry) && open.tones >= 2, JSON.stringify(open));
  await page.click('label[for="soundsToggle"]'); await page.waitForTimeout(50);
  ok('g11: Camera sounds off with one tap (no padlock) saves snd=1 (and plays nothing)', /snd=1/.test((await snd()).entry) && (await snd()).tones === open.tones, JSON.stringify(await snd()));
  await page.click('label[for="soundsToggle"]');
  await page.$eval('#soundVol', el => { el.value = '5'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.click('#soundVolLock .r5-padlock'); await page.waitForTimeout(50);
  const back = await snd();
  ok('g11 padlock: locked again by its padlock; the entry is back as it was', back.locked === '1' && back.vol && !back.sw && back.entry === 'hand=0;cb=1;theme=1;font=2;size=0;wipe=0', JSON.stringify(back));
  // Settings retrofit (raven575 21:46:37 UTC 2026-12-10: settings changed by accident while scrolling; "Padlock per control"
  // 21:59:58 UTC; narrowed 17:54 UTC 2026-12-15 to sliders and dials): only the sliders keep a padlock. And a live preview pinned
  // at the top (21:47:20 UTC).
  const lockRows = () => page.evaluate(() => [...document.querySelectorAll('#settingsSheet .r5-lockable')].map(g => ({ id: g.id, locked: g.dataset.locked,
    off: [...g.querySelectorAll('input, select, button:not(.r5-padlock)')].every(c => c.disabled) })));
  await page.click('#settingsSheet [data-sheet-close]'); await page.waitForSelector('#settingsSheet', { state: 'hidden' });
  await page.click('#navSettings'); await page.waitForSelector('#settingsSheet', { state: 'visible' });
  const rows0 = await lockRows();
  ok('Settings padlocks: closing Settings locks every slider again; back in, the 2 slider rows (text size, volume) are locked and off', rows0.map(r => r.id).join() === 'sizeLock,soundVolLock' && rows0.every(r => r.locked === '1' && r.off), JSON.stringify(rows0.filter(r => r.locked !== '1' || !r.off)));
  const looks = () => page.evaluate(() => ({ entry: localStorage.getItem('vcge_settings'), size: document.documentElement.dataset.size, hand: document.documentElement.dataset.hand, style: document.documentElement.dataset.style }));
  const looks0 = await looks();
  const tapAt = async (sel) => { await page.$eval(sel, el => el.scrollIntoView({ block: 'center' }));
    const at = await page.$eval(sel, el => { const r = el.getBoundingClientRect(); return { x: r.right - 6, y: r.top + r.height / 2 }; });
    await page.mouse.click(at.x, at.y); await page.waitForTimeout(60); };
  await tapAt('#sizeRange');
  ok('Settings padlocks: a tap on the locked text size slider changes nothing', JSON.stringify(await looks()) === JSON.stringify(looks0), JSON.stringify([looks0, await looks()]));
  const free = await page.evaluate(() => ['handToggle', 'langSelect', 'fontSelect', 'easyModeToggle', 'dyslexiaToggle', 'cbToggle', 'texToggle', 'splashToggle', 'soundsToggle']
    .map(id => document.getElementById(id)).concat([...document.querySelectorAll('#styleChips .r5-chip, #appearanceChips .r5-chip')])
    .filter(c => c.disabled || c.closest('.r5-lockable')).map(c => c.id || c.textContent));
  await page.click('label[for="handToggle"]'); await page.waitForTimeout(60);
  const hand1 = (await looks()).hand;
  await page.click('#styleChips [data-style="kde"]'); await page.waitForTimeout(60);
  const style1 = (await looks()).style;
  ok('Settings (12-15): switches, drop-downs and chips have no padlock; one tap on Left-handed or a style chip changes it at once', free.length === 0 && hand1 !== looks0.hand && style1 === 'kde', JSON.stringify({ free, hand1, style1 }));
  await page.click('label[for="handToggle"]'); await page.click('#styleChips [data-style="herd"]'); await page.waitForTimeout(60);
  ok('Settings (12-15): tapped back, the entry is as it was', JSON.stringify(await looks()) === JSON.stringify(looks0), JSON.stringify([looks0, await looks()]));
  const preview = () => page.evaluate(() => {
    const p = document.getElementById('settingsPreview'), body = document.querySelector('#settingsSheet .r5-body'), r = p.getBoundingClientRect(), br = body.getBoundingClientRect();
    return { px: parseFloat(getComputedStyle(p.querySelector('.r5-pv-card b')).fontSize), bg: getComputedStyle(p).backgroundColor, btn: getComputedStyle(p.querySelector('.vcge-btn-primary')).backgroundColor,
      pinned: body.scrollTop > 200 && Math.abs(r.top - br.top) < 12, quiet: p.inert && p.getAttribute('aria-hidden') === 'true' && p === body.firstElementChild };
  });
  await page.click('#sizeLock .r5-padlock');
  const pv0 = await preview();
  await page.$eval('#sizeRange', el => { el.value = String(Number(el.value) + 3); el.dispatchEvent(new Event('input', { bubbles: true })); }); await page.waitForTimeout(100);
  const pv1 = await preview(), rows1 = await lockRows();
  ok('Settings padlocks: the text size padlock opens that slider only; the preview stays pinned at the top and shows the bigger text at once', pv1.pinned && pv1.quiet && pv1.px > pv0.px
    && rows1.filter(r => r.locked === '0').map(r => r.id).join() === 'sizeLock', JSON.stringify({ pv0, pv1 }));
  await page.$eval('#sizeRange', el => { el.value = String(Number(el.value) - 3); el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.click('#sizeLock .r5-padlock');
  await page.$eval('#themePicker', d => { d.open = true; });
  await page.click('#appThemes [data-family="signal"]'); await page.waitForTimeout(100);
  const pv2 = await preview();
  ok('live preview: another theme shows in the preview as it is picked (its page colour); with Colour help on, its main button keeps the colour-help blue', pv2.bg !== pv0.bg && pv2.btn === pv0.btn, JSON.stringify({ pv0, pv2 }));
  await page.click('#appThemes [data-family="herd"]');
  await page.$eval('#themePicker', d => { d.open = false; });
  ok('Settings padlocks: locked again; the entry is back as it was', JSON.stringify(await looks()) === JSON.stringify(looks0) && (await lockRows()).every(r => r.locked === '1'), JSON.stringify(await looks()));
  await page.click('#appearanceChips [data-v="system"]');
  const sys = await page.evaluate(() => ({ dark: document.documentElement.classList.contains('dark'), sysDark: matchMedia('(prefers-color-scheme: dark)').matches, entry: localStorage.getItem('vcge_settings'),
    pressed: document.querySelector('#appearanceChips [aria-pressed="true"]').dataset.v, herd: document.querySelector('#appThemes [data-family="herd"]').getAttribute('aria-pressed') }));
  ok('Appearance System: Herd follows the device (mode=1 saved, theme still a fixed Herd code) and the System chip is pressed', sys.dark === sys.sysDark && sys.pressed === 'system' && sys.herd === 'true'
    && sys.entry === `hand=0;cb=1;theme=${sys.sysDark ? 0 : 1};font=2;size=0;wipe=0;mode=1`, JSON.stringify(sys));
  await page.click('#appearanceChips [data-v="light"]');
  ok('Appearance Light: Herd light, mode leaves the entry', !(await htmlState()).dark && (await htmlState()).entry === 'hand=0;cb=1;theme=1;font=2;size=0;wipe=0');
  ok(EDITION_PLAIN ? 'Plain look: in the Plain download the switch is on and fixed (that build is plain by its html line)' : 'Plain look: in the Herd build the switch is live and off (it is tried on a page of its own, below)',
    await page.$eval('#plainToggle', c => c.checked === (document.documentElement.dataset.edition === 'plain') && c.hasAttribute('data-fixed') === (document.documentElement.dataset.edition === 'plain')));
  // Settings polish from raven575's iPad video: the cog by the title (#13) and a text size that leaves the header alone (#6)
  ok('Settings shows the cog left of its title', (await page.$eval('#settingsTitle use', u => u.getAttribute('href'))).endsWith('#settings')
    && await page.$eval('#settingsTitle', h => h.firstElementChild.tagName.toLowerCase() === 'svg'));
  ok('the text size slider walks nine sizes, Smallest to Largest, Normal chosen', await page.$eval('#sizeRange', r => r.min === '0' && r.max === '8' && r.step === '1' && r.value === '2' && r.getAttribute('aria-valuetext') === 'Normal'));
  const sizes = () => page.evaluate(() => { const r = e => e.getBoundingClientRect();
    return { root: parseFloat(getComputedStyle(document.documentElement).fontSize), note: parseFloat(getComputedStyle(document.getElementById('settingsNote')).fontSize),
      header: r(document.querySelector('.vcge-bar')).height, icon: r(document.querySelector('#navSettings .vcge-icon')).width }; });
  const sizeNormal = await sizes();
  await setSize(page, 'Larger'); await page.waitForTimeout(200);
  const sizeLarger = await sizes();
  ok('Larger: the text grows by a quarter, the header and its icons keep their size, and its code is saved', Math.abs(sizeLarger.root / sizeNormal.root - 1.25) < 0.01 && Math.abs(sizeLarger.note / sizeNormal.note - 1.25) < 0.03
    && Math.abs(sizeLarger.header - sizeNormal.header) < 0.6 && Math.abs(sizeLarger.icon - sizeNormal.icon) < 0.6 && (await htmlState()).entry === 'hand=0;cb=1;theme=1;font=2;size=2;wipe=0', JSON.stringify([sizeNormal, sizeLarger]));
  await setSize(page, 'Normal'); await page.waitForTimeout(200);
  ok('Normal puts the text back', (await sizes()).root === sizeNormal.root && (await htmlState()).entry === 'hand=0;cb=1;theme=1;font=2;size=0;wipe=0');
  // Wipe after the lock (raven575, 2026-10-18, #68): 7 (default), 10 or 15 minutes, on html for MOD02; the 2-minute lock stays
  // 0.8 redo R5: the wipe time moved to the Vault sheet's chips (the mock-up); the lock chips show 2 min only
  await page.click('#settingsSheet [data-sheet-close]'); await page.waitForSelector('#settingsSheet', { state: 'hidden' });
  // A tap on Vault right after closing a sheet lands (the closing sheet's fading scrim takes no taps; CI WebKit, 11-02):
  // a raw tap at the pill's centre, with no waiting for the scrim to go
  const pill = await page.evaluate(() => { const r = document.getElementById('navVault').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
  // The pill itself takes the tap, never its ring or time: a tap refills the timer and rewrites the time, and WebKit drops a
  // click whose pressed text was replaced (CI WebKit and iPhone, 11-02)
  ok('a tap on the Vault pill lands on the pill, not on its ring or time text', await page.evaluate(([x, y]) => { const h = document.elementFromPoint(x, y); return !!h && h.id === 'navVault'; }, pill)
    && await page.$eval('#navVault', b => b.classList.contains('has-time')));
  await page.mouse.click(pill[0], pill[1]);
  const tapOpened = await page.waitForSelector('#vaultPage', { state: 'visible', timeout: 2000 }).then(() => true, () => false);
  // (for a miss, what the tap met: CI WebKit saw the Vault stay shut even after a later normal click)
  const tapState = tapOpened ? '' : await page.evaluate(([x, y]) => { const h = document.elementFromPoint(x, y), a = document.activeElement;
    return JSON.stringify({ hit: h && (h.id || h.className || h.tagName), vault: document.getElementById('vaultPage').className, settings: document.getElementById('settingsSheet').className,
      modals: [...document.querySelectorAll('.vcge-modal:not(.hidden), [role="alertdialog"]:not(.hidden)')].map(m => m.id), focus: a && (a.id || a.tagName), card: document.documentElement.dataset.card }); }, pill);
  ok('a tap on the Vault pill while the Settings sheet is still sliding away opens the Vault (the fading scrim takes no taps)', tapOpened, tapState);
  await openVault(page);
  ok('the Vault\'s lock chips offer 2 min only (5 and 15 shown, not offered)', (await page.$$eval('#vaultPage [aria-labelledby="lockChipsLabel"] button', bs => bs.map(b => b.textContent + (b.disabled ? '-' : '+') + b.getAttribute('aria-pressed')).join())) === '2 min+true,5 min-false,15 min-false');
  ok('the wipe chips are 7, 10, 15 min, 7 chosen, and html says 7', (await page.$$eval('#wipeChips button', os => os.map(o => o.textContent).join('|'))) === '7 min|10 min|15 min'
    && (await page.$eval('#wipeChips [aria-pressed="true"]', b => b.textContent)) === '7 min' && (await page.evaluate(() => document.documentElement.dataset.wipe)) === '7');
  await page.click('#wipeChips [data-wipe="2"]');
  ok('15 minutes: html[data-wipe="15"] and its code 2 is saved', (await page.evaluate(() => document.documentElement.dataset.wipe)) === '15' && (await htmlState()).entry === 'hand=0;cb=1;theme=1;font=2;size=0;wipe=2');
  await page.click('#wipeChips [data-wipe="0"]');
  ok('back to 7 minutes', (await page.evaluate(() => document.documentElement.dataset.wipe)) === '7' && (await htmlState()).entry === 'hand=0;cb=1;theme=1;font=2;size=0;wipe=0');
  await closeVault(page);
  // A fresh start in the same browser (a second tab) comes back with the saved choices; the scan in this tab is untouched
  const pS = await context.newPage();
  await pS.goto(base); await pS.waitForTimeout(600);
  const after = await pS.evaluate(() => ({ hand: document.documentElement.dataset.hand, cb: document.documentElement.dataset.cb, dark: document.documentElement.classList.contains('dark'),
    body: getComputedStyle(document.body).fontFamily, entry: localStorage.getItem('vcge_settings'), keys: Object.keys(localStorage).join() }));
  ok('next start: light theme, colour-blind mode and Lexend come back from the one entry; still exactly one key', !after.dark && after.cb === '1' && /Lexend/.test(after.body) && after.hand === 'right' && after.keys === 'vcge_settings', JSON.stringify(after));
  ok('the entry holds six numbers and no text', /^hand=\d;cb=\d;theme=\d\d?;font=\d;size=\d;wipe=\d$/.test(after.entry), after.entry);
  await pS.click('#navSettings');
  ok('the sheet shows the saved choices', await pS.$eval('#cbToggle', c => c.checked) && (await pS.$eval('#fontSelect', s => s.selectedOptions[0].textContent)) === 'Lexend' && await pS.$eval('#appThemes [data-family="herd"]', b => b.getAttribute('aria-pressed') === 'true') && await pS.$eval('#appearanceChips [data-v="light"]', b => b.getAttribute('aria-pressed') === 'true'));
  await setTheme(pS, 0); await pS.uncheck('#cbToggle'); await pS.selectOption('#fontSelect', { label: 'Inter' });
  await pS.waitForTimeout(300);
  ok('back to dark, colour-blind off, Inter', await pS.evaluate(() => document.documentElement.classList.contains('dark') && !document.documentElement.dataset.cb && /Inter/.test(getComputedStyle(document.body).fontFamily) && localStorage.getItem('vcge_settings') === 'hand=0;cb=0;theme=0;font=0;size=0;wipe=0'));
  await pS.close();
  await page.bringToFront();
  await page.click('#navSettings'); await setTheme(page, 0); await page.uncheck('#cbToggle'); await page.selectOption('#fontSelect', { label: 'Inter' }); await page.click('#settingsSheet [data-sheet-close]');
  await page.waitForTimeout(300);
  ok('this tab follows too once its own controls are used: dark, Inter, scan still here', (await htmlState()).dark && /Inter/.test((await htmlState()).body) && await page.$eval('#reopenScanBtn', b => !b.classList.contains('hidden') && !b.closest('.hidden')));

  // Hold-to-wipe (MOD02): the wipe button with the trash (0.8 redo R5: moved from the cards into the Vault sheet) opens the question
  const nameBefore = await val('firstName');
  const openTrash = async () => { await openVault(page); await page.click('#wipeVaultBtn'); };
  await openTrash();
  ok('the Vault sheet\'s trash (wipe) button opens the wipe question, No focused, settings box unticked', await visible('wipeDialog') && (await text('wipeTitle')) === 'Are you sure you want to wipe everything and start over?'
    && (await page.evaluate(() => document.activeElement && document.activeElement.id)) === 'wipeNoBtn' && !(await page.isChecked('#wipeSettingsBox')) && !(await visible('wipeSettingsConfirm')));
  const yesBox = await page.locator('#wipeYesBtn').boundingBox();
  ok('Yes and No sit side by side, both at least 44 px tall, No is red and Yes is green', yesBox.height >= 44 && (await page.locator('#wipeNoBtn').boundingBox()).height >= 44
    && /rgb\(220, 38, 38\)/.test(await page.$eval('#wipeNoBtn', b => getComputedStyle(b).backgroundColor)) && /rgb\(187, 247, 208\)|rgb\(20, 83, 45\)/.test(await page.$eval('#wipeYesBtn', b => getComputedStyle(b).backgroundColor)));
  await holdYes(page, 500);
  await page.waitForTimeout(100);
  ok('letting go of Yes early cancels: still open, nothing wiped, fill back to 0', await visible('wipeDialog') && (await val('firstName')) === nameBefore && (await page.$eval('#wipeYesFill', f => f.style.width)) === '0%' && !(await page.evaluate(() => document.getElementById('wipeDialog').dataset.hold)));
  await page.check('#wipeSettingsBox');
  ok('ticking "Also delete my saved settings" asks "Are you sure?" first', await visible('wipeSettingsConfirm') && (await text('wipeSettingsConfirmText')).startsWith('Are you sure?'));
  await page.click('#wipeSettingsNoBtn');
  ok('"Keep them" unticks the box', !(await page.isChecked('#wipeSettingsBox')) && !(await visible('wipeSettingsConfirm')));
  await page.check('#wipeSettingsBox'); await page.click('#wipeSettingsYesBtn');
  ok('"Yes, delete them" keeps the box ticked and closes the question', await page.isChecked('#wipeSettingsBox') && !(await visible('wipeSettingsConfirm')));
  await page.click('#wipeNoBtn');
  ok('No closes the dialog and keeps everything', !(await visible('wipeDialog')) && (await val('firstName')) === nameBefore && await page.$eval('#reopenScanBtn', b => !b.classList.contains('hidden') && !b.closest('.hidden')));
  await closeVault(page);
  // "Also delete my saved settings" for real: Vault publishes the signal, Shell clears its one entry (MOD01 step 4)
  await page.click('#navSettings'); await setHand(page, true); await page.click('#settingsSheet [data-sheet-close]'); await page.waitForSelector('#settingsSheet', { state: 'hidden' });
  ok('a saved setting is in place before the wipe', (await page.evaluate(() => localStorage.getItem('vcge_settings'))) === 'hand=1;cb=0;theme=0;font=0;size=0;wipe=0');
  await openTrash();
  await page.check('#wipeSettingsBox'); await page.click('#wipeSettingsYesBtn');
  await holdYes(page, 1700); await page.waitForTimeout(700);
  ok('wiping with the settings box ticked deletes the settings entry too: storage empty, right hand again', (await page.evaluate(() => localStorage.length + sessionStorage.length)) === 0
    && (await page.evaluate(() => document.documentElement.dataset.hand)) === 'right' && (await val('firstName')) === '' && !(await visible('wipeDialog')));
  await page.fill('#firstName', nameBefore); await page.waitForTimeout(300);
  await openVault(page);
  await page.click('#wipeVaultBtn');
  ok('the Vault page wipe button opens the same question, above the page', await visible('wipeDialog') && (await page.evaluate(() => { const a = document.elementFromPoint(innerWidth / 2, innerHeight / 2); return !!a && !!a.closest('#wipeDialog'); })));
  await page.keyboard.press('Escape');
  ok('Esc is No', !(await visible('wipeDialog')) && await vaultOpen(page));
  await closeVault(page);
  // Colour-blind mode (Shell's settings set html[data-cb="1"]): words and a bar say what the colours say
  await page.evaluate(() => { document.documentElement.dataset.cb = '1'; });
  await openTrash();
  ok('colour-blind mode: Yes reads "Hold to wipe" and a fill bar shows', (await text('wipeYesText')) === 'Hold to wipe' && await visible('wipeHoldBar'));
  await page.click('#wipeNoBtn');
  await page.evaluate(() => { delete document.documentElement.dataset.cb; });
  await openTrash();
  const hist0 = await page.evaluate(() => ({ len: history.length, guard: !!(history.state && history.state.vcgeLeaveGuard) }));
  await holdYes(page, 1700); await page.waitForTimeout(600);
  // The fresh start replaces the history entry in place (location.replace, not reload: a second reload of the guard's
  // entry hangs WebKit). Firefox drops a replaced entry's state, so the app puts the guard back from the ?guard mark;
  // a tap afterwards then adds no Back step, and the mark is gone from the address.
  const hist1 = await page.evaluate(() => ({ len: history.length, guard: !!(history.state && history.state.vcgeLeaveGuard), url: location.href }));
  await page.click('#firstName');
  const hist2 = await page.evaluate(() => ({ len: history.length, guard: !!(history.state && history.state.vcgeLeaveGuard) }));
  ok('the wipe starts fresh in place: same history length, the Back guard entry kept, and a tap adds no Back step', hist0.guard && hist1.guard && hist1.len === hist0.len
    && hist2.guard && hist2.len === hist0.len && !hist1.url.includes('guard'), JSON.stringify([hist0, hist1, hist2]));
  ok('holding Yes 1.5 s wipes everything and the page starts fresh', (await val('firstName')) === '' && !(await visible('reopenScanBtn')) && !(await visible('wipeDialog')) && !(await visible('vaultModal')) && (await text('vaultBadge')) === 'Vault: UNLOCKED');
  ok('after the wipe: nothing in storage', !(await storage()).includes(nameBefore));

  // Reload: the card is gone (nothing was saved), and no unlock dialog
  await page.fill('#firstName', 'Before'); await page.fill('#lastName', 'Reload');
  await page.reload(); await page.waitForTimeout(500);
  ok('reload starts empty, with no unlock dialog', (await val('firstName')) === '' && !(await visible('vaultModal')));
  ok('reload: still nothing in storage', !(await storage()).includes('Before'));

  // Bundled card fonts load locally
  const fonts = await page.evaluate(async () => {
    await document.fonts.ready;
    const fams = ['Inter', 'Playfair Display', 'Fira Code'];
    for (const f of fams) await document.fonts.load(`700 16px "${f}"`);
    return fams.map(f => document.fonts.check(`700 16px "${f}"`));
  });
  ok('bundled fonts (Inter, Playfair Display, Fira Code) load', fonts.every(Boolean), JSON.stringify(fonts));

  ok('no external requests during whole session', external.length === 0, external.join(', '));
  ok('no page errors', errors.length === 0, errors.join(' | '));
  // Startup residue check + 120 s idle purge (fresh context with a controllable clock)
  {
    // No file is saved from this context: the one download in it (a share) only has to be dispatched. Edge keeps a
    // blank helper page open for every saved download, and the fake clock, which ticks every page, stalls on it.
    const ctx2 = await newContext({ acceptDownloads: false });
    await ctx2.addInitScript(() => {
      if (!sessionStorage.getItem('seeded')) {
        sessionStorage.setItem('seeded', '1');
        localStorage.setItem('vcge_contact_state', '{"name":"Old Plaintext"}');
        localStorage.setItem('vcge_state', '{"firstName":"Old"}');
        localStorage.setItem('vCGE_secure_vault.dat', '{"v":2,"kdf":"pbkdf2-sha256","ciphertext":[1,2,3]}');
      }
    });
    const p2 = await ctx2.newPage();
    p2.on('dialog', d => d.accept());
    await p2.clock.install();
    await p2.goto(ORIGIN); await p2.waitForTimeout(300);
    const st2 = await p2.evaluate(() => JSON.stringify(localStorage));
    ok('startup purges legacy plaintext keys', !st2.includes('Old Plaintext') && !st2.includes('vcge_state'), st2);
    ok('startup deletes a vault saved by an older build', !st2.includes('vCGE_secure_vault') && (await p2.textContent('#auditLog')).includes('Vault wiped (copy saved by an older build)'), st2);
    await p2.fill('#firstName', 'Idle'); await p2.fill('#lastName', 'Tester');
    await fastForward(p2, 5000);
    ok('countdown shows remaining time', /Auto-clear in 11\d s/.test(await p2.textContent('#purgeCountdown')), await p2.textContent('#purgeCountdown'));
    const pill2 = await p2.evaluate(() => ({ txt: document.getElementById('sessTxt').textContent, strip: document.getElementById('vaultTimerTime').textContent,
      off: Number(document.getElementById('sessArc').getAttribute('stroke-dashoffset')), label: document.getElementById('navVault').getAttribute('aria-label') }));
    ok('0.8 shell: while the timer runs, the session pill shows no number, only its ring starting to empty (the pill\'s label says the time)', pill2.txt === '' && /^1:5\d$/.test(pill2.strip) && pill2.off > 0 && pill2.off < 94.2 / 2
      && pill2.label.includes(`Clears in ${pill2.strip}`), JSON.stringify(pill2));
    ok('timer strip: without a PIN it reads "Clears in" with the time left', await p2.isVisible('#vaultTimerStrip') && (await p2.textContent('#vaultTimerLabel')) === 'Clears in' && /^1:5\d$/.test(await p2.textContent('#vaultTimerTime')), await p2.textContent('#vaultTimerTime'));
    await fastForward(p2, 60000);
    await p2.fill('#organization', 'Activity resets');
    await fastForward(p2, 100000);
    ok('activity restarts the TTL (not purged at 165 s)', (await p2.inputValue('#firstName')) === 'Idle');
    await fastForward(p2, 25000);
    ok('idle 120 s without a PIN wipes the card', (await p2.inputValue('#firstName')) === '' && (await p2.textContent('#previewFullName')).trim() === 'New Contact' && !(await p2.isVisible('#vaultModal')));
    ok('timer strip gone once the card is wiped', !(await p2.isVisible('#vaultTimerStrip')));
    ok('0.8 shell: once the card is wiped the session pill is the padlock alone, its ring full', await p2.evaluate(() => document.getElementById('sessTxt').textContent === '' && document.getElementById('sessArc').getAttribute('stroke-dashoffset') === '0.0'));
    ok('purge logged in audit log', (await p2.textContent('#auditLog')).includes('RAM purged (idle)'));

    // Out of view: 30 s wipes, a shorter absence keeps the card, and frozen background timers are caught on return
    await p2.fill('#firstName', 'Hidden'); await fastForward(p2, 1000);
    await setVisibility(p2, 'hidden'); await fastForward(p2, 20000); await setVisibility(p2, 'visible');
    ok('out of view for 20 s: card kept', (await p2.inputValue('#firstName')) === 'Hidden');
    await setVisibility(p2, 'hidden'); await fastForward(p2, 31000);
    ok('out of view for 30 s: card wiped', (await p2.inputValue('#firstName')) === '' && (await p2.textContent('#auditLog')).includes('Vault wiped (out of view for 30 s)'));
    await setVisibility(p2, 'visible');
    await p2.fill('#firstName', 'Frozen'); await fastForward(p2, 1000);
    await setVisibility(p2, 'hidden');
    await p2.clock.setSystemTime(await p2.evaluate(() => Date.now() + 60000));   // time passes, no timer runs
    ok('frozen timers: card still there while out of view', (await p2.inputValue('#firstName')) === 'Frozen');
    await setVisibility(p2, 'visible');
    ok('frozen timers: wiped as the page comes back', (await p2.inputValue('#firstName')) === '' && (await p2.textContent('#toastMessage')).includes('out of view'));
    // A share the app opened (here: download) may bring another app to the front: the 2-minute rule applies instead
    await p2.fill('#firstName', 'Shared'); await p2.click('#downloadVcfBtn');
    await setVisibility(p2, 'hidden'); await fastForward(p2, 60000); await setVisibility(p2, 'visible');
    ok('after a share, 60 s out of view keeps the card', (await p2.inputValue('#firstName')) === 'Shared');
    // Google Play memory rule (2027-02-15): out of view without a PIN, no drawn photo is kept. The photo is let go (no
    // picture on the page, empty capture canvas, reader stopped); back within 30 s it returns with its crop corners.
    await p2.evaluate(() => { const stop = Worker.prototype.terminate; window.__readersStopped = 0;
      Worker.prototype.terminate = function () { window.__readersStopped++; return stop.call(this); }; });
    await p2.setInputFiles('#imageUpload', await renderCardImage(p2)); await p2.waitForTimeout(300);
    await p2.click('#runOcrBtn'); await readEnds(p2);
    const photoState = () => p2.evaluate(() => ({ src: document.getElementById('reviewImage').getAttribute('src') || '', corners: document.getElementById('cropPolygon').getAttribute('points'),
      thumb: !document.getElementById('ocrThumb').classList.contains('hidden') && (document.getElementById('ocrThumb').getAttribute('src') || '').startsWith('data:image/'),
      canvas: document.getElementById('captureCanvas').width, stopped: window.__readersStopped }));
    const before = await photoState();
    await setVisibility(p2, 'hidden'); await p2.waitForTimeout(200);
    const away = await photoState();
    ok('out of view: the photo (an upload held as a blob: URL, HQ-0479 f1), its thumbnail and the capture canvas are let go, and the reader is stopped', before.src.startsWith('blob:') && before.thumb
      && away.src === '' && !away.thumb && away.canvas === 0 && away.stopped > before.stopped, JSON.stringify({ before: { ...before, src: before.src.length }, away }));
    await fastForward(p2, 10000); await setVisibility(p2, 'visible');
    await p2.waitForFunction(() => document.getElementById('reviewImage').complete && !!document.getElementById('reviewImage').naturalWidth, null, { timeout: 5000 }).catch(() => {});
    await p2.waitForTimeout(200);
    const back = await photoState();
    ok('back within 30 s: the photo, its thumbnail and the crop corners return, and the review is still open', back.src === before.src && back.thumb && back.corners === before.corners
      && await p2.isVisible('#ocrStepText'), JSON.stringify({ corners: [before.corners, back.corners], thumb: back.thumb, same: back.src === before.src }));
    await setVisibility(p2, 'hidden'); await fastForward(p2, 31000); await setVisibility(p2, 'visible'); await p2.waitForTimeout(200);
    ok('out of view for 30 s with a photo: wiped, and the photo does not come back', (await photoState()).src === '' && (await p2.textContent('#auditLog')).includes('Vault wiped (out of view for 30 s)'));
    // A share the app opened brings another app to the front: the photo stays
    await p2.fill('#firstName', 'Kept'); await p2.setInputFiles('#imageUpload', await renderCardImage(p2)); await p2.waitForTimeout(300);
    await p2.evaluate(() => document.getElementById('downloadVcfBtn').click());
    await setVisibility(p2, 'hidden'); await p2.waitForTimeout(200);
    ok('out of view for a share the app opened: the photo is kept', (await photoState()).src.startsWith('blob:'));
    await setVisibility(p2, 'visible');
    ok('storage stays empty throughout', !(await p2.evaluate(() => JSON.stringify(localStorage))).includes('vCGE_secure_vault'));
    await ctx2.close();
  }

  // The Android app (raven575's phone run, 2026-11-14: Save .vcf said "saved", but no contact was added): its WebView
  // cannot download, so MainActivity.kt gives the page "vcgeAndroid" and Save .vcf hands the card to Contacts. A stand-in
  // bridge here records what the page hands over.
  {
    const ctxA = await newContext();
    await ctxA.addInitScript(() => {
      window.__handed = []; window.__calls = []; window.__printed = 0;
      const took = (m, args) => { window.__calls.push({ m, args }); return window.__phoneApps !== false; };
      window.vcgeAndroid = {
        addContact: (vcard, name) => { window.__handed.push({ vcard, name }); return window.__contactsApp !== false; },
        shareContact: (...args) => took('share', args), email: (...args) => took('email', args), sms: (...args) => took('sms', args),
        savePng: (...args) => took('png', args), print: (...args) => took('print', args)
      };
      window.print = () => { window.__printed++; };
    });
    const pA = await ctxA.newPage();
    await pA.goto(ORIGIN); await pA.waitForTimeout(400);
    await pA.fill('#firstName', 'Lena'); await pA.fill('#lastName', 'Testcase'); await pA.waitForTimeout(400);
    let downloads = 0; pA.on('download', () => { downloads++; });
    await pA.$eval('#downloadVcfBtn', b => b.click()); await pA.waitForTimeout(300);
    const handed = await pA.evaluate(() => window.__handed);
    ok('Android app: Save .vcf hands the vCard to Contacts by name, with no download', handed.length === 1 && handed[0].name === 'Lena Testcase.vcf'
      && handed[0].vcard.includes('FN:Lena Testcase') && handed[0].vcard.endsWith('END:VCARD\r\n') && downloads === 0, JSON.stringify({ n: handed.length, name: handed[0] && handed[0].name, downloads }));
    ok('Android app: the message says Contacts is opening, not "Saved"', (await pA.textContent('#toastMessage')).includes('Opening Contacts'), await pA.textContent('#toastMessage'));
    await pA.evaluate(() => { window.__contactsApp = false; });
    await pA.$eval('#downloadVcfBtn', b => b.click()); await pA.waitForTimeout(300);
    ok('Android app: with no app for contact cards it says so, never "Saved"', (await pA.textContent('#toastMessage')).includes('No app on this phone opens a contact card'), await pA.textContent('#toastMessage'));
    // raven575's second phone run (22:2x UTC): Email and Text message replaced vCGE with "Webpage not available",
    // Share said "not available", Print did nothing. Each now goes through the bridge and vCGE stays on screen.
    const startUrl = pA.url();
    const callsOf = (m) => pA.evaluate((m) => window.__calls.filter(c => c.m === m).map(c => c.args), m);
    // Email and Text ask first (raven575 2026-11-16): Inline text here; the .vcf attachment is checked with the tester round
    await pA.$eval('#emailBtn', b => b.click()); await pA.$eval('#sendTextBtn', b => b.click()); await pA.waitForTimeout(300);
    await pA.$eval('#smsBtn', b => b.click()); await pA.$eval('#sendTextBtn', b => b.click()); await pA.waitForTimeout(300);
    await pA.$eval('#shareNativeBtn', b => b.click()); await pA.waitForTimeout(300);
    const [mail, text, sent] = [await callsOf('email'), await callsOf('sms'), await callsOf('share')];
    ok('Android app: Email, Text message and Share go to the phone\'s apps and vCGE stays on its page', mail.length === 1 && text.length === 1 && sent.length === 1
      && pA.url() === startUrl && await pA.evaluate(() => !!document.getElementById('downloadVcfBtn')), JSON.stringify({ url: pA.url(), n: [mail.length, text.length, sent.length] }));
    ok('Android app: the email holds the name in its subject and the vCard in its body; the text holds the readable summary',
      mail[0][0] === 'Contact: Lena Testcase' && mail[0][1].includes('BEGIN:VCARD') && text[0][0].startsWith('Lena Testcase') && !text[0][0].includes('BEGIN:VCARD')
      && sent[0][1] === 'Lena Testcase.vcf' && sent[0][0].includes('FN:Lena Testcase'), JSON.stringify({ subject: mail[0][0], text: text[0][0] }));
    await pA.$eval('#exportQrBtn', b => b.click()); await pA.waitForSelector('#exportQrSheet', { state: 'visible' }); await pA.waitForTimeout(400);
    let pngDownloads = 0; pA.on('download', () => { pngDownloads++; });
    await pA.click('#exportQrSaveBtn'); await pA.waitForTimeout(300);
    const png = await callsOf('png');
    ok('Android app: Save QR image hands the PNG to Downloads through the bridge (no browser download)', png.length === 1 && png[0][1] === 'Lena Testcase QR.png'
      && /^iVBOR/.test(png[0][0]) && pngDownloads === 0, JSON.stringify({ n: png.length, name: png[0] && png[0][1], pngDownloads }));
    await pA.$eval('#printCardBtn', b => b.click()); await pA.waitForSelector('#printChoiceSheet', { state: 'visible' });
    await pA.click('#printThemedBtn'); await pA.waitForTimeout(800);
    const prints = await callsOf('print');
    ok('Android app: Print opens Android\'s print screen through the bridge, with the card and QR on the print sheet', prints.length === 1 && prints[0][0] === 'vCGE card'
      && await pA.evaluate(() => window.__printed) === 0 && await pA.evaluate(() => !!document.querySelector('#printSheet .print-card') && !!document.querySelector('#printSheet .print-qr img')),
      JSON.stringify({ prints, printed: await pA.evaluate(() => window.__printed) }));
    await pA.evaluate(() => { window.__phoneApps = false; });
    await pA.$eval('#emailBtn', b => b.click()); await pA.$eval('#sendTextBtn', b => b.click()); await pA.waitForTimeout(300);
    ok('Android app: with no email app it says so', (await pA.textContent('#toastMessage')).includes('No email app on this phone'), await pA.textContent('#toastMessage'));
    await pA.$eval('#smsBtn', b => b.click()); await pA.$eval('#sendTextBtn', b => b.click()); await pA.waitForTimeout(300);
    ok('Android app: with no messaging app it says so', (await pA.textContent('#toastMessage')).includes('No messaging app on this phone'), await pA.textContent('#toastMessage'));
    await ctxA.close();
  }

  // Screen languages (translation wave 1, Spanish first, raven575 2026-11-20): Settings > Language swaps the words at once,
  // saves lang in vcge_settings, keeps the tagline and the pilots' English names, and English puts every line back.
  // A device set to Spanish opens in Spanish with nothing written; the pack is a same-origin file.
  {
    const ctxL = await newContext();
    const pL = await ctxL.newPage();
    pL.on('dialog', d => d.accept());
    const asked = [];
    pL.on('request', r => asked.push(r.url()));
    await pL.goto(ORIGIN); await pL.waitForTimeout(400);
    const tl = id => pL.$eval('#' + id, el => el.textContent.trim());
    ok('language: English by default (device in English), html lang en, the picker lists Device language, English, Español, Português (Brasil)',
      (await pL.evaluate(() => document.documentElement.lang)) === 'en' && (await tl('settingsTitle')) === 'Settings'
      && (await pL.$$eval('#langSelect option', os => os.map(o => o.textContent).join())) === 'Device language,English,Español,Português (Brasil)');
    await pL.click('#navSettings'); await pL.waitForTimeout(200);
    await pL.selectOption('#langSelect', '2');
    await pL.waitForFunction(() => document.documentElement.lang === 'es', null, { timeout: 5000 }).catch(() => {});
    const es = await pL.evaluate(() => ({ lang: document.documentElement.lang, title: document.getElementById('settingsTitle').textContent.trim(),
      welcome: document.getElementById('welcomeTitle').textContent.trim(), tagline: document.getElementById('welcomeTagline')?.textContent.trim() ?? null,
      close: document.querySelector('#settingsSheet [data-sheet-close]').getAttribute('aria-label'), onoff: document.querySelector('.r5-onoff')?.textContent,
      saved: localStorage.getItem('vcge_settings'), opt: document.querySelector('#langSelect option[value="0"]').textContent }));
    ok('language: Español swaps the words at once (Settings, Welcome, labels, On / Off), html lang es, saved as lang=2',
      es.lang === 'es' && es.title === 'Ajustes' && es.welcome === 'Escanea una tarjeta. Guarda el contacto.' && es.close === 'Cerrar' && /^(Sí|No)$/.test(es.onoff || '')
      && /(^|;)lang=2(;|$)/.test(es.saved || '') && es.opt === 'Del dispositivo', JSON.stringify(es));
    // Card reading (raven575 2026-12-01): Same as screens reads Spanish with Spanish screens; an explicit English pick wins
    const rd = await pL.evaluate(() => ({ read: document.documentElement.dataset.read, opts: [...document.querySelectorAll('#readSelect option')].map(o => o.value).join() }));
    await pL.selectOption('#readSelect', '1');
    const rdEn = await pL.evaluate(() => ({ read: document.documentElement.dataset.read, saved: localStorage.getItem('vcge_settings') }));
    await pL.selectOption('#readSelect', '0');
    ok('reading: Spanish screens read English + Español; picking English reads English only and is saved as read=1',
      rd.read === 'eng+spa' && rd.opts === '0,1,2,3' && rdEn.read === 'eng' && /(^|;)read=1(;|$)/.test(rdEn.saved || '')
      && (await pL.evaluate(() => document.documentElement.dataset.read)) === 'eng+spa', JSON.stringify({ rd, rdEn }));
    ok('language: the tagline stays "Scan a card once. Keep the person for good." in Spanish (Locked; plain has no tagline)', EDITION_PLAIN ? es.tagline === null || es.tagline === 'Scan a card once. Keep the person for good.' : es.tagline === 'Scan a card once. Keep the person for good.', es.tagline);
    await pL.click('#texToggle'); await pL.waitForTimeout(100);
    ok('language: a word a module changes later is translated too (the switch reads No once turned off)', (await pL.$eval('#texToggle', sw => sw.previousElementSibling.textContent)) === 'No');
    await pL.click('#texToggle');
    const sample = await pL.$$eval('#fakeContactSelect option', os => os.map(o => o.textContent));
    ok('language: the pilots keep their English names with the animal in Spanish beside them', EDITION_PLAIN || sample.includes('🐢 Shutout (la Tortuga de caja)'), JSON.stringify(sample));
    await pL.reload(); await pL.waitForTimeout(500);
    await pL.waitForFunction(() => document.documentElement.lang === 'es', null, { timeout: 5000 }).catch(() => {});
    // A contact whose words happen to be words the pack knows (a theme name, a phone type) keeps them as typed
    await pL.evaluate(() => { document.querySelector('#settingsSheet [data-sheet-close]')?.click(); document.getElementById('navFields').click(); });
    await pL.waitForTimeout(700);
    await pL.fill('#firstName', 'Holly'); await pL.fill('#lastName', 'Spring'); await pL.fill('#organization', 'Sage'); await pL.fill('#jobTitle', 'Main');
    await pL.waitForTimeout(300);
    const own = await pL.evaluate(() => ['previewFullName', 'previewOrg', 'previewTitle', 'backCardName'].map(id => document.getElementById(id).textContent.trim()).join('|'));
    ok('language: the contact\'s own words are never translated on the card (Holly Spring of Sage stays as typed)', own === 'Holly Spring|Sage|Main|Holly Spring', own);
    await pL.fill('#firstName', ''); await pL.fill('#lastName', ''); await pL.fill('#organization', ''); await pL.fill('#jobTitle', '');
    await pL.waitForTimeout(300);
    ok('language: the card\'s empty-field words are in Spanish', (await pL.$eval('#previewFullName', el => el.textContent.trim())) === 'Nuevo contacto' && (await pL.$eval('#previewOrg', el => el.textContent.trim())) === 'Nombre de la empresa');
    ok('language: Español is still on after a restart', (await pL.evaluate(() => document.documentElement.lang)) === 'es' && (await tl('settingsTitle')) === 'Ajustes');
    await pL.click('#navSettings'); await pL.waitForTimeout(200);
    await pL.selectOption('#langSelect', '1');
    await pL.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 5000 }).catch(() => {});
    ok('reading: back on English screens, Same as screens reads English only', (await pL.evaluate(() => document.documentElement.dataset.read)) === 'eng');
    ok('language: English puts every line back as it was', (await tl('settingsTitle')) === 'Settings' && (await tl('welcomeTitle')) === 'Scan a card. Keep the contact.'
      && (await pL.$eval('#settingsSheet [data-sheet-close]', b => b.getAttribute('aria-label'))) === 'Close' && /(^|;)lang=1(;|$)/.test(await pL.evaluate(() => localStorage.getItem('vcge_settings'))));
    ok('language: the Spanish pack and everything else came from vCGE itself (same origin)', asked.length > 0 && asked.every(u => u.startsWith(ORIGIN) || u.startsWith('data:') || u.startsWith('blob:')), JSON.stringify(asked.filter(u => !u.startsWith(ORIGIN))));
    await ctxL.close();
    const ctxD = await newContext({ locale: 'es-ES' });
    const pD = await ctxD.newPage();
    await pD.goto(ORIGIN); await pD.waitForTimeout(400);
    await pD.waitForFunction(() => document.documentElement.lang === 'es', null, { timeout: 5000 }).catch(() => {});
    ok('language: a device set to Spanish opens in Spanish by itself, and nothing is written for it', (await pD.evaluate(() => document.documentElement.lang)) === 'es'
      && (await pD.$eval('#settingsTitle', el => el.textContent.trim())) === 'Ajustes' && !/lang=/.test((await pD.evaluate(() => localStorage.getItem('vcge_settings'))) || ''));
    await ctxD.close();
    // Português (Brasil), wave 1's second pack (raven575 2026-12-01): a Brazilian device opens in it; the country list
    // shows Portuguese names while each option's value (what goes into the contact) stays English
    const ctxP = await newContext({ locale: 'pt-BR' });
    const pP = await ctxP.newPage();
    await pP.goto(ORIGIN); await pP.waitForTimeout(400);
    await pP.waitForFunction(() => document.documentElement.lang === 'pt-BR', null, { timeout: 5000 }).catch(() => {});
    const ptv = await pP.evaluate(() => ({ lang: document.documentElement.lang, title: document.getElementById('settingsTitle').textContent.trim(),
      welcome: document.getElementById('welcomeTitle').textContent.trim(), tagline: document.getElementById('welcomeTagline')?.textContent.trim() ?? null,
      country: document.querySelector('#country option:checked')?.textContent, cval: document.getElementById('country').value, saved: localStorage.getItem('vcge_settings'), read: document.documentElement.dataset.read }));
    ok('language: a device set to Brazilian Portuguese opens in Português by itself (html lang pt-BR, reading English + Portuguese), nothing written for it',
      ptv.lang === 'pt-BR' && ptv.read === 'eng+por' && ptv.title === 'Configurações' && ptv.welcome === 'Escaneie um cartão. Guarde o contato.' && !/lang=/.test(ptv.saved || ''), JSON.stringify(ptv));
    ok('language: Português keeps the tagline (Locked) and the country value in English', (EDITION_PLAIN ? ptv.tagline === null || ptv.tagline === 'Scan a card once. Keep the person for good.' : ptv.tagline === 'Scan a card once. Keep the person for good.')
      && ptv.country === 'Estados Unidos' && ptv.cval === 'United States', JSON.stringify(ptv));
    await ctxP.close();
  }

  // Quick unlock: 4-digit session PIN after a lock (idle, screen off, Lock button); the card is held in memory only,
  // and 7 minutes without activity wipe it
  {
    const ctx8 = await newContext();
    const p8 = await ctx8.newPage();
    const errors8 = [];
    p8.on('pageerror', e => errors8.push(e.message));
    p8.on('console', m => { if (m.type() === 'error') errors8.push('console: ' + m.text()); });
    p8.on('dialog', d => d.accept());
    await p8.clock.install();
    const t8 = id => p8.textContent('#' + id).then(t => t.trim());
    const IDLE_MS = 125000;
    const idle = async () => { await fastForward(p8, 1000); await fastForward(p8, IDLE_MS); };
    await p8.goto(ORIGIN); await p8.waitForTimeout(300);

    ok('no session PIN offer on its own', !(await p8.isVisible('#quickSetupModal')) && (await t8('sessionPinStatus')) === 'Session PIN: not set');
    await openVault(p8);
    // (the fingerprint row is hidden where the device has none: it is shown for a moment to measure its switch)
    const sw8 = (id) => p8.evaluate((id) => { const b = document.getElementById(id), row = b.closest('.vault-row.hidden'); if (row) row.classList.remove('hidden');
      b.getAnimations({ subtree: true }).forEach(a => a.finish());   // (read the switch where its 220 ms slide ends)
      const tr = b.querySelector('.r5-track'), r = tr.getBoundingClientRect(), k = b.querySelector('.vault-switch-knob').getBoundingClientRect(); if (row) row.classList.add('hidden');
      return { on: b.getAttribute('aria-checked'), word: b.textContent.trim(), bg: getComputedStyle(tr).backgroundColor, wordColor: getComputedStyle(b.querySelector('.vault-switch-word')).color, wordLeft: b.querySelector('.vault-switch-word').getBoundingClientRect().right <= r.left, knob: r.width ? (k.left + k.width / 2 < r.left + r.width / 2 ? 'left' : 'right') : 'unseen' }; }, id);
    // raven575 2026-10-22: Off = knob on the left (red), On = knob on the right (green), and the left-hand setting never mirrors it
    const handSwap8 = async (id) => { const hand = await p8.evaluate(() => document.documentElement.dataset.hand || '');
      await p8.evaluate(() => { document.documentElement.dataset.hand = 'left'; }); const left = (await sw8(id)).knob;
      await p8.evaluate((h) => { if (h) document.documentElement.dataset.hand = h; else delete document.documentElement.dataset.hand; }, hand); return left; };
    const pinOff8 = await sw8('pinSwitch');
    // 0.8 redo R5 (the mock-up): the word sits left of a grey track when off ("Off" in red), a green track when on ("On" in green)
    ok('Vault page: the PIN is a switch, "Off" in red beside a grey track and a note to turn it on, no green while it is off', pinOff8.on === 'false' && pinOff8.word === 'Off' && pinOff8.wordLeft
      && ['rgb(220, 213, 234)', 'rgb(58, 52, 73)'].includes(pinOff8.bg) && ['rgb(179, 38, 30)', 'rgb(255, 138, 128)'].includes(pinOff8.wordColor)
      && await p8.isVisible('#pinOffNote') && !(await p8.isVisible('#setSessionPinBtn')) && !(await p8.isVisible('#vaultLockNowBtn')), JSON.stringify(pinOff8));
    const bioOff8 = await sw8('biometricSwitch');
    ok('Vault page: Off switches have the knob on the left (PIN and fingerprint), with the right or the left hand set', pinOff8.knob === 'left' && bioOff8.knob === 'left' && (await handSwap8('pinSwitch')) === 'left' && (await handSwap8('biometricSwitch')) === 'left', JSON.stringify([pinOff8, bioOff8]));
    ok('Vault page: the title has its lock icon on the left', await p8.$eval('#vaultPageTitle', h => h.firstElementChild && h.firstElementChild.tagName === 'svg' && h.textContent.trim() === 'Vault'));
    await p8.click('#pinSwitch');
    // The PIN setup pop-up has Ghost's look (raven575 2026-11-13): the Vault page's colours, Ghost and four paw prints
    const setup8 = () => p8.evaluate(() => {
      const shown = (id) => { const el = document.getElementById(id); return !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0; };
      const form = document.getElementById('quickSetupForm'), page = document.querySelector('#vaultPage .vcge-sheet-panel');
      return { face: document.getElementById('quickSetupModal').dataset.face, filled: document.getElementById('quickSetupPaws').dataset.filled,
        ghost: shown('quickSetupGhost'), paws: shown('quickSetupPaws'), title: document.getElementById('quickSetupTitle').textContent.trim(),
        bg: getComputedStyle(form).backgroundColor, pageBg: getComputedStyle(page).backgroundColor,
        save: document.getElementById('quickSetupSaveBtn').className, skip: document.getElementById('quickSetupSkipBtn').className,
        pinColor: getComputedStyle(document.getElementById('sessionPinInput')).color };
    });
    const s0 = await setup8();
    ok('PIN setup pop-up: the Vault page\'s colours and buttons, titled "Session PIN"', s0.title === 'Session PIN' && s0.bg === s0.pageBg && s0.save === 'vault-btn' && s0.skip === 'vault-btn-quiet', JSON.stringify(s0));
    if (EDITION_PLAIN) ok('plain edition: no Ghost and no paw prints on the PIN setup pop-up; the PIN box shows its own dots', !s0.ghost && !s0.paws && s0.pinColor !== 'rgba(0, 0, 0, 0)', JSON.stringify(s0));
    else ok('PIN setup pop-up: Ghost looks away over four empty paw prints', s0.ghost && s0.paws && s0.face === 'away' && s0.filled === '0', JSON.stringify(s0));
    if (!EDITION_PLAIN) ok('PIN setup pop-up: raven575\'s hand-drawn Ghost shows, arms down', await p8.$eval('#quickSetupGhost', g => g.dataset.drawn === 'on'
      && [...g.querySelectorAll('.ghost-pose')].filter(i => getComputedStyle(i).opacity === '1').map(i => i.getAttribute('class')).join() === 'ghost-pose ghost-pose-down'));
    await p8.fill('#sessionPinInput', '12');
    const s2 = await setup8();
    ok('PIN setup pop-up: two digits typed, both paws over the eyes and two paw prints fill', s2.face === 'both' && s2.filled === '2', JSON.stringify(s2));
    await p8.click('#quickSetupSaveBtn');
    ok('session PIN: too-short PIN refused', (await t8('quickSetupError')) === 'Use exactly 4 digits.', await t8('quickSetupError'));
    await p8.fill('#sessionPinInput', '2468'); await p8.click('#quickSetupSaveBtn');
    await p8.waitForSelector('#quickSetupModal', { state: 'hidden' });
    ok('PIN setup pop-up: once the PIN is set, Ghost and the paw prints are back to the start for next time', (await setup8()).filled === '0' && (await setup8()).face === 'away');
    ok('session PIN set: Security panel shows it and Lock appears', (await t8('sessionPinStatus')) === 'Session PIN: set' && await lockOffered(p8));
    const pinOn8 = await sw8('pinSwitch');
    ok('Vault page: the PIN switch turns green with "On" in green (the theme\'s good colour), Change and Lock now appear, the note goes', pinOn8.on === 'true' && pinOn8.word === 'On' && ['rgb(46, 125, 79)', 'rgb(127, 211, 158)'].includes(pinOn8.bg) && pinOn8.wordColor === pinOn8.bg
      && (await t8('setSessionPinBtn')) === 'Change' && await p8.isVisible('#vaultLockNowBtn') && !(await p8.isVisible('#pinOffNote')), JSON.stringify(pinOn8));
    ok('Vault page: the On switch has its knob on the right, with the right or the left hand set', pinOn8.knob === 'right' && (await handSwap8('pinSwitch')) === 'right', JSON.stringify(pinOn8));
    ok('Vault page: with a PIN the countdown reads "Auto-lock" (it locks before it clears)', /^Auto-lock (idle|in \d+ s)$/.test(await t8('purgeCountdown')), await t8('purgeCountdown'));
    await closeVault(p8);
    await p8.fill('#firstName', 'Quick'); await p8.fill('#lastName', 'Unlock');
    await fastForward(p8, 3000);   // the strip rounds up (2:00 for the whole first second), so step well past that edge
    ok('timer strip: with a PIN it reads "Locks in", calm, no note', await p8.isVisible('#vaultTimerStrip') && (await t8('vaultTimerLabel')) === 'Locks in' && /^1:5\d$/.test(await t8('vaultTimerTime')) && !(await p8.isVisible('#vaultTimerNote')), await t8('vaultTimerTime'));
    await fastForward(p8, 102000);
    const warn8 = await p8.evaluate(() => document.getElementById('vaultTimerBand').className + ' ' + document.getElementById('vaultTimerBar').className);
    ok('timer strip: last 20 s turn it amber (never red) with one quiet note', await p8.isVisible('#vaultTimerNote') && /^0:1\d$/.test(await t8('vaultTimerTime')) && warn8.includes('bg-amber-50/95') && warn8.includes('bg-amber-500') && !/red|rose/.test(warn8), warn8);
    await p8.click('#vaultTimerKeepBtn');
    ok('timer strip: Keep open refills it and the note goes away', /^(2:00|1:59)$/.test(await t8('vaultTimerTime')) && !(await p8.isVisible('#vaultTimerNote')) && (await p8.evaluate(() => document.getElementById('vaultTimerBar').className)).includes('bg-brand-500'), await t8('vaultTimerTime'));
    await idle();
    ok('idle with a session PIN: card hidden, PIN prompt', await p8.isVisible('#vaultModal') && (await t8('vaultModalTitle')) === 'Locked' && await p8.isVisible('#vaultPin') && (await p8.inputValue('#firstName')) === '');
    ok('lock screen: the title has its lock icon on the left', await p8.$eval('#vaultModalTitle', h => h.firstElementChild && h.firstElementChild.tagName === 'svg'));
    ok('quick lock: badge, indicator and countdown show the 7 minutes that run from the lock', (await t8('vaultBadge')) === 'Vault: LOCKED' && /^LOCKED \(resets in (7:00|6:5\d)\)$/.test(await t8('vaultStateIndicator')) && /everything resets in (7:00|6:5\d)/.test(await t8('quickUnlockCountdown')), await t8('vaultStateIndicator'));
    const ring8 = await p8.evaluate(() => Number(document.getElementById('vaultLockRing').getAttribute('stroke-dashoffset')));
    ok('lock screen: calm green ring shows the time left until it is cleared', /^(7:00|6:5\d)$/.test(await t8('vaultLockRingTime')) && ring8 >= 0 && ring8 < 10 && !(await p8.isVisible('#vaultTimerStrip')), `${await t8('vaultLockRingTime')} ${ring8}`);
    ok('lock screen: no Unlock button (the 4th digit unlocks), PIN box focused when no fingerprint is set', !(await p8.$('#vaultUnlockBtn')) && !(await p8.isVisible('#vaultBiometricBtn')) && (await p8.evaluate(() => document.activeElement && document.activeElement.id)) === 'vaultPin');
    ok('idle lock explains why it locked', (await t8('vaultModalHint')).startsWith('Locked after 2 minutes without activity. Enter your 4-digit PIN'));
    ok('quick lock: the held card is not in storage or the page', !(await p8.evaluate(() => JSON.stringify(localStorage) + document.body.innerText)).includes('Quick'));
    // Ghost on the lock screen (cute round V1-V3, raven575 2026-10-21; five faces 2026-10-22): drawing only, branded only
    // Ghost's paws and eyes fade over 0.3 to 0.4 s: read them once those fades have come to rest (a slow CI runner read a paw at 0.988)
    const face8 = async () => { await p8.waitForFunction(() => { const g = document.getElementById('vaultGhost'); return !g || g.getAnimations({ subtree: true }).length === 0; }, null, { timeout: 3000 }).catch(() => {});
      return face8Now(); };
    const face8Now = () => p8.evaluate(() => {
      const shown = (id) => { const el = document.getElementById(id); return !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0; };
      // Creative's movable Ghost (movable-v1, raven575 2026-11-11): .ghost-paw-right is on the viewer's left
      const op = (sel) => { const el = document.querySelector('#vaultGhost ' + sel); return el ? getComputedStyle(el).opacity : null; };
      const vis = (sel) => { const el = document.querySelector('#vaultGhost ' + sel); return el ? getComputedStyle(el).visibility : null; };
      const tf = (sel) => { const el = document.querySelector('#vaultGhost ' + sel); return el ? getComputedStyle(el).transform : null; };
      return { face: document.getElementById('vaultModal').dataset.face, filled: document.getElementById('vaultPinPaws').dataset.filled,
        ghost: shown('vaultGhost'), paws: shown('vaultPinPaws'), bands: shown('vaultTailBands'),
        oldParts: !!document.querySelector('#vaultGhost [class^="vg-"]'), look: tf('.ghost-eyes'), browsUp: tf('.ghost-brows'),
        pawV: op('.ghost-paw-right'), pawW: op('.ghost-paw-left'), wink: op('.ghost-wink'), winkVis: vis('.ghost-wink'), eyes: op('.ghost-eyes'), shades: op('.ghost-shades'), shadesVis: vis('.ghost-shades'),
        filledPaws: [...document.querySelectorAll('#vaultPinPaws .vault-paw')].filter(s => getComputedStyle(s).fill !== 'none').length,
        pinColor: getComputedStyle(document.getElementById('vaultPin')).color,
        ring: document.getElementById('vaultLockRing').getAttribute('stroke-dashoffset'), tail: document.getElementById('vaultTailMaskRing').getAttribute('stroke-dashoffset'),
        // raven575's hand-drawn Ghost (CRTV-0149): which pose shows, and whether the vector Ghost is hidden under it
        drawn: (document.getElementById('vaultGhost') || { dataset: {} }).dataset.drawn || '',
        pose: [...document.querySelectorAll('#vaultGhost .ghost-pose')].filter(i => getComputedStyle(i).opacity === '1').map(i => i.getAttribute('class').replace('ghost-pose ghost-pose-', '')).join(),
        poseBox: (() => { const i = document.querySelector('#vaultGhost .ghost-pose-down'); return i ? Math.round(i.getBoundingClientRect().width) : 0; })(),
        vectorHidden: [...document.querySelectorAll('#vaultGhost > g:not(.ghost-drawn)')].every(g => getComputedStyle(g).display === 'none') };
    });
    const f0 = await face8();
    if (!EDITION_PLAIN) ok('lock screen: raven575\'s hand-drawn Ghost shows, arms down, in place of the vector one', f0.drawn === 'on' && f0.pose === 'down' && f0.vectorHidden && f0.poseBox >= 80, JSON.stringify(f0));
    if (EDITION_PLAIN) ok('plain edition: no Ghost, no paw prints and no tail bands on the lock screen; the PIN box shows its own dots', !f0.ghost && !f0.paws && !f0.bands && f0.pinColor !== 'rgba(0, 0, 0, 0)', JSON.stringify(f0));
    else ok('lock screen: Creative\'s Ghost has his eyes open but looks away, paws down, over four empty paw prints in the PIN box', f0.ghost && !f0.oldParts && f0.paws && f0.face === 'away' && f0.look !== 'none' && f0.filled === '0' && f0.filledPaws === 0 && f0.pawV === '0' && f0.pawW === '0' && f0.winkVis === 'hidden' && f0.shadesVis === 'hidden', JSON.stringify(f0));
    ok('lock screen: the tail\'s bands follow the ring\'s countdown', f0.tail === f0.ring, JSON.stringify(f0));
    await p8.type('#vaultPin', '1'); await p8.waitForTimeout(500);
    const f1 = await face8();
    if (!EDITION_PLAIN) ok('1st digit: the hand-drawn Ghost puts one paw over an eye', f1.pose === 'left', JSON.stringify(f1));
    ok('1st digit: one paw covers one eye and one paw print fills', f1.face === 'one' && f1.filled === '1' && (EDITION_PLAIN || (f1.filledPaws === 1 && f1.pawV === '1' && f1.pawW === '0')), JSON.stringify(f1));
    await p8.type('#vaultPin', '3'); await p8.waitForTimeout(500);
    const f2 = await face8();
    if (!EDITION_PLAIN) ok('2nd digit: the hand-drawn Ghost covers both eyes', f2.pose === 'up', JSON.stringify(f2));
    ok('2nd digit: both paws cover the eyes and two paw prints fill', f2.face === 'both' && f2.filled === '2' && (EDITION_PLAIN || (f2.filledPaws === 2 && f2.pawV === '1' && f2.pawW === '1')), JSON.stringify(f2));
    await p8.type('#vaultPin', '5'); await p8.waitForTimeout(500);
    const f3 = await face8();
    if (!EDITION_PLAIN) ok('3rd digit: the hand-drawn Ghost peeks with the other paw up', f3.pose === 'right', JSON.stringify(f3));
    ok('3rd digit: paws down, a wink and raised brows; the open eye glances down', f3.face === 'wink' && f3.filled === '3' && (EDITION_PLAIN || (f3.filledPaws === 3 && f3.pawV === '0' && f3.pawW === '0' && f3.wink === '1' && f3.winkVis === 'visible' && /, -3\)$/.test(f3.browsUp) && /, 2\.4\)$/.test(f3.look))), JSON.stringify(f3));
    const box8 = await p8.evaluate(() => { const i = document.getElementById('vaultPin'); return { type: i.type, mask: i.style.webkitTextSecurity, max: i.maxLength, labels: i.labels.length, pawsHidden: document.getElementById('vaultPinPaws').getAttribute('aria-hidden'), ghostHidden: document.getElementById('vaultGhost').getAttribute('aria-hidden') }; });
    ok('the paw prints are drawing only: the PIN box is still a masked 4-digit field', (box8.type === 'password' || (box8.type === 'text' && box8.mask === 'disc')) && box8.max === 4 && box8.labels > 0 && box8.pawsHidden === 'true' && box8.ghostHidden === 'true', JSON.stringify(box8));
    await p8.fill('#vaultPin', ''); await p8.waitForTimeout(100);
    const fx = await face8();
    ok('PIN box emptied: Ghost looks away again and the prints empty', fx.face === 'away' && fx.filled === '0', JSON.stringify(fx));
    await p8.fill('#vaultPin', '1111'); await p8.waitForTimeout(300);
    ok('wrong session PIN (checked on the 4th digit) rejected with tries left', (await t8('vaultError')) === 'Wrong PIN. 4 tries left.' && (await p8.inputValue('#vaultPin')) === '', await t8('vaultError'));
    const fw = await face8();
    ok('wrong PIN: the sunglasses come off, Ghost looks away again and the paw prints empty', fw.face === 'away' && fw.filled === '0' && (EDITION_PLAIN || (fw.shades === '0' && fw.shadesVis === 'hidden' && fw.eyes === '1')), JSON.stringify(fw));
    await p8.fill('#vaultPin', '2468'); await p8.waitForTimeout(600);   // the sunglasses are on (0.4 s); the dissolve ends at 1 s
    const f4 = await p8.evaluate(() => { const m = document.getElementById('vaultModal'); const sh = document.querySelector('#vaultGhost .ghost-shades');
      return { face: m.dataset.face, hidden: m.classList.contains('hidden'), dissolving: m.classList.contains('vault-dissolve'),
        shades: sh ? getComputedStyle(sh).opacity : null, card: document.getElementById('firstName').value }; });
    if (EDITION_PLAIN || SHELVED) ok(EDITION_PLAIN ? 'plain edition: the right PIN unlocks at once, no dissolve' : '0.8 shelf: the right PIN unlocks at once, no dissolve', f4.hidden && !f4.dissolving, JSON.stringify(f4));
    else ok('4th digit, right PIN: sunglasses on, then the lock screen dissolves before the card comes back', f4.face === 'shades' && f4.shades === '1' && f4.dissolving && !f4.hidden && f4.card === '', JSON.stringify(f4));
    await p8.waitForSelector('#vaultModal', { state: 'hidden' });
    ok('after the dissolve the lock screen is reset for the next lock', await p8.evaluate(() => !document.getElementById('vaultModal').classList.contains('vault-dissolve')));
    ok('right session PIN unlocks on the 4th digit, no extra tap', (await p8.inputValue('#firstName')) === 'Quick' && (await t8('auditLog')).includes('Vault unlocked (session PIN)') && (await t8('vaultBadge')) === 'Vault: UNLOCKED');

    // Screen timeout with a PIN: locks at once, the card survives, and the PIN brings it straight back
    await fastForward(p8, 1000);
    await setVisibility(p8, 'hidden');
    ok('screen off with a PIN: locked at once, card off the page', await p8.isVisible('#vaultModal') && (await p8.inputValue('#firstName')) === '' && (await t8('auditLog')).includes('hidden behind the PIN (out of view)'));
    await p8.clock.setSystemTime(await p8.evaluate(() => Date.now() + 200000));   // 3+ minutes asleep, timers frozen
    await setVisibility(p8, 'visible');
    ok('screen back on after 3+ minutes: still locked, not wiped', await p8.isVisible('#vaultModal') && (await t8('vaultModalHint')).startsWith('Locked while the screen was off'));
    await p8.fill('#vaultPin', '2468');
    await p8.waitForSelector('#vaultModal', { state: 'hidden' });
    ok('PIN after a screen timeout restores the card', (await p8.inputValue('#firstName')) === 'Quick');
    await fastForward(p8, 1000);
    await setVisibility(p8, 'hidden');
    await p8.clock.setSystemTime(await p8.evaluate(() => Date.now() + 425000));   // 7+ minutes asleep
    await setVisibility(p8, 'visible');
    ok('7 minutes without activity: wiped as the screen comes back on', !(await p8.isVisible('#vaultModal')) && (await p8.inputValue('#firstName')) === '' && (await t8('auditLog')).includes('7 minutes without activity') && (await t8('sessionPinStatus')) === 'Session PIN: not set');

    await setPin(p8, '2468');
    await p8.fill('#firstName', 'Seven');
    await idle();
    // The lock finishes its (real-time) async work before the clock moves on, and the wipe gets a moment to land.
    await p8.waitForSelector('#vaultModal', { state: 'visible' });
    await p8.waitForFunction(() => document.getElementById('toastMessage').textContent.startsWith('Hidden after'), null, { timeout: 5000 }).catch(() => {});
    await fastForward(p8, 301000);
    ok('idle lock: 5 minutes after it the card is still held (the 7 minutes run from the lock)', await p8.isVisible('#vaultModal') && /^(2:0\d|1:5\d)$/.test(await t8('vaultLockRingTime')), await t8('vaultLockRingTime'));
    const f5 = await face8();
    ok('ringed tail: 5 minutes in, the tail has lost most of its bands with the ring', f5.tail === f5.ring && Number(f5.ring) > 200, JSON.stringify(f5));
    await fastForward(p8, 120000);   // 7 min 7 s after the lock was due
    await p8.waitForFunction(() => document.getElementById('toastMessage').textContent.startsWith('Reset: 7 minutes'), null, { timeout: 5000 }).catch(() => {});
    // A slow runner can still be closing the lock screen here; the next step needs the header, which it covers.
    await p8.waitForSelector('#vaultModal', { state: 'hidden', timeout: 5000 }).catch(() => {});
    ok('idle lock, then 7 minutes after the lock: card and PIN wiped, no dialog', !(await p8.isVisible('#vaultModal')) && (await p8.inputValue('#firstName')) === '' && (await t8('toastMessage')).startsWith('Reset: 7 minutes without activity') && (await t8('sessionPinStatus')) === 'Session PIN: not set', await t8('toastMessage'));

    await setPin(p8, '1357');
    await p8.fill('#firstName', 'Tries');
    await idle();
    for (let i = 0; i < 5; i++) { await p8.fill('#vaultPin', '0000'); await p8.waitForTimeout(250); }
    ok('5 wrong PINs: card wiped', !(await p8.isVisible('#vaultModal')) && (await p8.inputValue('#firstName')) === '' && (await t8('toastMessage')).startsWith('5 wrong PINs'), await t8('toastMessage'));

    await setPin(p8, '4321');
    await p8.fill('#firstName', 'Locked');
    await pressLock(p8);
    ok('Lock button hides the card behind the PIN', await p8.isVisible('#vaultPin') && (await p8.inputValue('#firstName')) === '');
    ok('Lock button: the lock screen says the Lock button locked it (not "2 minutes without activity")', (await t8('vaultModalHint')).startsWith('Locked with the Lock button.'), await t8('vaultModalHint'));
    await p8.click('#vaultStartOverBtn');
    ok('"Wipe and start over" on the lock screen asks the hold-to-wipe question above it', await p8.isVisible('#wipeDialog') && await p8.isVisible('#vaultModal'));
    await holdYes(p8, 1700, p8.clock); await p8.waitForTimeout(300);
    ok('"Wipe and start over" (held) wipes the held card and starts fresh', !(await p8.isVisible('#vaultModal')) && !(await p8.isVisible('#wipeDialog')) && (await p8.inputValue('#firstName')) === '' && (await t8('vaultBadge')) === 'Vault: UNLOCKED');

    // A lock noticed late (timers frozen while the photo picker had the screen): the 7 minutes run from when the 2 idle
    // minutes ran out, not from when the page came back.
    await setPin(p8, '4321');
    await p8.fill('#firstName', 'Picker'); await fastForward(p8, 1000);
    await p8.evaluate(() => document.getElementById('imageUpload').dispatchEvent(new MouseEvent('click')));   // the app opens the photo picker
    await p8.evaluate(() => document.getElementById('imageUpload').blur());
    await setVisibility(p8, 'hidden');
    await p8.clock.setSystemTime(await p8.evaluate(() => Date.now() + 360000));   // 6 minutes in the picker, timers frozen
    await setVisibility(p8, 'visible'); await fastForward(p8, 1000);
    await p8.waitForSelector('#vaultModal', { state: 'visible' });
    ok('idle lock noticed late: about 3 minutes left (7 from when it was due), not a fresh 7', await p8.isVisible('#vaultModal') && /^(3:0\d|2:5\d)$/.test(await t8('vaultLockRingTime')), await t8('vaultLockRingTime'));
    await p8.fill('#vaultPin', '4321'); await p8.waitForSelector('#vaultModal', { state: 'hidden' });
    await p8.fill('#firstName', 'Picker2'); await fastForward(p8, 1000);
    await p8.evaluate(() => { const u = document.getElementById('imageUpload'); u.dispatchEvent(new MouseEvent('click')); u.blur(); });
    await setVisibility(p8, 'hidden');
    await p8.clock.setSystemTime(await p8.evaluate(() => Date.now() + 400000));   // 6 min 40 s: under 7 since activity, but 2 + 7 is not over either
    await setVisibility(p8, 'visible'); await fastForward(p8, 1000);
    ok('idle lock noticed late but within its 7 minutes: locked, not wiped', await p8.isVisible('#vaultModal') && /^(2:2\d|2:1\d)$/.test(await t8('vaultLockRingTime')), await t8('vaultLockRingTime'));
    await p8.fill('#vaultPin', '4321'); await p8.waitForSelector('#vaultModal', { state: 'hidden' });

    // Play 562 (raven575 2026-11-23): the logo pickers (Export QR's centre logo and the 3D Card's Logo) open the photo
    // picker too, so leaving for it gets the same grace as Capture's Upload: no lock, and the picked logo lands.
    await p8.fill('#firstName', 'Picker3'); await fastForward(p8, 1000);
    await p8.evaluate(() => { document.getElementById('exportQrBtn').click(); });
    await p8.waitForSelector('#exportQrSheet', { state: 'visible' });
    await p8.evaluate(() => { document.querySelector('input[name="qrLogo"][value="upload"]').click(); document.getElementById('exportQrLogoFile').blur(); });   // the app opens the picker
    await setVisibility(p8, 'hidden'); await fastForward(p8, 2000);   // Google Photos has the screen
    await setVisibility(p8, 'visible'); await fastForward(p8, 500);
    const qrLogoPng = await p8.evaluate(() => { const c = document.createElement('canvas'); c.width = 160; c.height = 80; const x = c.getContext('2d'); x.fillStyle = '#1d4ed8'; x.font = 'bold 48px Arial'; x.fillText('LOGO', 8, 58); return c.toDataURL('image/png'); });
    await p8.setInputFiles('#exportQrLogoFile', { name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from(qrLogoPng.split(',')[1], 'base64') });
    await p8.waitForFunction(() => document.querySelector('input[name="qrLogo"][value="upload"]').checked, null, { timeout: 5000 }).catch(() => {});
    const qrBack = await p8.evaluate(() => ({ locked: !document.getElementById('vaultModal').classList.contains('hidden'), sheet: !document.getElementById('exportQrSheet').classList.contains('hidden'),
      upload: document.querySelector('input[name="qrLogo"][value="upload"]').checked, save: document.getElementById('exportQrSaveBtn').disabled, name: document.getElementById('firstName').value }));
    ok('Export QR logo picker: coming back from the photo picker does not lock, the logo is set and Save PNG works', !qrBack.locked && qrBack.sheet && qrBack.upload && !qrBack.save && qrBack.name === 'Picker3', JSON.stringify(qrBack));
    await p8.keyboard.press('Escape'); await p8.waitForSelector('#exportQrSheet', { state: 'hidden' });
    await p8.evaluate(() => { const u = document.getElementById('avatarUpload'); u.dispatchEvent(new MouseEvent('click')); u.blur(); });   // the 3D Card's Logo button
    await setVisibility(p8, 'hidden'); await fastForward(p8, 2000);
    await setVisibility(p8, 'visible'); await fastForward(p8, 500);
    ok('3D Card logo picker: coming back from the photo picker does not lock', !(await p8.isVisible('#vaultModal')) && (await p8.inputValue('#firstName')) === 'Picker3');

    // Unlocking goes back to the card that was in view, and to the Vault page when its Lock now locked it
    await p8.click('#navShare'); await deckSettled(p8);
    // On a phone the header Lock is hidden, so a lock that starts on a card is the idle lock: the same button, pressed by the app
    if (isPhone()) await p8.evaluate(() => document.getElementById('lockVaultBtn').click()); else await p8.click('#lockVaultBtn');
    await p8.evaluate(() => document.getElementById('navCard').click());   // the deck moved while locked
    await deckSettled(p8);
    await p8.fill('#vaultPin', '4321'); await p8.waitForSelector('#vaultModal', { state: 'hidden' }); await deckSettled(p8);
    ok('unlock returns to the card that was in view when it locked', (await p8.$eval('.deck-card.is-current', c => c.dataset.card)) === 'share' && !(await vaultOpen(p8)));
    await openVault(p8);
    await p8.click('#vaultLockNowBtn');
    ok('Lock now on the Vault page closes it and locks', await p8.isVisible('#vaultModal') && !(await vaultOpen(p8)));
    await p8.fill('#vaultPin', '4321'); await p8.waitForSelector('#vaultModal', { state: 'hidden' });
    ok('unlock after Lock now opens the Vault page again (close it to carry on)', await vaultOpen(p8) && (await p8.$eval('.deck-card.is-current', c => c.dataset.card)) === 'share');
    await closeVault(p8);

    // The lock is the top layer: it comes down during the welcome tour and its PIN box can still be pressed
    await p8.evaluate(() => document.getElementById('welcomeTourBtn').click());
    await p8.waitForSelector('#tourTip', { state: 'visible' });
    await p8.evaluate(() => document.getElementById('lockVaultBtn').click());
    const onTop8 = await p8.evaluate(() => {
      const pick = (id) => { const r = document.getElementById(id).getBoundingClientRect(), e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!e && !!e.closest('#vaultModal'); };
      return { pin: pick('vaultPin'), start: pick('vaultStartOverBtn'), z: [getComputedStyle(document.getElementById('vaultModal')).zIndex, getComputedStyle(document.getElementById('welcomeLayer')).zIndex] };
    });
    ok('lock during the tour: the lock screen is on top and its controls take the tap', onTop8.pin && onTop8.start && Number(onTop8.z[0]) > Number(onTop8.z[1]), JSON.stringify(onTop8));
    await p8.click('#vaultStartOverBtn');
    const wipeOnTop8 = await p8.evaluate(() => { const r = document.getElementById('wipeYesBtn').getBoundingClientRect(), e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!e && !!e.closest('#wipeDialog'); });
    ok('lock during the tour: hold-to-wipe opens above the lock screen', wipeOnTop8);
    await p8.click('#wipeNoBtn');
    await p8.fill('#vaultPin', '4321'); await p8.waitForSelector('#vaultModal', { state: 'hidden' });
    // Unlocking leaves the tour as it was, on the step it was on; then Skip closes it. (This used to skip only when
    // Skip happened to be visible at one instant, so a Firefox run once went on with the tour still covering the page.)
    const tourState8 = () => p8.evaluate(() => {
      const box = (id) => { const e = document.getElementById(id); if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
      return { layer: !!document.getElementById('welcomeLayer'), step: (document.getElementById('tourStep') || {}).textContent || null, tip: box('tourTip'), skip: box('tourSkipBtn'), focus: document.activeElement && document.activeElement.id };
    });
    const skipShown8 = await p8.waitForSelector('#tourSkipBtn', { state: 'visible', timeout: 5000 }).then(() => true, () => false);
    const afterUnlock8 = await tourState8();
    ok('unlock during the tour: the tour is still there, on the step it was on', skipShown8 && afterUnlock8.step === 'Step 1 of 6', JSON.stringify(afterUnlock8));
    // The unlock slides the deck back to the card it locked on, and the tour card rides along for about 0.4 s (Skip was
    // seen at x -311, 486, 95, 234, then 243). A tap in that slide can land where Skip just was, which is how a Firefox run
    // clicked Skip and the tour stayed (job 117737262324). Tap only once the deck and the tour card have stopped.
    if (skipShown8) {
      await deckSettled(p8);
      await p8.waitForFunction(() => {
        const r = document.getElementById('tourSkipBtn').getBoundingClientRect(), at = `${Math.round(r.left)},${Math.round(r.top)}`;
        const same = window.__vcgeSkipAt === at; window.__vcgeSkipAt = at; return same;
      }, null, { polling: 150 });
      await p8.click('#tourSkipBtn');
    }
    else { await p8.evaluate(() => document.activeElement && document.activeElement.blur()); await p8.keyboard.press('Escape'); }   // close it anyway so the checks after this one still run
    const tourGone8 = await p8.waitForSelector('#welcomeLayer', { state: 'detached', timeout: 5000 }).then(() => true, () => false);
    ok('unlock during the tour: Skip closes the tour', tourGone8, JSON.stringify(await tourState8()));
    await p8.waitForTimeout(700);

    // Wipe after the lock (raven575, 2026-10-18): 10 or 15 minutes instead of 7; the 2-minute lock stays. 0.8 redo R5:
    // the choice is the Vault sheet's Wipe chips (the mock-up), stored in the same settings entry
    const wipeChoice = async (label) => {
      await openVault(p8);   // (on a phone, unlocking after Lock now reopens the Vault page)
      await p8.click(`#wipeChips [data-wipe="${{ '7 minutes': 0, '10 minutes': 1, '15 minutes': 2 }[label]}"]`);
      await closeVault(p8);
    };
    await wipeChoice('10 minutes');
    await openVault(p8);
    ok('wipe 10: the Vault page says 10 minutes after the lock', (await t8('vaultWipeMinutes')) === '10', await t8('vaultWipeMinutes'));
    await closeVault(p8);
    await p8.fill('#firstName', 'Ten'); await pressLock(p8);
    ok('wipe 10: the lock ring starts at 10:00', /^(10:00|9:5\d)$/.test(await t8('vaultLockRingTime')) && /resets in (10:00|9:5\d)/.test(await t8('quickUnlockCountdown')), await t8('vaultLockRingTime'));
    await p8.evaluate(() => document.querySelector('#wipeChips [data-wipe="2"]').click());
    await fastForward(p8, 1000);
    ok('wipe: a change made while locked applies from the next lock (this one stays 10)', (await p8.evaluate(() => document.documentElement.dataset.wipe)) === '15' && /^9:5\d$/.test(await t8('vaultLockRingTime')), await t8('vaultLockRingTime'));
    await fastForward(p8, 430000);   // 7 min 11 s after the lock
    ok('wipe 10: still held 7 minutes after the lock', await p8.isVisible('#vaultModal') && /^2:\d\d$/.test(await t8('vaultLockRingTime')), await t8('vaultLockRingTime'));
    await fastForward(p8, 170000);   // 10 min 1 s after the lock
    ok('wipe 10: wiped 10 minutes after the lock', !(await p8.isVisible('#vaultModal')) && (await p8.inputValue('#firstName')) === '' && (await t8('toastMessage')).startsWith('Reset: 10 minutes without activity'), await t8('toastMessage'));
    await setPin(p8, '4321');
    await p8.fill('#firstName', 'Fifteen'); await pressLock(p8);
    ok('wipe 15: the next lock runs 15 minutes', /^(15:00|14:5\d)$/.test(await t8('vaultLockRingTime')), await t8('vaultLockRingTime'));
    await p8.fill('#vaultPin', '4321'); await p8.waitForSelector('#vaultModal', { state: 'hidden' });
    await p8.evaluate(() => { document.documentElement.dataset.wipe = '99'; });
    await pressLock(p8);
    ok('wipe: a value that is not 7, 10 or 15 means 7', /^(7:00|6:5\d)$/.test(await t8('vaultLockRingTime')), await t8('vaultLockRingTime'));
    await p8.fill('#vaultPin', '4321'); await p8.waitForSelector('#vaultModal', { state: 'hidden' });
    await wipeChoice('7 minutes');

    await openVault(p8);
    ok('Security panel: Change offered and the switch is on', (await t8('setSessionPinBtn')) === 'Change' && (await sw8('pinSwitch')).on === 'true');
    await p8.click('#pinSwitch');
    ok('Security panel: Remove forgets the PIN and hides Lock', (await t8('sessionPinStatus')) === 'Session PIN: not set' && (await t8('auditLog')).includes('Session PIN removed') && !(await lockOffered(p8)));
    ok('quick unlock: no page errors', errors8.length === 0, errors8.join(' | '));
    await ctx8.close();
  }

  // Biometric unlock (Face ID / fingerprint / Windows Hello) through a virtual platform authenticator: on-device only.
  // The virtual authenticator is a Chromium DevTools tool; Firefox and WebKit have none.
  if (ENGINE !== 'chromium') notRunHere('biometric unlock (11 checks)', 'the virtual authenticator exists only in Chromium');
  else {
    const ctxB = await newContext();
    const pB = await ctxB.newPage();
    const errorsB = [], externalB = [];
    pB.on('pageerror', e => errorsB.push(e.message));
    pB.on('console', m => { if (m.type() === 'error') errorsB.push('console: ' + m.text()); });
    pB.on('request', r => { if (!r.url().startsWith(ORIGIN) && !/^(data|blob):/.test(r.url())) externalB.push(r.url()); });
    const cdp = await ctxB.newCDPSession(pB);
    await cdp.send('WebAuthn.enable');
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
      protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
    const tB = id => pB.textContent('#' + id).then(t => t.trim());
    await pB.goto(ORIGIN); await pB.waitForTimeout(300);
    await openVault(pB);
    ok('biometric not offered before a PIN is set', !(await pB.isVisible('#biometricRow')));
    await setPin(pB, '2468');
    ok('biometric offered once a PIN is set', await pB.isVisible('#biometricRow') && (await tB('biometricStatus')) === 'Face ID / fingerprint: off');
    await cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: false });
    ok('biometric: the switch is off (red) with a note, and the page says a passkey is saved on the device and holds no contact details',
      (await pB.getAttribute('#biometricSwitch', 'aria-checked')) === 'false' && await pB.isVisible('#biometricOffNote') && /saves? a passkey[\s\S]*no contact details[\s\S]*after a wipe you turn it on again/.test(await tB('biometricNotes')), await tB('biometricNotes'));
    await pB.click('#biometricSwitch'); await pB.waitForTimeout(800);
    ok('a device that cannot confirm the person does not turn biometric on, and the real reason is shown', (await tB('biometricStatus')) === 'Face ID / fingerprint: off' && /was not added \([A-Za-z_]+\)/.test(await tB('toastMessage')) && !(await tB('auditLog')).includes('fingerprint added'), await tB('toastMessage'));
    await cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: true });
    await pB.click('#biometricSwitch'); await pB.waitForTimeout(500);
    ok('biometric added for this session, after a check that passed', (await tB('biometricStatus')) === 'Face ID / fingerprint: on' && (await tB('auditLog')).includes('Face ID / fingerprint added'), await tB('toastMessage'));
    ok('biometric: the switch is green with "On" and the turn-on note goes', (await pB.getAttribute('#biometricSwitch', 'aria-checked')) === 'true' && (await tB('biometricSwitch')) === 'On' && !(await pB.isVisible('#biometricOffNote')));
    await closeVault(pB);
    await pB.fill('#firstName', 'Bio'); await pressLock(pB);
    ok('lock screen offers Face ID / fingerprint', await pB.isVisible('#vaultBiometricBtn') && (await pB.inputValue('#firstName')) === '');
    const bioBox = await pB.locator('#vaultBiometricBtn').boundingBox(), pinBox = await pB.locator('#vaultPin').boundingBox();
    ok('lock screen leads with a big fingerprint button above the PIN, focused (no keyboard pops up), no Unlock button', bioBox.height >= 52 && bioBox.y < pinBox.y && (await pB.evaluate(() => document.activeElement && document.activeElement.id)) === 'vaultBiometricBtn' && !(await pB.$('#vaultUnlockBtn')) && await pB.isVisible('#vaultOr'));
    await pB.click('#vaultBiometricBtn');
    await pB.waitForSelector('#vaultModal', { state: 'hidden', timeout: 5000 }).catch(() => {});
    ok('biometric unlocks the card', !(await pB.isVisible('#vaultModal')) && (await pB.inputValue('#firstName')) === 'Bio' && (await tB('auditLog')).includes('Vault unlocked (biometric)'));
    await cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: false });
    await pressLock(pB);
    await pB.click('#vaultBiometricBtn'); await pB.waitForTimeout(800);
    ok('face or fingerprint not confirmed: stays locked, PIN offered, and the device\'s reason is shown', await pB.isVisible('#vaultModal') && /^Face or fingerprint not confirmed \([A-Za-z ]+\)\. Use your PIN\.$/.test(await tB('vaultError')) && (await pB.inputValue('#firstName')) === '', await tB('vaultError'));
    await pB.fill('#vaultPin', '2468');
    await pB.waitForSelector('#vaultModal', { state: 'hidden' });
    ok('the PIN still works as the fallback', (await pB.inputValue('#firstName')) === 'Bio');
    await openVault(pB);
    await pB.click('#pinSwitch');
    ok('removing the PIN removes biometric too', !(await pB.isVisible('#biometricRow')) && !(await lockOffered(pB)));
    ok('biometric: nothing saved to browser storage', !(await pB.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage))).includes('Bio'));
    ok('biometric: no network requests', externalB.length === 0, externalB.join(', '));
    ok('biometric: no page errors', errorsB.length === 0, errorsB.join(' | '));
    await ctxB.close();
  }

  // Padlock hand-off (MOD02): plays at every move between step cards, says nothing, cannot be tapped
  {
    const ctxL = await browser.newContext();
    const pL = await ctxL.newPage();
    pL.on('dialog', d => d.accept());
    const errorsL = [];
    pL.on('pageerror', e => errorsL.push(e.message));
    await pL.goto(ORIGIN); await pL.waitForTimeout(500);
    const padlock = () => pL.evaluate(() => { const r = document.getElementById('vaultHandoff'); return { hidden: r.classList.contains('hidden'), playing: r.dataset.playing || '', state: r.dataset.state || '', pe: getComputedStyle(r).pointerEvents, live: document.getElementById('vaultHandoffLive').textContent }; });
    ok('no padlock at boot or after START (Welcome hands nothing to the vault)', (await padlock()).hidden && (await pL.$eval('.deck-card.is-current', c => c.dataset.card)) === 'capture');
    if (SHELVED) {
      await pL.click('#navRead'); await pL.waitForTimeout(700);
      const gone = await padlock();
      ok('0.8 shelf: moving to the next card plays no padlock and announces nothing', gone.hidden && !gone.playing && gone.live === '', JSON.stringify(gone));
    } else {
    await pL.click('#navRead');
    await pL.waitForSelector('#vaultHandoff[data-playing="cycle"]', { timeout: 2000 });
    const first = await padlock();
    const seen = new Set([first.state]);
    const t0 = Date.now();
    while (Date.now() - t0 < 2500 && !(await padlock()).hidden) { seen.add((await padlock()).state); await pL.waitForTimeout(40); }
    const took = Date.now() - t0;
    ok('moving to the next card plays the padlock: unlocked, locked, unlocked again, then gone', first.playing === 'cycle' && seen.has('locked') && seen.has('unlocked') && (await padlock()).hidden, JSON.stringify([...seen]) + ' ' + took);
    ok('the cycle takes about 1.25 to 1.5 s', took >= 900 && took <= 2000, String(took));
    ok('it cannot be tapped, has no words and is announced once', first.pe === 'none' && first.live === 'Details locked in the vault, moving on.' && (await padlock()).live === '' && (await pL.$eval('#vaultHandoff', r => r.textContent.trim())) === '' && (await pL.getAttribute('#vaultHandoff', 'aria-hidden')) === 'true');
    const padlockGone = () => pL.waitForFunction(() => document.getElementById('vaultHandoff').classList.contains('hidden'), null, { timeout: 3000 });
    // Every frame of one cycle, recorded as it is drawn (a slow runner must not miss the locked middle of it).
    const frames = await pL.evaluate(() => new Promise(resolve => {
      const r = document.getElementById('vaultHandoff'), seen = [];
      const sample = () => seen.push({ fill: getComputedStyle(r.querySelector('.vh-body')).fill, shackle: r.querySelector('.vh-shackle').style.transform, dial: r.querySelector('.vh-dial').style.transform, state: r.dataset.state });
      const o = new MutationObserver(() => { if (r.classList.contains('hidden')) { o.disconnect(); resolve(seen); } else sample(); });
      o.observe(r, { attributes: true, subtree: true });
      setTimeout(() => { o.disconnect(); resolve(seen); }, 4000);
      document.getElementById('navFields').click();
    }));
    const lockedFrame = frames.find(f => f.fill === 'rgb(34, 197, 94)' && f.shackle === 'translateY(0px)' && /rotate\(150/.test(f.dial) && f.state === 'locked');
    const openFrame = frames.find(f => f.state === 'unlocked' && f.shackle === 'translateY(-7px)');
    ok('locked is green with the shackle down and the dial turned; unlocked has the shackle up (colour is never the only cue)', !!lockedFrame && !!openFrame, JSON.stringify(frames.slice(0, 6)) + ` of ${frames.length}`);
    await padlockGone();
    await pL.emulateMedia({ reducedMotion: 'reduce' });
    await pL.click('#navCard');
    await pL.waitForSelector('#vaultHandoff[data-playing]', { timeout: 2000 });
    const still = await padlock();
    const stillLook = await pL.evaluate(() => ({ fill: getComputedStyle(document.querySelector('.vh-body')).fill, shackle: document.querySelector('.vh-shackle').style.transform }));
    await padlockGone();
    ok('reduce motion: the end state (open, orange) shows still, then goes', still.playing === 'still' && still.state === 'unlocked' && stillLook.fill === 'rgb(249, 115, 22)' && stillLook.shackle === 'translateY(-7px)', JSON.stringify(stillLook));
    const glow = await pL.evaluate(() => { const r = document.getElementById('vaultHandoff'), g = r.querySelector('.vault-handoff-glow'), svg = r.querySelector('.vault-handoff-lock');
      return { glow: !!g && g.nextElementSibling === svg && getComputedStyle(g).backgroundImage.startsWith('radial-gradient') && getComputedStyle(g).pointerEvents === 'none', filter: getComputedStyle(svg).filter }; });
    ok('the glow is its own layer behind the lock; the moving lock carries no filter (no cut-outs)', glow.glow && glow.filter === 'none', JSON.stringify(glow));
    }
    ok('padlock: no page errors', errorsL.length === 0, errorsL.join(' | '));
    await ctxL.close();
  }

  // Back (button or swipe): asks before wiping, Stay keeps the card, leaving wipes it; an empty card just leaves
  {
    const ctx11 = await newContext();
    const p11 = await ctx11.newPage();
    const errors11 = [];
    p11.on('pageerror', e => errors11.push(e.message));
    // Start from a page of our own, not about:blank: in Firefox, Back from the app found no page to go back to.
    const START = ORIGIN + '?start';
    await p11.goto(START);
    await p11.goto(ORIGIN); await p11.waitForTimeout(300);
    await p11.click('#firstName'); await p11.keyboard.type('Swiped');
    await p11.goBack(); await p11.waitForTimeout(300);
    ok('Back with a card asks first (still on the app)', p11.url() === ORIGIN && await p11.isVisible('#leaveModal') && (await p11.inputValue('#firstName')) === 'Swiped', p11.url());
    await p11.click('#leaveStayBtn');
    ok('Stay keeps the card', !(await p11.isVisible('#leaveModal')) && (await p11.inputValue('#firstName')) === 'Swiped');
    await p11.goBack(); await p11.waitForTimeout(300);
    ok('Back asks again after Stay', await p11.isVisible('#leaveModal'));
    await Promise.all([p11.waitForURL(START), p11.click('#leaveConfirmBtn')]);
    ok('"Wipe and leave" goes back', p11.url() === START, p11.url());
    await p11.goForward(); await p11.waitForTimeout(500);
    ok('coming back forward: the card is gone', (await p11.inputValue('#firstName')) === '');
    await p11.click('#clearFormBtn');
    await p11.goBack(); await p11.waitForTimeout(500);
    ok('Back with an empty card leaves without asking', p11.url() === START, p11.url());
    // A reload keeps the guard entry: no second one is added, and Back still asks first
    await p11.goto(ORIGIN); await p11.waitForTimeout(300);
    await p11.click('#firstName'); await p11.keyboard.type('One');
    const len11 = await p11.evaluate(() => history.length);
    // The page's own reload, as the browser's reload button does it. Playwright's page.reload in Firefox is a fresh
    // navigation instead (a new history entry, no state; probe on PR #2, CI job 117624384771), which no user can do.
    await Promise.all([p11.waitForEvent('load'), p11.evaluate(() => location.reload())]); await p11.waitForTimeout(300);
    ok('Back guard: the reload is a real reload', (await p11.evaluate(() => performance.getEntriesByType('navigation')[0].type)) === 'reload');
    await p11.click('#firstName'); await p11.keyboard.type('Reloaded');
    ok('Back guard: a reload and another tap add no second guard entry', (await p11.evaluate(() => history.length)) === len11, `${len11} -> ${await p11.evaluate(() => history.length)}`);
    await p11.goBack(); await p11.waitForTimeout(300);
    ok('Back guard: after a reload, Back with a card still asks first', p11.url() === ORIGIN && await p11.isVisible('#leaveModal') && (await p11.inputValue('#firstName')) === 'Reloaded', p11.url());
    await p11.click('#leaveStayBtn');
    await p11.goBack(); await p11.waitForTimeout(300);
    ok('Back guard: after a reload, Back asks again after Stay', await p11.isVisible('#leaveModal'));
    // Back first closes what is open on top (raven575, 2026-10-24): a sheet, then the tour; the next Back asks as before
    await p11.click('#leaveStayBtn');
    await p11.click('#navSettings'); await p11.waitForTimeout(200);
    await p11.goBack(); await p11.waitForTimeout(300);
    ok('Back with Settings open closes Settings and stays in vCGE, the card kept', p11.url() === ORIGIN && !(await p11.isVisible('#settingsSheet')) && !(await p11.isVisible('#leaveModal'))
      && (await p11.inputValue('#firstName')) === 'Reloaded', p11.url());
    await p11.goBack(); await p11.waitForTimeout(300);
    ok('Back guard: the next Back (no tap between) asks first', p11.url() === ORIGIN && await p11.isVisible('#leaveModal'), p11.url());
    await p11.click('#leaveStayBtn');
    await p11.evaluate(() => document.getElementById('welcomeTourBtn').click()); await p11.waitForTimeout(300);
    const tourShown = await p11.isVisible('#welcomeLayer');
    await p11.goBack(); await p11.waitForTimeout(300);
    ok('Back during the tour ends the tour and stays in vCGE', tourShown && p11.url() === ORIGIN && !(await p11.isVisible('#welcomeLayer')) && !(await p11.isVisible('#leaveModal')), `${tourShown} ${p11.url()}`);
    await p11.click('#clearFormBtn'); await p11.click('#navSettings'); await p11.waitForTimeout(200);
    await p11.goBack(); await p11.waitForTimeout(300);
    ok('Back with an empty card and Settings open closes Settings first', p11.url() === ORIGIN && !(await p11.isVisible('#settingsSheet')), p11.url());
    // Leaving is the browser's navigation, not the app's: wait for the address to change (up to 5 s) instead of a fixed
    // 500 ms, which the iPhone profile (about 2x slower than desktop WebKit) ran out of on PR #150
    await p11.goBack(); await p11.waitForURL(u => u.href !== ORIGIN, { timeout: 5000 }).catch(() => {});
    ok('then Back with nothing open and an empty card leaves, as before', p11.url() !== ORIGIN, p11.url());
    ok('Back guard: no page errors', errors11.length === 0, errors11.join(' | '));
    await ctx11.close();
  }

  // Quick lock keeps the scan in progress: the open review comes back with the session PIN, sealed while locked
  await rerunIfPageCrashed('quick lock with a scan open', async () => {
    const ctx10 = await newContext();
    const p10 = await ctx10.newPage();
    const errors10 = [];
    p10.on('pageerror', e => errors10.push(e.message));
    p10.on('console', m => { if (m.type() === 'error') errors10.push('console: ' + m.text()); });
    await p10.clock.install();
    const t10 = id => p10.textContent('#' + id).then(t => t.trim());
    const idle = async () => { await fastForward(p10, 1000); await fastForward(p10, 125000); };
    const unlockPin = async () => { await p10.fill('#vaultPin', '2468'); await p10.waitForSelector('#vaultModal', { state: 'hidden' }); await p10.waitForTimeout(300); };
    await p10.goto(ORIGIN); await p10.waitForTimeout(300);
    await setPin(p10, '2468');

    await p10.setInputFiles('#imageUpload', await renderCardImage(p10)); await p10.waitForTimeout(300);
    await p10.click('#runOcrBtn');
    await readEnds(p10);
    const roles10 = await p10.$$eval('#ocrLines select', s => s.map(x => x.value));
    await p10.fill(`#ocrLineText${roles10.indexOf('name')}`, 'Mariah Gonzalez');
    await idle();
    ok('quick lock hides the open review and photo', !(await p10.isVisible('#cropReviewModal')) && (await p10.$$('#ocrLines input')).length === 0 && !(await p10.getAttribute('#reviewImage', 'src')) && (await t10('auditLog')).includes('Card and scan hidden'));
    ok('quick lock: held scan is not in storage or the page', !(await p10.evaluate(() => JSON.stringify(localStorage) + document.body.innerText)).includes('Mariah'));
    await unlockPin();
    ok('session PIN brings the review back as edited', await p10.isVisible('#cropReviewModal') && await p10.isVisible('#ocrStepText') && (await p10.inputValue(`#ocrLineText${roles10.indexOf('name')}`)) === 'Mariah Gonzalez' && (await p10.textContent('#ocrSummary')).includes('maria.gonzalez@northwind.com'));
    ok('restored review keeps the photo (Back to photo offered)', await p10.isVisible('#ocrBackBtn') && (await p10.getAttribute('#reviewImage', 'src') || '').startsWith('blob:')
      && await p10.evaluate(() => document.getElementById('reviewImage').naturalWidth > 0));
    await proceed(p10);
    ok('restored review fills the form', (await p10.inputValue('#firstName')) === 'Mariah' && await onScreen(p10, '#reopenScanBtn'));

    await idle();
    await unlockPin();
    ok('after Fill form, the PIN brings back "Reopen last scan" (dialog stays closed)', await onScreen(p10, '#reopenScanBtn') && !(await p10.isVisible('#cropReviewModal')) && (await p10.inputValue('#firstName')) === 'Mariah');
    // Send read report (raven575 12-08): shapes only unless the words switch is on; it goes out only on the press.
    ok('after a PIN unlock "Send read report" is offered with the words switch off', await onScreen(p10, '#readReportBtn') && !(await p10.isChecked('#readReportWords')));
    await p10.evaluate(() => { window.__report = null; Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: (t) => { window.__report = t; return Promise.resolve(); } }, configurable: true }); });
    await p10.click('#readReportBtn');
    await p10.waitForFunction(() => window.__report, null, { timeout: 5000 });
    const report10 = JSON.parse(await p10.evaluate(() => window.__report));
    const name10 = report10.fields.find(f => f.field === 'name') || {};
    ok('read report: the name fixed by hand counts as a miss, written as shapes with no words of the card', report10.kind === 'vcge-read-report' && name10.result !== 'right' && name10.shapeFixed === 'Aaaaaa Aaaaaaaa'
      && !/Mariah|Gonzalez|northwind/i.test(JSON.stringify(report10)), JSON.stringify(report10));
    const cap10 = report10.capture || {};
    ok('HQ-0479 m1/m2: the read report carries the photo meter through the lock (upload, card px, dpi, read time; numbers only)', cap10.source === 'upload' && cap10.cardPx > 0 && cap10.dpi === Math.round(cap10.cardPx / 3.5)
      && typeof cap10.under300 === 'boolean' && cap10.readMs > 0 && Object.values(cap10).every(v => typeof v !== 'string' || v === 'upload'), JSON.stringify(cap10));
    await p10.check('#readReportWords');
    await p10.evaluate(() => { window.__report = null; });
    await p10.click('#readReportBtn');
    await p10.waitForFunction(() => window.__report, null, { timeout: 5000 });
    ok('read report: with the words switch on, the fixed name is in it', JSON.parse(await p10.evaluate(() => window.__report)).fields.some(f => f.field === 'name' && f.fixed === 'Mariah Gonzalez'));
    await p10.click('#reopenScanBtn');
    ok('reopened scan after a PIN unlock shows the edited lines', (await p10.inputValue(`#ocrLineText${roles10.indexOf('name')}`)) === 'Mariah Gonzalez');
    await p10.click('#ocrCancelBtn');

    await idle();
    await fastForward(p10, 421000); await p10.waitForTimeout(300);
    ok('7 minutes after the lock wipe the card and the kept scan', !(await p10.isVisible('#vaultModal')) && !(await p10.isVisible('#reopenScanBtn')) && !(await p10.isVisible('#readReportBtn')) && !(await p10.isVisible('#cropReviewModal')) && (await p10.inputValue('#firstName')) === '');
    ok('kept scan: no page errors', errors10.length === 0, errors10.join(' | '));
    await ctx10.close();
  });

  // Tester feedback round 3: logos fitted square on an opaque background, and a JPEG vCard photo
  {
    const ctx11 = await newContext();
    const p11 = await ctx11.newPage();
    const errors11 = [];
    p11.on('pageerror', e => errors11.push(e.message));
    p11.on('console', m => { if (m.type() === 'error') errors11.push('console: ' + m.text()); });
    await p11.goto(ORIGIN); await p11.waitForTimeout(300);
    await p11.fill('#firstName', 'Logo'); await p11.fill('#lastName', 'Tester');
    // Logos as uploaded (redesign step 8): a one-colour logo is traced into the card's ink colour; one of many colours
    // is kept as a picture; a white background is removed first. Wide ones get the strip, small ones the badge.
    const logo = (kind) => p11.evaluate((kind) => {
      const text = '<text x="10" y="70" font-size="60" fill="#0a6">PeakLogic</text>';
      if (kind === 'svg') return 'data:image/svg+xml;base64,' + btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="100">${text}</svg>`);
      if (kind === 'viewbox') return 'data:image/svg+xml;base64,' + btoa(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 100">${text.replace('#0a6', '#06a')}</svg>`);
      const c = document.createElement('canvas'); c.width = kind === 'round' ? 300 : 400; c.height = kind === 'round' ? 300 : 100;
      const x = c.getContext('2d');
      if (kind === 'round') { x.fillStyle = '#e11'; x.beginPath(); x.arc(150, 150, 40, 0, 7); x.fill(); return c.toDataURL('image/png'); }
      if (kind === 'opaque') { x.fillStyle = '#c00'; x.fillRect(0, 0, 400, 100); }
      if (kind.startsWith('whitebg')) { x.fillStyle = '#fff'; x.fillRect(0, 0, 400, 100); }
      x.font = 'bold 60px Arial';
      if (kind === 'rainbow' || kind === 'pastel' || kind === 'whitebg-colour') {
        const colours = kind === 'pastel' ? ['#ffa0a0', '#a0ffa0', '#a0a0ff'] : ['#d00', '#07c', '#fc0'];
        'PeakLogic'.split('').forEach((ch, i) => { x.fillStyle = colours[i % 3]; x.fillText(ch, 10 + i * 40, 70); });
        return c.toDataURL(kind === 'whitebg-colour' ? 'image/jpeg' : 'image/png');
      }
      x.fillStyle = kind === 'light' ? '#f5f5f5' : kind === 'opaque' ? '#fff' : '#123';
      x.fillText('PeakLogic', 10, 70);
      // 'whitebg-rough': a heavily compressed photo of a logo (the colour fringes JPEG leaves around dark lettering).
      return kind === 'whitebg-rough' ? c.toDataURL('image/jpeg', 0.4) : c.toDataURL(kind === 'whitebg' ? 'image/jpeg' : 'image/png');
    }, kind);
    // Uploads a logo; returns the vCard PHOTO (from the .vcf), what the card shows and what the toast said.
    const upload = async (kind, name) => {
      const url = await logo(kind);
      // The preview is rebuilt from new nodes on every upload, so the old node is marked and the wait is for a node
      // without the mark. (Comparing the markup was not enough: two logos that trace to the same drawing, as the
      // viewBox-only SVG and the sized one do in Firefox, give the same markup twice.)
      await p11.evaluate(() => { const i = document.querySelector('#formAvatarPreview img, #formAvatarPreview svg'); if (i) i.__vcgeSeen = true; });
      await p11.setInputFiles('#avatarUpload', { name, mimeType: url.slice(5, url.indexOf(';')), buffer: Buffer.from(url.split(',')[1], 'base64') });
      await p11.waitForFunction(() => { const i = document.querySelector('#formAvatarPreview img, #formAvatarPreview svg'); return i && !i.__vcgeSeen && (i.tagName === 'svg' || i.complete); });
      await p11.waitForTimeout(300);   // the logo's shape and tone are read, then the card is drawn again
      const toast = await p11.textContent('#toastMessage');
      const [dl] = await Promise.all([p11.waitForEvent('download'), p11.click('#downloadVcfBtn')]);
      const vcf = fs.readFileSync(await dl.path(), 'utf8').replace(/\r\n[ \t]/g, '');
      const m = /\r\nPHOTO;TYPE=(\w+);ENCODING=b:([A-Za-z0-9+/=]+)/.exec(vcf);
      await p11.click('#navCard'); await deckSettled(p11);   // the card's front is measured on its own screen
      const shown = await p11.evaluate(async ([type, b64]) => {
        const img = new Image(); img.src = `data:image/${type.toLowerCase()};base64,${b64}`; await img.decode();
        const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
        const x = c.getContext('2d'); x.drawImage(img, 0, 0);
        const at = (px, py) => Array.from(x.getImageData(px, py, 1, 1).data.slice(0, 3));
        const strip = document.getElementById('previewLogoStrip'), plate = strip.firstElementChild, badge = document.getElementById('previewAvatar');
        const el = strip.querySelector('img, svg') || badge.querySelector('img, svg');
        const traced = el.tagName === 'svg';
        const vb = traced ? el.getAttribute('viewBox').split(' ').map(Number) : null;
        return {
          // Fitted, not cropped: the wide logo leaves the top and bottom bands as background.
          photo: { type, w: img.naturalWidth, h: img.naturalHeight, corner: at(2, 2), band: at(128, 40) },
          traced, fill: traced ? getComputedStyle(el).fill : null, ink: getComputedStyle(document.getElementById('cardFront')).color,
          display: traced ? { w: vb[2], h: vb[3] } : { png: el.src.startsWith('data:image/png'), w: el.naturalWidth, h: el.naturalHeight },
          strip: !strip.classList.contains('hidden') && strip.getBoundingClientRect().height > 0,
          badge: getComputedStyle(badge).display !== 'none',
          plate: (plate || badge).style.background || ''
        };
      }, [m[1], m[2]]);
      return { ...shown, toast };
    };
    const near = (rgb, target, tol = 40) => rgb.every((v, k) => Math.abs(v - target[k]) <= tol);
    const dark = await upload('dark', 'logo.png');
    ok('vCard photo is a 256 px square JPEG, fitted (not cropped)', dark.photo.type === 'JPEG' && dark.photo.w === 256 && dark.photo.h === 256 && near(dark.photo.band, [255, 255, 255]), JSON.stringify(dark.photo));
    ok('transparent dark logo: white behind it in the vCard photo', near(dark.photo.corner, [255, 255, 255]), JSON.stringify(dark.photo.corner));
    ok('a one-colour logo is traced: a drawing in the card\'s ink colour, trimmed to the lettering, and the toast says so', dark.traced && dark.fill === dark.ink && dark.display.w <= 160 && dark.display.w / dark.display.h > 3 && /traced in the card's ink colour/.test(dark.toast), JSON.stringify(dark));
    ok('wide logo gets the strip across the card, not the small badge, with no plate', dark.strip && !dark.badge && !dark.plate, JSON.stringify(dark));
    const rainbow = await upload('rainbow', 'rainbow.png');
    ok('a logo of many colours is kept as a picture (PNG with its transparency), and the toast says why', !rainbow.traced && rainbow.display.png && rainbow.display.w < 400 && /kept as is \(it has more than two colours\)/.test(rainbow.toast), JSON.stringify(rainbow));
    ok('mixed-tone transparent logo: no plate', !rainbow.plate, rainbow.plate);
    await p11.click('#paletteListContainer [data-theme="sage"]');
    const pastel = await upload('pastel', 'pastel.png');
    ok('a light picture on a light card (Sage) gets a plate in the accent colour; dark slate behind it in the vCard photo', !pastel.traced && pastel.plate === 'rgb(63, 90, 54)' && pastel.photo.corner.every(v => v < 80), JSON.stringify({ plate: pastel.plate, corner: pastel.photo.corner }));
    await p11.click('#paletteListContainer [data-theme="twilight"]');
    ok('on a dark card (Twilight) the same light picture needs no plate', (await p11.$eval('#previewLogoStrip', s => s.firstElementChild.style.background)) === '');
    const opaque = await upload('opaque', 'banner.png');
    ok('opaque logo is extended with its own edge colour in the vCard photo', near(opaque.photo.corner, [204, 0, 0], 50), JSON.stringify(opaque.photo.corner));
    ok('opaque banner: the one-colour lettering is traced, no plate', opaque.traced && !opaque.plate && opaque.display.w / opaque.display.h > 3, JSON.stringify(opaque));
    const whitebg = await upload('whitebg', 'scan.jpg');
    ok('a JPEG on white: the white is removed, then the logo is traced; the toast says both', whitebg.traced && /white background removed, traced/.test(whitebg.toast) && near(whitebg.photo.corner, [255, 255, 255]), JSON.stringify({ toast: whitebg.toast, traced: whitebg.traced }));
    const rough = await upload('whitebg-rough', 'scan-rough.jpg');
    ok('a heavily compressed JPEG of a one-colour logo on white is still traced (its solid ink is not taken for a third colour)', rough.traced && /white background removed, traced/.test(rough.toast), JSON.stringify({ toast: rough.toast, traced: rough.traced }));
    const whiteColour = await upload('whitebg-colour', 'scan-colour.jpg');
    ok('a colour JPEG on white: the white is removed and the picture kept with transparency (PNG), toast says both', !whiteColour.traced && whiteColour.display.png && /white background removed, kept as is/.test(whiteColour.toast), JSON.stringify({ toast: whiteColour.toast, display: whiteColour.display }));
    const svg = await upload('svg', 'logo.svg');
    ok('SVG logo is accepted and converted', svg.photo.w === 256 && near(svg.photo.corner, [255, 255, 255]) && svg.strip && svg.traced, JSON.stringify(svg));
    const viewbox = await upload('viewbox', 'viewbox.svg');
    ok('SVG with only a viewBox keeps its wide shape (not squashed square)', viewbox.strip && viewbox.display.w / viewbox.display.h > 3 && near(viewbox.photo.band, [255, 255, 255]), JSON.stringify(viewbox));
    const round = await upload('round', 'round.png');
    ok('small logo in a wide margin: trimmed, traced, stays in the badge', !round.strip && round.badge && round.traced && Math.abs(round.display.w - round.display.h) <= 2, JSON.stringify(round));
    // Print: the strip does not fit on a 2 in card, so the printed card shows the logo in the badge, with every line in.
    await upload('dark', 'logo.png');
    await p11.fill('#street', '745 Fifth Avenue'); await p11.fill('#city', 'New York');
    await stubPrint(p11);
    await printWith(p11, '#printBwBtn');
    await p11.emulateMedia({ media: 'print' });
    const printed = await p11.evaluate(() => {
      const card = document.querySelector('#printSheet .print-card'), r = card.getBoundingClientRect();
      const strip = card.querySelector('.basis-full'), badgeImg = [...card.querySelectorAll('img, svg')].find(i => i.getBoundingClientRect().height > 0);
      const bottoms = [...card.querySelectorAll('p,h3')].map(e => e.getBoundingClientRect().bottom - r.top);
      return { stripShown: !!strip && getComputedStyle(strip).display !== 'none', badge: !!badgeImg && Math.round(badgeImg.getBoundingClientRect().height), last: Math.round(Math.max(...bottoms)), h: Math.round(r.height) };
    });
    await p11.emulateMedia({ media: 'screen' });
    ok('printed card: logo in the badge, no strip, every line inside the card', !printed.stripShown && printed.badge > 0 && printed.last <= printed.h, JSON.stringify(printed));
    const [dl11] = await Promise.all([p11.waitForEvent('download'), p11.click('#downloadVcfBtn')]);
    const vcf11 = fs.readFileSync(await dl11.path(), 'utf8');
    ok('.vcf carries the logo as a JPEG photo', /\r\nPHOTO;TYPE=JPEG;ENCODING=b:\/9j\//.test(vcf11) && !vcf11.includes('svg') && !vcf11.includes('image/png'), vcf11.slice(vcf11.indexOf('PHOTO'), vcf11.indexOf('PHOTO') + 40));
    // Typeface and side are part of the card's look: Clear goes back to Sans and the front; Undo brings the typeface back.
    await p11.selectOption('#cardFontSelect', 'font-serif');
    await p11.click('#flipCardBtn'); await settled(p11);
    await p11.click('#clearFormBtn');
    const cleared = await p11.evaluate(() => ({ font: document.getElementById('cardFontSelect').value, serif: document.getElementById('cardFront').classList.contains('font-serif'), flip: document.getElementById('card3DFlipper').style.transform, logo: !!document.querySelector('#previewLogoStrip img, #previewLogoStrip svg') }));
    ok('Clear form: Sans typeface, front side up, no logo', cleared.font === 'font-sans' && !cleared.serif && cleared.flip === 'rotateY(0deg)' && !cleared.logo, JSON.stringify(cleared));
    await toastUndo(p11);
    await p11.waitForTimeout(300);
    const undone = await p11.evaluate(() => ({ font: document.getElementById('cardFontSelect').value, back: document.getElementById('cardBack').classList.contains('font-serif'), logo: !!document.querySelector('#previewLogoStrip img, #previewLogoStrip svg') }));
    ok('Undo brings back the typeface and the logo strip', undone.font === 'font-serif' && undone.back && undone.logo, JSON.stringify(undone));
    ok('round 3: no page errors', errors11.length === 0, errors11.join(' | '));
    await ctx11.close();
  }

  // Make it cute (MOD05, raven575 2026-10-21): the "Unknown" tray takes the scan lines nothing claimed (F4, video review #53,
  // both editions); the pigeonhole tabs (F1) and the FILED stamp (F2) are branded only.
  await rerunIfPageCrashed('Fields make it cute (F4 tray)', async () => {
    const ctxU = await browser.newContext();
    const pU = await ctxU.newPage();
    const errorsU = [];
    pU.on('pageerror', e => errorsU.push(e.message));
    await pU.goto(ORIGIN); await pU.waitForTimeout(300);
    const tabs = await pU.$$eval('#fieldsForm .fields-slot:not(.fields-hole)', ts => ts.map(t => t.dataset.slot + (t.getAttribute('aria-hidden') === 'true' ? '' : '!')));
    const stamp = await pU.$('#fieldsDoneBtn .fields-stamp');
    if (EDITION_PLAIN) ok('plain edition: no pigeonhole tabs and no FILED stamp; the button still reads "Everything\'s correct"', tabs.length === 0 && !stamp && (await pU.textContent('#fieldsDoneBtn')).trim() === "Everything's correct", JSON.stringify(tabs));
    else {
      ok('F1: every box group carries a pigeonhole tab, hidden from screen readers (8 kinds, 15 tabs with Pronouns)', tabs.length === 15 && new Set(tabs).size === 8 && tabs.every(t => !t.endsWith('!'))
        && (await pU.textContent('#fieldsForm label:has(#firstName) .field-label')).trim() === 'First name', JSON.stringify(tabs));
      if (SHELVED) ok('0.8 shelf: no FILED stamp; the button still reads "Everything\'s correct"', !stamp && (await pU.textContent('#fieldsDoneBtn')).trim() === "Everything's correct");
      else {
      ok('F2: the FILED stamp sits on the green button, hidden from screen readers, and the label reads as before', (await pU.$eval('#fieldsDoneBtn .fields-stamp', s => s.textContent === 'FILED' && s.getAttribute('aria-hidden') === 'true'))
        && (await pU.$eval('#fieldsDoneBtn', b => b.querySelector('span:not(.fields-stamp)').textContent)) === "Everything's correct");
      await pU.click('#navFields'); await pU.waitForTimeout(600);
      await pU.dispatchEvent('#fieldsDoneBtn', 'pointerdown');
      const pressed = await pU.$eval('#fieldsDoneBtn', b => b.classList.contains('is-stamping') && getComputedStyle(b.querySelector('.fields-stamp')).animationName);
      const pressEnded = await pU.waitForFunction(() => !document.getElementById('fieldsDoneBtn').classList.contains('is-stamping'), null, { timeout: 3000 }).then(() => true, () => false);
      await pU.emulateMedia({ reducedMotion: 'reduce' });
      await pU.dispatchEvent('#fieldsDoneBtn', 'pointerdown');
      const stillUnderReduce = !(await pU.$eval('#fieldsDoneBtn', b => b.classList.contains('is-stamping')));
      await pU.emulateMedia({ reducedMotion: 'no-preference' });
      ok('F2: a press gives one stamp press that ends by itself; under reduce motion nothing moves', pressed === 'fields-stamp' && pressEnded && stillUnderReduce, JSON.stringify({ pressed, pressEnded, stillUnderReduce }));
      }
    }
    ok('F4: the tray is hidden while there is nothing unplaced', await pU.$eval('#fieldsUnknown', t => t.classList.contains('hidden')));
    await pU.setInputFiles('#imageUpload', await renderCardImage(pU)); await pU.waitForTimeout(300);
    await pU.click('#runOcrBtn');
    await readEnds(pU);
    // Two lines set to Ignore in the review step, as a line the reader could not place would be
    const lineIndex = (text) => pU.$$eval('#ocrLines input[id^="ocrLineText"]', (ins, text) => ins.findIndex(i => i.value.includes(text)), text);
    const iTitle = await lineIndex('Director'), iOrg = await lineIndex('Northwind Systems');
    await pU.selectOption(`#ocrLineRole${iTitle}`, 'ignore'); await pU.selectOption(`#ocrLineRole${iOrg}`, 'ignore');
    await proceed(pU);
    const trayLines = () => pU.$$eval('#fieldsUnknownList .fields-unknown-line', ls => ls.map(l => l.textContent));
    const listed = await trayLines();
    ok('F4: the lines nothing claimed wait in the "Unknown: tap to file" tray instead of being dropped', iTitle >= 0 && iOrg >= 0 && await pU.isVisible('#fieldsUnknown')
      && listed.includes('Director of Engineering') && listed.includes('Northwind Systems') && (await pU.inputValue('#jobTitle')) === ''
      && (await pU.textContent('#fieldsUnknownTitle')).trim() === 'Unknown: tap to file', JSON.stringify(listed));
    ok(EDITION_PLAIN ? 'plain edition: the tray has no pigeonhole art' : 'F4: the tray title carries the empty pigeonhole', EDITION_PLAIN ? !(await pU.$('#fieldsUnknown .fields-hole')) : !!(await pU.$('#fieldsUnknown .fields-hole[aria-hidden="true"] svg')));
    const titleLine = pU.locator('#fieldsUnknownList .fields-unknown-line', { hasText: 'Director of Engineering' });
    await pU.waitForFunction(() => !document.getElementById('fieldsForm').classList.contains('is-popping'), null, { timeout: 3000 }).catch(() => {});   // measured at rest, not mid-pop
    await pU.waitForFunction(() => document.getElementById('cardFields').getAnimations({ subtree: true }).length === 0, null, { timeout: 3000 }).catch(() => {});   // nor while the card still grows into view
    const lineBox = await titleLine.boundingBox();
    await titleLine.click();
    ok('F4: tapping a line picks it (pressed, with a dot) and says what to do next', (await titleLine.getAttribute('aria-pressed')) === 'true'
      && (await pU.textContent('#fieldsUnknownHelp')).includes('Now tap the box for "Director of Engineering"') && lineBox.height >= 44, JSON.stringify(lineBox));
    await pU.click('#jobTitle');
    ok('F4: tapping a box files the line there, the card shows it, and the line leaves the tray', (await pU.inputValue('#jobTitle')) === 'Director of Engineering'
      && (await pU.textContent('#previewTitle')) === 'Director of Engineering' && !(await trayLines()).includes('Director of Engineering')
      && (await pU.textContent('#fieldsUnknownHelp')).trim() === 'Filed in Job title.', await pU.textContent('#fieldsUnknownHelp'));
    // Keyboard: pick a line, then Enter in a box files it there (Notes is a text area: a click files into it)
    const orgLine = pU.locator('#fieldsUnknownList .fields-unknown-line', { hasText: 'Northwind Systems' });
    await orgLine.click(); await pU.keyboard.press('Escape');
    ok('F4: Escape puts a picked line back', (await orgLine.getAttribute('aria-pressed')) === 'false');
    await pU.click('#fieldsAddBtn');   // 0.8: Nickname is one of the boxes behind "+ Add a field"
    await orgLine.click(); await pU.focus('#nickname'); await pU.keyboard.press('Enter');
    ok('F4: Enter in a box files the picked line there', (await pU.inputValue('#nickname')) === 'Northwind Systems' && !(await trayLines()).includes('Northwind Systems'));
    await pU.fill('#nickname', '');
    // Leave out: every line still in the tray goes, then the tray hides
    for (const n of await trayLines()) await pU.click(`#fieldsUnknownList [aria-label="Leave out: ${n}"]`);
    ok('F4: Leave out drops a line; an empty tray hides', (await trayLines()).length === 0 && await pU.$eval('#fieldsUnknown', t => t.classList.contains('hidden')));
    // The scan's Undo goes back to the lines and empties the tray; Proceed again refills it
    await pU.click('#reopenScanBtn');
    await proceed(pU);
    ok('F4: proceeding again refills the tray from the lines', (await trayLines()).includes('Northwind Systems'));
    await toastUndo(pU);
    ok('F4: the scan\'s Undo empties the tray', (await trayLines()).length === 0 && await pU.$eval('#fieldsUnknown', t => t.classList.contains('hidden')));
    ok('make it cute: no page errors', errorsU.length === 0, errorsU.join(' | '));
    await ctxU.close();
  });

  // A scan filled into a sample preset replaces the sample as a whole (none of its phones, fax or links are left);
  // Undo brings the sample back, and a second fill replaces it again.
  await rerunIfPageCrashed('sample then scan', async () => {
    const ctxS = await browser.newContext();
    const pS = await ctxS.newPage();
    const errorsS = [];
    pS.on('pageerror', e => errorsS.push(e.message));
    await pS.goto(ORIGIN); await pS.waitForTimeout(300);
    await pS.selectOption('#fakeContactSelect', '4');   // Pidge (plain: Priya Nair): mobile, work and fax numbers
    ok('sample loaded with three phones', (await rows(pS, 'phone')).length === 3 && (await pS.inputValue('#firstName')) === samples()[4][0]);
    await pS.setInputFiles('#imageUpload', await renderCardImage(pS)); await pS.waitForTimeout(300);
    await pS.click('#runOcrBtn');
    await readEnds(pS);
    await proceed(pS);
    const card = async () => ({ first: await pS.inputValue('#firstName'), middle: await pS.inputValue('#middleName'), suffix: await pS.inputValue('#nameSuffix'),
      unit: await pS.inputValue('#unitNumber'), phones: await rows(pS, 'phone'), front: await pS.$$eval('#previewPhones .card-line-value', els => els.map(e => e.textContent).join('|')) });
    const filled = await card();
    ok('scan into a sample: the sample is replaced, nothing of it left', filled.first === 'Maria' && !filled.middle && !filled.suffix && !filled.unit
      && filled.phones.length === 1 && filled.phones[0].value === '+1 (312) 555-0147' && filled.front === '+1 (312) 555-0147', JSON.stringify(filled));
    await toastUndo(pS);
    ok('Undo brings the sample back', (await pS.inputValue('#firstName')) === samples()[4][0] && (await rows(pS, 'phone')).length === 3);
    await pS.click('#reopenScanBtn');
    await proceed(pS);
    const again = await card();
    ok('filling the sample again replaces it again', again.first === 'Maria' && again.phones.length === 1, JSON.stringify(again));
    ok('sample then scan: no page errors', errorsS.length === 0, errorsS.join(' | '));
    await ctxS.close();
  });

  // Settings > Plain look (raven575, 2026-11-03): the Herd build switches to the Plain look and back. Switching starts vCGE
  // fresh; with contacts in memory it asks first. The Plain download keeps its own fixed switch (checked above).
  if (!EDITION_PLAIN) {
    const ctxP = await browser.newContext();
    const pP = await ctxP.newPage();
    const errorsP = [];
    pP.on('pageerror', e => errorsP.push(e.message));
    pP.on('console', m => { if (m.type() === 'error') errorsP.push('console: ' + m.text()); });
    const plainSamples = ['Sample contact', ...SAMPLES_PLAIN.map(([f, l, o]) => `${f} ${l}, ${o}`)].join('|');
    const lookNow = () => pP.evaluate(() => { const sw = document.getElementById('plainToggle'), ask = document.getElementById('plainConfirm');
      return { edition: document.documentElement.dataset.edition || '', look: document.documentElement.dataset.look || '', entry: localStorage.getItem('vcge_settings'),
        nav: [...document.querySelectorAll('.deck-header button[aria-label], .vcge-dock button[aria-label]')].map(b => b.getAttribute('aria-label')).join('|'),
        samples: [...document.querySelectorAll('#fakeContactSelect option')].map(o => o.textContent).join('|'), tagline: !!document.getElementById('welcomeTagline'),
        thanks: (document.getElementById('thankYouText') || {}).textContent || '', on: sw.checked, fixed: sw.hasAttribute('data-fixed'), asking: !ask.classList.contains('hidden') }; });
    const openSettings = async () => { await pP.click('#navSettings'); await pP.waitForSelector('#settingsSheet', { state: 'visible' }); };
    const flipStartsFresh = async (click) => { await Promise.all([pP.waitForNavigation({ timeout: 10000 }), pP.click(click)]); await pP.waitForTimeout(400); };
    await pP.goto(ORIGIN); await pP.waitForTimeout(300);
    const herd = await lookNow();
    ok('Plain look: the Herd build opens in the Herd look, the switch live and off, nothing saved', herd.edition === '' && herd.look === '' && !herd.on && !herd.fixed && !herd.asking
      && herd.entry === null && / \((?:Iris|Glyph)\)/.test(herd.nav) && herd.samples === sampleList() && herd.tagline, JSON.stringify(herd));
    await openSettings();
    await flipStartsFresh('label[for="plainToggle"]');
    const plainOn = await lookNow();
    ok('Plain look on with nothing in memory: no ask, vCGE starts fresh in the Plain look (look=1 saved, no pilot names, the plain samples, no tagline, "Session ended.")',
      plainOn.edition === 'plain' && plainOn.look === 'plain' && plainOn.entry === 'hand=0;cb=0;theme=0;font=0;size=0;wipe=0;look=1' && plainOn.on && !plainOn.fixed
      && !/ \([A-Z][a-z]+\)/.test(plainOn.nav) && plainOn.samples === plainSamples && !plainOn.tagline && plainOn.thanks === 'Session ended.', JSON.stringify(plainOn));
    // A contact in memory: the switch asks first; Keep leaves everything as it was
    await pP.click('#navFields'); await pP.waitForTimeout(500);
    await pP.selectOption('#fakeContactSelect', '2'); await pP.waitForTimeout(400);
    await openSettings();
    await pP.click('label[for="plainToggle"]'); await pP.waitForTimeout(300);
    const asked = await lookNow();
    ok('Plain look off with a contact in memory: it asks "clears your current contacts. Are you sure?" and nothing is saved or restarted yet',
      asked.asking && !asked.on && asked.look === 'plain' && /;look=1$/.test(asked.entry) && /clears your current contacts\. Are you sure\?/.test(await pP.textContent('#plainConfirmText')), JSON.stringify(asked));
    await pP.click('#plainNoBtn'); await pP.waitForTimeout(200);
    const kept = await lookNow();
    ok('Plain look: Keep them puts the switch back on, hides the ask, and stays plain with the contact', !kept.asking && kept.on && kept.look === 'plain' && /;look=1$/.test(kept.entry)
      && await pP.evaluate(() => !!document.getElementById('firstName') && document.getElementById('firstName').value !== ''), JSON.stringify(kept));
    await pP.click('label[for="plainToggle"]'); await pP.waitForTimeout(200);
    await flipStartsFresh('#plainYesBtn');
    const back = await lookNow();
    ok('Plain look: Yes, switch starts vCGE fresh in the Herd look again (look leaves the entry, the pilots are back)', back.edition === '' && back.look === '' && !back.on
      && back.entry === 'hand=0;cb=0;theme=0;font=0;size=0;wipe=0' && / \((?:Iris|Glyph)\)/.test(back.nav) && back.samples === sampleList() && back.tagline, JSON.stringify(back));
    ok('Plain look: no page errors while switching', errorsP.length === 0, errorsP.join(' | '));
    await ctxP.close();
  }

  // Fields card (MOD05, redesign step 7): the "Sample vCGE pilot contact" list, the pop-in on arrival, "Everything's correct"
  {
    const ctxF = await browser.newContext();
    const pF = await ctxF.newPage();
    const errorsF = [];
    pF.on('pageerror', e => errorsF.push(e.message));
    pF.on('console', m => { if (m.type() === 'error') errorsF.push('console: ' + m.text()); });
    await pF.goto(ORIGIN); await pF.waitForTimeout(300);
    const pops = () => pF.$eval('#fieldsForm', f => Number(f.dataset.pops || 0));
    const card = () => pF.evaluate(() => document.documentElement.dataset.card);
    ok(EDITION_PLAIN ? 'plain edition: the list reads "Sample contact" and names each person with their company' : 'fields: the list reads "Sample vCGE pilot contact" and names each pilot with their animal (video review #61)',
      (await pF.$$eval('#fakeContactSelect option', os => os.map(o => o.textContent).join('|'))) === sampleList()
      && (await pF.getAttribute('#fakeContactSelect', 'aria-label')) === samplePrompt()
      && (await pF.$eval('#fakeContactSelect', s => s.value)) === '' && !(await pF.$('#presetButtonsContainer')), await pF.$$eval('#fakeContactSelect option', os => os.map(o => o.textContent).join('|')));
    ok('fields: nothing has popped yet (the Welcome START lands on Capture)', (await pops()) === 0);
    // A header icon is a move of the deck's own: the form pops on arrival (a swipe, below, does not)
    await pF.click('#navFields'); await pF.waitForTimeout(600);
    ok('fields: arriving by the header icon pops the form in', (await pops()) === 1 && (await card()) === 'fields', String(await pops()));
    await pF.evaluate(() => {
      window.__pop = { names: [], steps: null };
      const f = document.getElementById('fieldsForm');
      new MutationObserver(() => { const cs = getComputedStyle(f); if (f.classList.contains('is-popping')) { window.__pop.names.push(cs.animationName); window.__pop.steps = cs.animationTimingFunction; window.__pop.ms = cs.animationDuration; } })
        .observe(f, { attributes: true, attributeFilter: ['class'] });
    });
    await pF.selectOption('#fakeContactSelect', '2');
    await pF.waitForTimeout(500);
    const pop = await pF.evaluate(() => window.__pop);
    ok(SHELVED ? 'fields: choosing a sample fills the form (0.8 shelf: counted as an arrival, no pop animation), offers Undo, and the list reads the prompt again'
      : 'fields: choosing a sample fills the form, pops it in (one animation, 8 steps over 0.32 s), offers Undo, and the list reads the prompt again',
      (await pF.inputValue('#firstName')) === samples()[2][0] && (await pF.inputValue('#organization')) === samples()[2][2] && (await pops()) === 2
      && (SHELVED ? pop.names.length === 0 : pop.names.includes('fields-pop') && pop.steps === 'steps(8)' && pop.ms === '0.32s')
      && await pF.isVisible('#toastAction') && (await pF.$eval('#fakeContactSelect', s => s.value)) === '' && (await card()) === 'fields', JSON.stringify({ pop, pops: await pops(), card: await card() }));
    ok('fields (0.8): the list and the dock\'s "Make the card" are at least 44 px tall; the in-screen button keeps its words and tick for the dock to press but is not shown (one Next, in the dock)', (await pF.$$eval('#fakeContactSelect, #dockNext', els => els.map(e => e.getBoundingClientRect().height))).every(h => h >= 44)
      && (await pF.textContent('#dockNext')).trim() === 'Make the card' && !(await pF.isVisible('#fieldsDoneBtn'))
      && (await pF.$eval('#fieldsDoneBtn', b => b.querySelector(':scope > span:not(.fields-stamp)').textContent)) === "Everything's correct"
      && (await pF.getByRole('button', { name: "Everything's correct", exact: true }).count()) === 0 && !!(await pF.$('#fieldsDoneBtn svg use[href$="#circle-check"]')), JSON.stringify(await pF.$$eval('#fakeContactSelect, #dockNext', els => els.map(e => e.getBoundingClientRect().height))));
    // 0.8 Details layout (Creative's mock-up): groups Name, Work, Reach, Notes; labels above rounded boxes; first and last name side by side
    const look = await pF.evaluate(() => {
      const r = (id) => document.getElementById(id).getBoundingClientRect(), label = document.querySelector('#fieldsForm label:has(#jobTitle) .field-label').getBoundingClientRect();
      const box = document.getElementById('jobTitle'), wide = ['laptop', 'monitor', 'wide'].includes(document.documentElement.dataset.tier);
      const short = wide && innerHeight <= 760;   // a short wide window (a 1366 x 768 laptop) uses 44 px boxes so Details fits
      return { groups: Array.from(document.querySelectorAll('#fieldsForm .fields-col > .fields-group')).filter(h => h.offsetHeight).map(h => h.textContent).join(), radius: getComputedStyle(box).borderTopLeftRadius,
        h: Math.round(r('jobTitle').height), labelAbove: label.bottom <= r('jobTitle').top + 1, pair: Math.abs(r('firstName').top - r('lastName').top) < 1 && r('lastName').left > r('firstName').right,
        // (one column on a phone or tablet; on a laptop or wider the groups sit in columns: Name and Work, then Reach, then
        // Address and Notes, with the sample list and Clear under Work and "+ Add a field" under Notes)
        wideTier: wide, order: wide ? r('firstName').top < r('jobTitle').top && r('jobTitle').top < r('organization').top && r('phoneList').left > r('organization').right && r('notes').left > r('phoneList').right
            : r('firstName').top < r('jobTitle').top && r('jobTitle').top < r('organization').top && r('organization').top < r('phoneList').top && r('phoneList').top < r('notes').top,
        add: r('fieldsAddBtn').top > r('notes').bottom, tools: wide ? r('fakeContactSelect').top > r('organization').bottom && r('clearFormBtn').top > r('organization').bottom
            : r('fakeContactSelect').top > r('fieldsAddBtn').bottom && r('clearFormBtn').top > r('fieldsAddBtn').bottom,
        short, topBar: !document.querySelector('.vcge-bar #fakeContactSelect, .vcge-bar #clearFormBtn, .vcge-head #fakeContactSelect, .vcge-head #clearFormBtn') };
    });
    ok('fields (0.8): grouped Name, Work, Reach, Notes; labels above 16 px rounded boxes; first and last name side by side; "+ Add a field" under Notes; the sample list and Clear form last, off the top',
      look.groups === 'Name,Work,Reach,Notes' && look.radius === (look.short ? '14px' : '16px') && look.h >= (look.short ? 44 : 52) && look.labelAbove && look.pair && look.order && look.add && look.tools && look.topBar, JSON.stringify(look));
    // The class goes on animationend, which a slow phone engine on CI can deliver well after 0.32 s: wait for it (3 s cap)
    const popEnded = await pF.waitForFunction(() => !document.getElementById('fieldsForm').classList.contains('is-popping'), null, { timeout: 3000 }).then(() => true, () => false);
    ok('fields: the pop class is gone once the animation ends', popEnded && !(await pF.$eval('#fieldsForm', f => f.classList.contains('is-popping'))));
    // A swipe is not a move of the deck's own: the form was in view the whole way, so it does not pop
    await pF.evaluate(() => document.getElementById('cardRead').scrollIntoView({ inline: 'center', block: 'nearest' })); await pF.waitForTimeout(400);
    await pF.evaluate(() => document.getElementById('cardFields').scrollIntoView({ inline: 'center', block: 'nearest' })); await pF.waitForTimeout(400);
    ok('fields: arriving by a swipe does not pop (no flash of a form that was already in view)', (await pops()) === 2 && (await card()) === 'fields', String(await pops()) + ' ' + (await card()));
    // "Everything's correct": the details go on to the 3D Card (the padlock hand-off follows the deck's signal)
    // 0.8: Next is always the dock's "Make the card", below the screen (never scrolled away); no trash on the card (it moved into the Vault sheet)
    const footSides = () => pF.evaluate(() => { const c = document.getElementById('cardFields').getBoundingClientRect(), t = document.querySelector('#cardFields .vcge-trash'), b = document.getElementById('dockNext').getBoundingClientRect();
      const side = (r) => (r.left + r.width / 2 > c.left + c.width / 2 ? 'right' : 'left'); return { trash: t ? side(t.getBoundingClientRect()) : 'none', ok: side(b), okBottom: b.top >= c.bottom - 1 && b.bottom <= window.innerHeight + 1, label: document.getElementById('dockNext').textContent.trim() }; });
    const sidesRight = await footSides();
    await pF.click('#dockNext'); await pF.waitForTimeout(700);
    ok('fields (0.8): "Make the card" sits in the dock under the screen, lower right (no trash on the card: it moved into the Vault sheet), and moves on to the 3D Card with the details on it',
      sidesRight.ok === 'right' && sidesRight.trash === 'none' && sidesRight.okBottom && sidesRight.label === 'Make the card' && (await card()) === 'card' && (await pF.textContent('#previewFullName')) === `${samples()[2][0]} ${samples()[2][1]}` && (SHELVED ? !(await pF.isVisible('#vaultHandoff[data-playing]')) : await pF.isVisible('#vaultHandoff[data-playing]').catch(() => true)),
      JSON.stringify({ sidesRight, card: await card() }));
    await pF.click('#navSettings'); await setHand(pF, true); await pF.keyboard.press('Escape'); await pF.waitForTimeout(200);
    await pF.click('#navFields'); await pF.waitForTimeout(600);
    const sidesLeft = await footSides();
    ok('fields (0.8): left hand leaves no trash on the card, and Next stays the dock\'s "Make the card" under the screen', sidesLeft.trash === 'none' && sidesLeft.okBottom && sidesLeft.label === 'Make the card', JSON.stringify(sidesLeft));
    await pF.click('#navSettings'); await setHand(pF, false); await pF.click('#cbToggle'); await pF.keyboard.press('Escape'); await pF.waitForTimeout(200);
    // (the dock's colour eases into the colour-blind blue: the check reads it once it has landed, CI iPhone 11-02)
    await pF.waitForFunction(() => getComputedStyle(document.getElementById('dockNext')).backgroundColor === 'rgb(37, 99, 235)' && !document.querySelector('.vcge-sheet.is-closing'), null, { timeout: 3000 }).catch(() => {});
    ok('fields (0.8): colour-blind mode leaves no green "Everything\'s correct" on the screen; the dock\'s "Make the card" is the one Next, ready to press and blue', !(await pF.isVisible('#fieldsDoneBtn')) && await pF.isVisible('#dockNext') && !(await pF.$eval('#dockNext', b => b.disabled))
      && (await pF.textContent('#dockNext')).trim() === 'Make the card' && (await pF.$eval('#dockNext', b => getComputedStyle(b).backgroundColor)) === 'rgb(37, 99, 235)',
      await pF.evaluate(() => { const n = document.getElementById('dockNext'), d = document.getElementById('fieldsDoneBtn'); return JSON.stringify({ cb: document.documentElement.dataset.cb, card: document.documentElement.dataset.card, done: !!d && d.getClientRects().length > 0, next: n && [n.textContent.trim(), n.disabled, getComputedStyle(n).backgroundColor, n.getClientRects().length > 0], sheet: [...document.querySelectorAll('.vcge-sheet:not(.hidden)')].map(x => x.id + ' ' + x.className) }); }));
    await pF.click('#navSettings'); await pF.click('#cbToggle'); await pF.keyboard.press('Escape');
    // Reduce motion: the arrival counts, nothing moves
    await pF.emulateMedia({ reducedMotion: 'reduce' });
    const before = await pops();
    await pF.selectOption('#fakeContactSelect', '0'); await pF.waitForTimeout(300);
    ok('fields: under reduce motion a sample is simply there (no pop class), the arrival still counted', (await pops()) === before + 1 && !(await pF.$eval('#fieldsForm', f => f.classList.contains('is-popping'))) && (await pF.inputValue('#firstName')) === samples()[0][0], String(await pops()));
    // Phone style (video review #71): the format list and the +1 switch restyle every number on the card at once,
    // and a number typed afterwards follows the style. Memory only: nothing about it is saved.
    await pF.emulateMedia({ reducedMotion: 'no-preference' });
    ok('fields: the phone style list offers the three styles raven575 named, +1 on by default', (await pF.$$eval('#phoneFormatSelect option', os => os.map(o => o.textContent).join('|'))) === '(616) 555-0140|616.555.0140|6165550140'
      && (await pF.$eval('#phoneCountryCode', c => c.checked)) && (await pF.inputValue('#phoneValue0')) === '+1 (202) 555-0101', await pF.inputValue('#phoneValue0'));
    await pF.selectOption('#phoneFormatSelect', 'dots');
    ok('fields: choosing dots restyles every number', JSON.stringify((await rows(pF, 'phone')).map(r => r.value)) === JSON.stringify(['+1 202.555.0101', '+1 202.555.0111']), JSON.stringify(await rows(pF, 'phone')));
    await pF.click('#phoneCountryCode');
    ok('fields: turning +1 off drops the country code from every number, and the card shows the same', JSON.stringify((await rows(pF, 'phone')).map(r => r.value)) === JSON.stringify(['202.555.0101', '202.555.0111'])
      && (await pF.textContent('#previewPhones')).includes('202.555.0101'), JSON.stringify(await rows(pF, 'phone')));
    await pF.click('#addPhoneBtn'); await pF.fill('#phoneValue2', '(616) 555 0199'); await pF.press('#phoneValue2', 'Tab');
    ok('fields: a number typed afterwards follows the style', (await pF.inputValue('#phoneValue2')) === '616.555.0199', await pF.inputValue('#phoneValue2'));
    await pF.selectOption('#phoneFormatSelect', 'paren'); await pF.click('#phoneCountryCode');
    ok('fields: back to the first style, the numbers read as before', (await pF.inputValue('#phoneValue0')) === '+1 (202) 555-0101' && (await pF.inputValue('#phoneValue2')) === '+1 (616) 555-0199');
    ok('fields: the phone style is not saved anywhere', !(await pF.evaluate(() => JSON.stringify(Object.assign({}, localStorage)))).includes('dots'));
    // Reddit is a website type; a pasted Facebook profile link is typed as Facebook (video review #66)
    await pF.click('#addWebsiteBtn');
    const lastSite = (await rows(pF, 'website')).length - 1;
    ok('fields: Reddit is offered as a website type', (await pF.$$eval(`#websiteType${lastSite} option`, os => os.map(o => o.textContent))).includes('Reddit'));
    await pF.fill(`#websiteValue${lastSite}`, 'https://www.facebook.com/profile.php?id=100012345'); await pF.press(`#websiteValue${lastSite}`, 'Tab');
    ok('fields: a pasted Facebook profile link is typed Facebook', (await pF.inputValue(`#websiteType${lastSite}`)) === 'facebook');
    // Categories box (raven575, 2026-10-18): typed by the person, carried in the .vcf and the QR, wiped with the card
    await pF.fill('#categories', 'Client, Plumber, client');
    await pF.waitForTimeout(200);
    const catVcf = process.env.SERVE_DIR ? '' : await pF.evaluate(async () => (await import('/src/modules/mod08-egress/egressController.js')).egressController.currentVCard);
    const catQr = await decodeQr(pF);
    ok('fields: there is a Categories box under Notes with a hint', await pF.isVisible('#categories') && (await pF.textContent('#categoriesHint')).includes('commas'));
    ok('fields: the categories go into the .vcf and the QR as one CATEGORIES line, repeats dropped', /CATEGORIES:Client,Plumber\r?\n/.test(catQr || '') && (process.env.SERVE_DIR || /CATEGORIES:Client,Plumber\r\n/.test(catVcf)), String(catQr).slice(-160));
    await pF.click('#clearFormBtn');
    ok('fields: Clear form empties the Categories box', (await pF.inputValue('#categories')) === '');
    ok('fields: no page errors', errorsF.length === 0, errorsF.join(' | '));
    await ctxF.close();
  }

  // Video review #62: on an iPad in portrait the Fields card's green button and trash are on the screen, below a
  // long form, with the timer strip showing. iOS sizes 100vh to the page with the browser bars tucked away, so the
  // page's height must come from 100dvh (checked in the stylesheet: desktop Chromium has no such gap to measure).
  {
    const ctxN = await browser.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true });
    const pN = await ctxN.newPage();
    await pN.goto(ORIGIN); await pN.waitForTimeout(300);
    await pN.click('#navFields'); await pN.waitForTimeout(600);
    await pN.selectOption('#fakeContactSelect', '3'); await pN.click('#notes');
    await pN.waitForFunction(() => !document.getElementById('vaultTimerStrip').classList.contains('hidden'), null, { timeout: 3000 });
    const inView = await pN.evaluate(() => {
      const h = window.innerHeight, r = (sel) => document.querySelector(sel).getBoundingClientRect();
      return { h, strip: !document.getElementById('vaultTimerStrip').classList.contains('hidden'), ok: r('#dockNext').bottom, trash: r('#navVault').bottom, trashTop: r('#navVault').top, deck: r('#deck').bottom, scrolls: document.querySelector('#cardFields .deck-card-body').scrollHeight > document.querySelector('#cardFields .deck-card-body').clientHeight };
    });
    ok('#62: iPad portrait, long form: the dock\'s "Make the card" and the way to the wipe (the Vault pill; the trash moved into the Vault sheet) are on the screen', inView.strip && inView.scrolls && inView.ok <= inView.h && inView.trash <= inView.h && inView.trashTop >= 0 && inView.deck <= inView.h + 0.5, JSON.stringify(inView));
    const heightRule = await pN.evaluate(() => [...document.styleSheets].flatMap(sh => { try { return [...sh.cssRules]; } catch (e) { return []; } })
      .filter(r => r.selectorText === 'body.h-screen').map(r => r.style.height).join());
    ok('#62: the page height is the height in view (100dvh), not 100vh', heightRule === '100dvh' && (await pN.evaluate(() => Math.round(document.body.getBoundingClientRect().height) === window.innerHeight)), heightRule);
    await pN.click('#dockNext'); await pN.waitForTimeout(700);
    ok('#62: the button is tappable there and moves on to the 3D Card', (await pN.evaluate(() => document.documentElement.dataset.card)) === 'card');
    await ctxN.close();
  }

  // Tester feedback round 1: Undo after a sample / clear / scan fill, reopen the last scan, readable SMS and email, one-page print
  await rerunIfPageCrashed('tester round 1', async () => {
    const ctx9 = await newContext();
    const p9 = await ctx9.newPage();
    const errors9 = [];
    p9.on('pageerror', e => errors9.push(e.message));
    p9.on('console', m => { if (m.type() === 'error') errors9.push('console: ' + m.text()); });
    await p9.goto(ORIGIN); await p9.waitForTimeout(300);
    await p9.fill('#firstName', 'Typed'); await p9.fill('#emailValue0', 'typed@example.com');
    await p9.selectOption('#fakeContactSelect', '0');
    ok('sample preset replaces the form and offers Undo', (await p9.inputValue('#firstName')) !== 'Typed' && await p9.isVisible('#toastAction') && (await p9.textContent('#toastAction')).trim() === 'Undo');
    await toastUndo(p9);
    ok('Undo brings the typed card back', (await p9.inputValue('#firstName')) === 'Typed' && (await p9.inputValue('#emailValue0')) === 'typed@example.com' && (await p9.textContent('#toastMessage')).includes('Undone'));
    await p9.click('#clearFormBtn');
    ok('Clear form empties the form, with Undo', (await p9.inputValue('#firstName')) === '' && await p9.isVisible('#toastAction'));
    await toastUndo(p9);
    ok('Undo after Clear form restores it', (await p9.inputValue('#firstName')) === 'Typed');

    // Scan, fill, then reopen the last scan without new OCR
    ok('no "Reopen last scan" before a scan', !(await p9.isVisible('#reopenScanBtn')));
    await p9.setInputFiles('#imageUpload', await renderCardImage(p9)); await p9.waitForTimeout(300);
    await p9.click('#runOcrBtn');
    await readEnds(p9);
    await proceed(p9);
    ok('Fill form offers Undo and "Reopen last scan"', (await p9.inputValue('#firstName')) === 'Maria' && await p9.isVisible('#toastAction') && await onScreen(p9, '#reopenScanBtn'));
    await toastUndo(p9); await p9.waitForTimeout(600);
    ok('Undo after Fill form restores the card from before the scan', (await p9.inputValue('#firstName')) === 'Typed');
    // Video review #59, #60: Undo never ends on an empty form: it reopens the scan's lines on the Read card, as edited
    ok('Undo after Fill form reopens the lines on the Read card, nothing lost, no new OCR', (await p9.evaluate(() => document.documentElement.dataset.card)) === 'read' && await p9.isVisible('#ocrStepText')
      && (await p9.$$('#ocrLines select')).length >= 8 && (await p9.textContent('#ocrSummary')).includes('maria.gonzalez@northwind.com') && (await p9.textContent('#toastMessage')).includes('Back to the lines'), await p9.textContent('#toastMessage'));
    await proceed(p9);
    ok('...and Proceed fills the form again from those lines', (await p9.inputValue('#firstName')) === 'Maria');
    await p9.click('#reopenScanBtn');
    ok('Reopen last scan shows the review step again (no OCR run)', await p9.isVisible('#ocrStepText') && (await p9.$$('#ocrLines select')).length >= 8 && (await p9.textContent('#ocrSummary')).includes('maria.gonzalez@northwind.com'));
    await proceed(p9);
    ok('reopened scan fills the form again', (await p9.inputValue('#firstName')) === 'Maria' && (await rowValue(p9, 'email', 'work')) === 'maria.gonzalez@northwind.com');

    // SMS and email carry a readable summary (source tree only: the module instance is imported directly)
    if (!process.env.SERVE_DIR) {
      const urls = await p9.evaluate(async () => {
        const { egressController } = await import('/src/modules/mod08-egress/egressController.js');
        const sent = [];
        egressController.navigate = (url) => sent.push(url);
        await egressController.triggerSmsShare();
        await egressController.triggerEmailShare();
        return sent.map(u => decodeURIComponent(u));
      });
      const sms = urls[0] || '', mail = urls[1] || '';
      ok('SMS carries every detail as readable lines', sms.startsWith('sms:?body=Maria Gonzalez\nDirector of Engineering\nNorthwind Systems\nWork phone:  +1 (312) 555-0147\nWork email:  maria.gonzalez@northwind.com\nWork website:  https://northwind.com\nWork address:  233 South Wacker Drive, Chicago, IL 60606, United States'), JSON.stringify(sms));
      ok('email: readable summary plus the vCard text', mail.startsWith('mailto:?subject=Contact: Maria Gonzalez&body=Maria Gonzalez\n') && mail.includes('save the text below as a .vcf file') && mail.includes('BEGIN:VCARD'), JSON.stringify(mail.slice(0, 160)));
    }

    // raven575's phone run (2026-11-16, item 14): Email and Text ask "Attach the .vcf file" or "Inline text"
    await p9.click('#emailBtn');
    const sendWeb = await p9.evaluate(() => ({ open: !document.getElementById('sendChoiceSheet').classList.contains('hidden'), title: document.getElementById('sendChoiceTitle').textContent,
      fileOff: document.getElementById('sendFileBtn').disabled, note: !document.getElementById('sendFileNote').classList.contains('hidden'),
      canFiles: !!(navigator.canShare && navigator.canShare({ files: [new File(['x'], 'a.vcf', { type: 'text/vcard' })] })),
      tall: ['sendFileBtn', 'sendTextBtn'].every(id => document.getElementById(id).getBoundingClientRect().height >= 48) }));
    ok('Airlock: Email asks first: Attach the .vcf file or Inline text, big buttons; the file is greyed with the reason where the browser cannot attach files', sendWeb.open && sendWeb.title === 'Email' && sendWeb.tall
      && sendWeb.fileOff === !sendWeb.canFiles && sendWeb.note === !sendWeb.canFiles, JSON.stringify(sendWeb));
    await p9.click('#sendCancelBtn');
    // The Android app can always attach: the choice reaches the phone's mail or messaging app (a stand-in bridge records it)
    await p9.evaluate(() => { window.__sent = []; window.vcgeAndroid = {
      email: (subject, body) => { window.__sent.push(['email', subject, body.includes('BEGIN:VCARD')]); return true; },
      sms: (body) => { window.__sent.push(['sms', body.includes('BEGIN:VCARD')]); return true; },
      emailFile: (vcard, name, subject, body) => { window.__sent.push(['emailFile', name, vcard.startsWith('BEGIN:VCARD'), body.includes('BEGIN:VCARD')]); return true; },
      smsFile: (vcard, name, body) => { window.__sent.push(['smsFile', name, vcard.startsWith('BEGIN:VCARD'), body.includes('BEGIN:VCARD')]); return true; } }; });
    await p9.click('#smsBtn');
    const smsSheet = await p9.evaluate(() => ({ title: document.getElementById('sendChoiceTitle').textContent, fileOff: document.getElementById('sendFileBtn').disabled, focus: document.activeElement && document.activeElement.id }));
    await p9.click('#sendFileBtn');
    await p9.click('#emailBtn'); await p9.click('#sendTextBtn');
    await p9.click('#emailBtn'); await p9.click('#sendFileBtn');
    const sentAll = await p9.evaluate(() => { const s = window.__sent; delete window.vcgeAndroid; return s; });
    ok('Airlock: Text message with the file sends "Maria Gonzalez.vcf"; Email inline sends the text; Email with the file sends the .vcf and readable details', smsSheet.title === 'Text message' && !smsSheet.fileOff && smsSheet.focus === 'sendFileBtn'
      && JSON.stringify(sentAll) === JSON.stringify([['smsFile', 'Maria Gonzalez.vcf', true, false], ['email', 'Contact: Maria Gonzalez', true], ['emailFile', 'Maria Gonzalez.vcf', true, false]]), JSON.stringify({ smsSheet, sentAll }));

    // Print / Save as PDF (step 10): Themed or Black & White, then one 6 x 3.5 in page with the front at business-card size and the QR beside it
    await stubPrint(p9);
    await p9.click('#printCardBtn');
    ok('Print / PDF asks only Themed or Black & White', await p9.isVisible('#printChoiceSheet') && await p9.isVisible('#printThemedBtn') && await p9.isVisible('#printBwBtn') && (await p9.evaluate(() => document.activeElement && document.activeElement.id)) === 'printThemedBtn');
    await p9.keyboard.press('Escape');
    ok('Esc cancels the print choice (a sheet: a swipe would too) and nothing is printed', !(await p9.isVisible('#printChoiceSheet')) && (await p9.evaluate(() => document.getElementById('printSheet').children.length)) === 0);
    const themedPrint = await printWith(p9, '#printThemedBtn');
    ok('Airlock: the print dialog opens only once the QR picture is decoded (no blank square in the PDF)', themedPrint.qr && themedPrint.decoded, JSON.stringify(themedPrint));
    // The old falcon drawing is gone (raven575 2026-11-11: only Creative's new pilot drawings); flyFalcon finds nothing to fly
    const printFalcon = await p9.evaluate(() => ({ toast: document.getElementById('toastMessage').textContent, hidden: !document.getElementById('toastFalcon') || document.getElementById('toastFalcon').classList.contains('hidden') }));
    ok(SHELVED ? 'Airlock E2: after a print the toast says so (0.8 shelf: no falcon)' : 'Airlock E2: after a print the toast says so and the falcon is on it', printFalcon.toast === 'Sent to the print dialog.' && printFalcon.hidden === SHELVED, JSON.stringify(printFalcon));
    const sheet = await p9.evaluate(() => {
      const card = document.querySelector('#printSheet .print-card'), flipper = document.getElementById('card3DFlipper');
      return { cards: document.querySelectorAll('#printSheet .print-card').length, qr: !!document.querySelector('#printSheet .print-qr img'), ids: document.querySelectorAll('#printSheet [id]').length,
        text: document.getElementById('printSheet').textContent, themed: card.classList.contains('print-themed'),
        vars: ['--card-bg', '--card-ink', '--card-accent'].map(v => card.style.getPropertyValue(v) === flipper.style.getPropertyValue(v) && card.style.getPropertyValue(v) !== ''), theme: card.dataset.theme === flipper.dataset.theme };
    });
    ok('print sheet holds the front and the QR beside it (no duplicate ids)', sheet.cards === 1 && sheet.qr && sheet.ids === 0 && sheet.text.includes('Maria Gonzalez'), JSON.stringify(sheet));
    ok('themed print copy carries the card\'s theme variables and theme name itself', sheet.themed && sheet.vars.every(Boolean) && sheet.theme, JSON.stringify(sheet));
    await p9.emulateMedia({ media: 'print' });
    const size = await p9.evaluate(() => {
      const c = document.querySelector('#printSheet .print-card'), q = document.querySelector('#printSheet .print-qr img'), r = c.getBoundingClientRect(), qr = q.getBoundingClientRect();
      const leaves = [...c.querySelectorAll('*')].filter(e => !e.children.length && e.textContent.trim() && e.getBoundingClientRect().height > 0);
      const cut = leaves.filter(e => { const b = e.getBoundingClientRect(); return b.bottom > r.bottom + 0.5 || b.right > r.right + 0.5; }).map(e => e.textContent.trim());
      return { cut, card: [Math.round(r.width), Math.round(r.height)], qr: [Math.round(qr.width), Math.round(qr.height)], qrRight: qr.left > r.right, bg: getComputedStyle(c).backgroundColor, ink: getComputedStyle(c).color, cardBg: getComputedStyle(document.getElementById('cardFront')).backgroundColor };
    });
    ok('printed card is 3.5 in wide and at least 2 in tall, with the QR to its right at the default 3.5 cm', size.card[0] === 336 && size.card[1] >= 192 && size.qr[0] === 132 && size.qr[1] === 132 && size.qrRight, JSON.stringify(size));
    ok('printed card cuts nothing off: every line sits inside the card (raven575 2026-10-18)', size.cut.length === 0, JSON.stringify(size.cut));
    ok('themed print keeps the card\'s own colours', size.bg === size.cardBg && size.bg !== 'rgb(255, 255, 255)', JSON.stringify(size));
    // raven575 2026-11-11 (CRTV-0061): the PDF came out flat; the Themed print keeps the texture, its strength and blur, and the light
    const finish = await p9.evaluate(() => {
      const c = document.querySelector('#printSheet .print-card'), f = document.getElementById('card3DFlipper'), b = getComputedStyle(c, '::before');
      return { finish: c.dataset.finish, card: f.dataset.finish, a: [c.style.getPropertyValue('--finish-a'), f.style.getPropertyValue('--finish-a')], blur: [c.style.getPropertyValue('--finish-blur'), f.style.getPropertyValue('--finish-blur')],
        display: b.display, image: b.backgroundImage.slice(0, 22), opacity: b.opacity, filter: b.filter, blend: b.mixBlendMode, light: getComputedStyle(c).backgroundImage.startsWith('radial-gradient') };
    });
    ok('Airlock: Themed print keeps the card\'s finish (Paper grain at its strength and blur, the soft light), not a flat colour', finish.finish === finish.card && finish.finish === 'paper' && finish.a[0] === finish.a[1] && finish.blur[0] === finish.blur[1]
      && finish.display !== 'none' && finish.image.startsWith('url("data:image/svg') && finish.opacity === finish.a[1] && finish.filter === `blur(${finish.blur[1]})` && finish.blend === 'overlay' && finish.light, JSON.stringify(finish));
    // Chrome's print preview sized the one-screen-tall body to the window, so a short card printed 4 sheets (raven575 2026-10-21)
    const printBody = await p9.evaluate(() => ({ body: document.body.getBoundingClientRect().height, sheet: document.getElementById('printSheet').getBoundingClientRect().height, view: innerHeight }));
    ok('in print the page is only as tall as the print sheet, not the window (no blank sheets after the card)', Math.abs(printBody.body - printBody.sheet) < 1 && printBody.body < printBody.view, JSON.stringify(printBody));
    await p9.emulateMedia({ media: null });
    if (ENGINE !== 'chromium') notRunHere('print is one 6 x 3.5 in page (no blank pages)', 'saving a page as PDF exists only in Chromium');
    else {
      const pdf = (await p9.pdf({ preferCSSPageSize: true, printBackground: true })).toString('latin1');
      const pages = (pdf.match(/\/Type\s*\/Page[^s]/g) || []).length;
      const box = /\/MediaBox\s*\[\s*0\s+0\s+(\d+)\s+(\d+)\s*\]/.exec(pdf);
      ok('print is one 6 x 3.5 in page (no blank pages) and the card is still on the sheet', pages === 1 && box && box[1] === '432' && box[2] === '252' && (await p9.evaluate(() => document.getElementById('printSheet').children.length)) === 2, `${pages} pages, box ${box && box.slice(1)}`);
    }
    await p9.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    ok('print copies stay until the next print (afterprint can fire before the PDF is drawn)', (await p9.evaluate(() => document.getElementById('printSheet').children.length)) === 2);
    await printWith(p9, '#printBwBtn');
    await p9.emulateMedia({ media: 'print' });
    const bw = await p9.evaluate(() => {
      const c = document.querySelector('#printSheet .print-card'), q = document.querySelector('#printSheet .print-qr img');
      return { bg: getComputedStyle(c).backgroundColor, ink: getComputedStyle(c).color, bw: c.classList.contains('print-bw'), src: q.src.slice(0, 21), texture: getComputedStyle(c, '::before').display };
    });
    await p9.emulateMedia({ media: null });
    ok('Black & White print: white card, dark ink, a PNG QR, no texture', bw.bw && bw.bg === 'rgb(255, 255, 255)' && bw.ink === 'rgb(15, 23, 42)' && bw.src === 'data:image/png;base64' && bw.texture === 'none', JSON.stringify(bw));
    // The B&W QR on the sheet is black on white; the themed one above was tinted
    const qrColours = await p9.evaluate(async () => {
      const img = document.querySelector('#printSheet .print-qr img'); await img.decode();
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0); const d = x.getImageData(0, 0, c.width, c.height).data;
      const seen = new Set(); for (let i = 0; i < d.length; i += 4) seen.add(`${d[i]},${d[i + 1]},${d[i + 2]}`); return [...seen];
    });
    ok('Black & White QR is pure black on pure white', qrColours.length === 2 && qrColours.includes('0,0,0') && qrColours.includes('255,255,255'), JSON.stringify(qrColours));
    // A card taller than 2 in (here: larger text) grows instead of clipping, and the page grows with it: still one page
    await p9.evaluate(() => { document.documentElement.style.fontSize = '24px'; });
    ok('Airlock: the Black & White print waits for its QR picture too', (await printWith(p9, '#printBwBtn')).decoded);
    await p9.emulateMedia({ media: 'print' });
    const tall = await p9.evaluate(() => {
      const c = document.querySelector('#printSheet .print-card'), r = c.getBoundingClientRect();
      const cut = [...c.querySelectorAll('*')].filter(e => !e.children.length && e.textContent.trim() && e.getBoundingClientRect().height > 0)
        .filter(e => e.getBoundingClientRect().bottom > r.bottom + 0.5).map(e => e.textContent.trim());
      return { h: Math.round(r.height), sheet: Math.round(document.getElementById('printSheet').getBoundingClientRect().height), cut };
    });
    await p9.emulateMedia({ media: null });
    // The page is as tall as the card needs (sheet plus 0.3 in margins): the controller sets it in every browser
    const setIn = await p9.evaluate(() => Number((/size:\s*6in\s+([\d.]+)in/.exec(document.adoptedStyleSheets.map(sh => [...sh.cssRules].map(r => r.cssText).join(' ')).join(' ')) || [])[1]));
    ok('a tall card grows (nothing cut) and the page is set tall enough to hold it', tall.h > 192 && tall.cut.length === 0 && setIn >= tall.sheet / 96 + 0.6 - 0.01, `${JSON.stringify(tall)} set ${setIn} in`);
    if (ENGINE !== 'chromium') notRunHere('the tall card prints as one taller page, then a normal card on 6 x 3.5 in again', 'saving a page as PDF exists only in Chromium');
    else {
      const tallPdf = (await p9.pdf({ preferCSSPageSize: true, printBackground: true })).toString('latin1');
      const tallPages = (tallPdf.match(/\/Type\s*\/Page[^s]/g) || []).length;
      const tallBox = /\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(tallPdf);
      const boxIn = tallBox ? Number(tallBox[2]) / 72 : 0;
      ok('the tall card prints as one 6 in wide page of the height the controller set', tallPages === 1 && tallBox && tallBox[1] === '432' && Math.abs(boxIn - setIn) < 0.01, `${tallPages} pages, box ${tallBox && tallBox.slice(1)}, set ${setIn} in`);
    }
    await p9.evaluate(() => { document.documentElement.style.fontSize = ''; });
    await printWith(p9, '#printBwBtn');
    if (ENGINE === 'chromium') {
      const backPdf = (await p9.pdf({ preferCSSPageSize: true, printBackground: true })).toString('latin1');
      ok('a normal card prints on the 6 x 3.5 in page again', (/\/MediaBox\s*\[\s*0\s+0\s+(\d+)\s+(\d+)/.exec(backPdf) || []).slice(1).join() === '432,252');
    }
    // raven575 2026-11-10: the PDF's QR uses the look and size picked under Save QR image (Checkers' styles), as the PNG does
    const pick9 = async (id, value) => { await p9.click(`#${id} + .vcge-pick .vcge-pick-btn`); await p9.click(`#${id} + .vcge-pick [role="option"][data-value="${value}"]`); return (await p9.inputValue('#' + id)) === value; };
    await p9.evaluate(() => { document.documentElement.style.fontSize = ''; });
    await p9.click('#exportQrBtn'); await p9.waitForSelector('#exportQrSheet', { state: 'visible' });
    const looked = await pick9('qrColourSelect', 'cream-navy') && await pick9('qrDotsSelect', 'round') && await pick9('qrPrintSizeSelect', '5');
    await p9.keyboard.press('Escape');
    const printedQr = () => p9.evaluate(() => {
      const img = document.querySelector('#printSheet .print-qr img'), c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0); const d = x.getImageData(0, 0, c.width, c.height).data, seen = new Set();
      for (let i = 0; i < d.length; i += 4) seen.add(`${d[i]},${d[i + 1]},${d[i + 2]}`);
      return { colours: [...seen], css: getComputedStyle(document.getElementById('printSheet')).getPropertyValue('--print-qr-size').trim() };
    });
    const lookPrint = await printWith(p9, '#printThemedBtn');
    const lookQr = await printedQr();
    await p9.emulateMedia({ media: 'print' });
    const lookBox = await p9.evaluate(() => { const q = document.querySelector('#printSheet .print-qr img').getBoundingClientRect(), c = document.querySelector('#printSheet .print-card').getBoundingClientRect(); return { qr: Math.round(q.width), right: q.left > c.right }; });
    await p9.emulateMedia({ media: null });
    ok('Airlock: Themed print uses the Save QR image look (Cream & Navy, not black) at its print size (5 cm)', looked && lookPrint.decoded && !lookQr.colours.includes('0,0,0') && !lookQr.colours.includes('255,255,255') && lookQr.css === '5cm' && lookBox.qr === 189 && lookBox.right, JSON.stringify({ looked, lookQr: { n: lookQr.colours.length, css: lookQr.css }, lookBox }));
    if (ENGINE === 'chromium') {
      const pdf5 = await p9.pdf({ preferCSSPageSize: true, printBackground: true });
      const box5 = pdf5.toString('latin1').match(/\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/);
      const pages5 = (pdf5.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
      ok('Airlock: a 5 cm QR widens the page (6.37 in) and it is still one page', pages5 === 1 && box5 && Math.abs(Number(box5[1]) - 6.37 * 72) < 1, `${pages5} pages, box ${box5 && box5.slice(1)}`);
    }
    await printWith(p9, '#printBwBtn');
    const bwLook = await printedQr();
    ok('Airlock: Black & White print keeps the look\'s size but prints pure black on white', bwLook.colours.includes('0,0,0') && bwLook.colours.includes('255,255,255') && bwLook.css === '5cm', JSON.stringify({ n: bwLook.colours.length, css: bwLook.css }));
    // PDF name (raven575 2026-10-18): opt-in each print. Unticked, the title (and so the PDF name) stays the app's;
    // ticked, the title is the contact's file name only until printing ends or the next tap
    const appTitle = await p9.title();
    const printsBefore = await p9.evaluate(() => window.__prints.length);
    const printed9 = (n) => p9.waitForFunction(k => window.__prints.length >= k, printsBefore + n, { timeout: 5000 });
    await p9.click('#printCardBtn');
    const boxOff = await p9.isChecked('#printNameFile');
    await p9.click('#printBwBtn'); await printed9(1);
    ok('PDF name: the "Name the PDF after the contact" box starts unticked, and unticked the title stays the app\'s', !boxOff && (await p9.title()) === appTitle && appTitle === 'vCard Generator Engine (vCGE)', appTitle);
    await p9.click('#printCardBtn'); await p9.check('#printNameFile'); await p9.click('#printBwBtn'); await printed9(2);
    const named = await p9.title();
    await p9.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    ok('PDF name: ticked, the title is the contact\'s file name while printing, then goes back on afterprint', named === 'Maria Gonzalez' && (await p9.title()) === appTitle, `${named} / ${await p9.title()}`);
    await p9.click('#printCardBtn');
    const boxAgain = await p9.isChecked('#printNameFile');
    await p9.check('#printNameFile'); await p9.click('#printThemedBtn'); await printed9(3);
    const namedAgain = await p9.title();
    await p9.mouse.click(5, 5);
    ok('PDF name: the box is unticked again on the next print, and a tap also puts the title back', !boxAgain && namedAgain === 'Maria Gonzalez' && (await p9.title()) === appTitle, `${boxAgain} ${namedAgain} / ${await p9.title()}`);
    // What goes on the page (raven575, 2026-11-15, decision card): Card and QR (default), Card only, or QR only
    const sheetNow = () => p9.evaluate(() => ({ cards: document.querySelectorAll('#printSheet .print-card').length, qr: document.querySelectorAll('#printSheet .print-qr img').length,
      name: (document.querySelector('#printSheet .print-qr') || { textContent: '' }).textContent, content: document.getElementById('printSheet').dataset.content }));
    await p9.click('#printCardBtn');
    const startsBoth = await p9.isChecked('input[name="printContent"][value="both"]');
    await p9.click('label:has(input[name="printContent"][value="card"])'); await p9.click('#printThemedBtn'); await printed9(4);
    const cardOnly = await sheetNow();
    ok('Print / PDF: "On the page" starts at Card and QR; Card only prints the card with no QR', startsBoth && cardOnly.cards === 1 && cardOnly.qr === 0 && cardOnly.content === 'card', JSON.stringify(cardOnly));
    await p9.click('#printCardBtn');
    const backToBoth = await p9.isChecked('input[name="printContent"][value="both"]');
    await p9.click('label:has(input[name="printContent"][value="qr"])'); await p9.click('#printBwBtn'); await printed9(5);
    const qrOnly = await sheetNow();
    ok('Print / PDF: QR only prints the code with the name under it and no card; the choice is back at Card and QR on the next print', backToBoth && qrOnly.cards === 0 && qrOnly.qr === 1 && qrOnly.name.includes('Maria Gonzalez') && qrOnly.content === 'qr', JSON.stringify(qrOnly));
    ok('tester round 1: no page errors', errors9.length === 0, errors9.join(' | '));
    await ctx9.close();
  });

  // Icons instead of labels: unlabelled numbers typed by their icons, a bare handle next to a social logo
  await rerunIfPageCrashed('icons instead of labels', async () => {
    const ctx7 = await newContext();
    const p7 = await ctx7.newPage();
    await p7.goto(ORIGIN); await p7.waitForTimeout(300);
    const icon = (f) => fs.readFileSync(path.join(ROOT, 'node_modules/@tabler/icons/icons/outline', f), 'utf8').replace(/currentColor/g, '#111');
    const dataUrl = await p7.evaluate(async (rows) => {
      const c = document.createElement('canvas'); c.width = 1050; c.height = 620; const x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#111';
      x.font = 'bold 52px Arial'; x.fillText('Kai Takahashi', 60, 80); x.font = '32px Arial'; x.fillText('Lead Design Architect', 60, 130);
      let y = 210;
      for (const [svg, text] of rows) {
        const img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); await img.decode();
        x.drawImage(img, 60, y - 29, 34, 34); x.font = '30px Arial'; x.fillText(text, 115, y); y += 72;
      }
      return c.toDataURL('image/png');
    }, [[icon('device-mobile.svg'), '206.555.9876'], [icon('phone.svg'), '206.555.3400'], [icon('mail.svg'), 'kai@studiocraft.design'],
        [icon('brand-instagram.svg'), '@studiocraft'], [icon('map-pin.svg'), '1201 3rd Avenue, Seattle, WA 98101']]);
    await p7.setInputFiles('#imageUpload', { name: 'icons.png', mimeType: 'image/png', buffer: Buffer.from(dataUrl.split(',')[1], 'base64') }); await p7.waitForTimeout(300);
    await p7.click('#runOcrBtn');
    await readEnds(p7);
    const chips = await p7.$$eval('#ocrLines [id^="ocrLineIcon"]', c => c.map(x => x.textContent));
    ok('review shows the icons seen in front of lines', chips.includes('Mobile icon') && chips.includes('Instagram logo'), chips.join(', '));
    const summary = await p7.textContent('#ocrSummary');
    ok('icons type unlabelled numbers (Mobile vs Work) in the summary', summary.includes('Phone (Mobile)+1 (206) 555-9876') && summary.includes('Phone (Work)+1 (206) 555-3400'), summary);
    await proceed(p7);
    ok('social logo + handle fills the Instagram profile link', (await rowValue(p7, 'website', 'instagram')) === 'https://instagram.com/studiocraft', JSON.stringify(await rows(p7, 'website')));
    ok('typed phone rows reach the form', (await rowValue(p7, 'phone', 'mobile')) === '+1 (206) 555-9876' && (await rowValue(p7, 'phone', 'work')) === '+1 (206) 555-3400', JSON.stringify(await rows(p7, 'phone')));
    ok('audit log notes recognised icons', /icons? recognised/.test(await p7.textContent('#auditLog')), await p7.textContent('#auditLog'));
    await ctx7.close();
  });

  // Lines to check: a ZIP code the card's state doesn't use is flagged under its line; editing the line clears the note
  await rerunIfPageCrashed('lines to check', async () => {
    const ctxZ = await browser.newContext();
    const pZ = await ctxZ.newPage();
    await pZ.goto(ORIGIN); await pZ.waitForTimeout(300);
    const dataUrl = await pZ.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 1050; c.height = 600; const x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#111';
      x.font = 'bold 52px Arial'; x.fillText('Nora Lindqvist', 60, 90); x.font = '32px Arial'; x.fillText('General Manager', 60, 145);
      ['7950 Harbor Road', 'Portage, MI 42024', 'nora@harborworks.com', 'T 616.555.0142'].forEach((t, i) => x.fillText(t, 60, 250 + i * 70));
      return c.toDataURL('image/png');
    });
    await pZ.setInputFiles('#imageUpload', { name: 'zip.png', mimeType: 'image/png', buffer: Buffer.from(dataUrl.split(',')[1], 'base64') }); await pZ.waitForTimeout(300);
    await pZ.click('#runOcrBtn');
    await readEnds(pZ);
    const roles = await pZ.$$eval('#ocrLines select', s => s.map(x => x.value));
    const row = roles.indexOf('cityStateZip');
    const note = row >= 0 && await pZ.$(`#ocrLineCheck${row}`);
    ok('a ZIP code the state does not use is flagged under its line', !!note && (await note.textContent()) === '42024 is not a Michigan ZIP code. Please check it.' && (await pZ.getAttribute(`#ocrLineText${row}`, 'aria-describedby')) === `ocrLineCheck${row}`, roles.join());
    const flagLook = await pZ.evaluate((row) => { const n = document.getElementById(`ocrLineCheck${row}`), f = n.closest('.read-flag'), t = document.getElementById(`ocrLineText${row}`);
      return { words: f && f.innerText.replace(/\s+/g, ' ').trim(), icon: !!(f && f.querySelector('svg')), under: f && f.getBoundingClientRect().top >= t.getBoundingClientRect().bottom, radius: f && getComputedStyle(f).borderTopLeftRadius }; }, row);
    ok('0.8 Read: the flag under a line says in words what to check, with an icon (not only an orange colour)', flagLook.words === 'Check this line. 42024 is not a Michigan ZIP code. Please check it.' && flagLook.icon && flagLook.under && flagLook.radius === '14px', JSON.stringify(flagLook));
    const okBox = await pZ.$(`#ocrLineOk${row}`);
    const okRect = okBox && await okBox.boundingBox(), fieldRect = await (await pZ.$(`#ocrLineText${row}`)).boundingBox();
    ok('a flagged line carries a "Looks right" box inside its text field, on the right, vertically centred, 44 px to tap', !!okBox && (await okBox.getAttribute('aria-label')).includes('looks right') && okRect.width >= 44 && okRect.height >= 44
      && okRect.x + okRect.width <= fieldRect.x + fieldRect.width + 1 && okRect.x > fieldRect.x + fieldRect.width / 2 && Math.abs((okRect.y + okRect.height / 2) - (fieldRect.y + fieldRect.height / 2)) < 2, JSON.stringify({ okRect, fieldRect }));
    ok('an unflagged line has no box', !(await pZ.$(`#ocrLineOk${roles.indexOf('name')}`)));
    const lineBefore = await pZ.inputValue(`#ocrLineText${row}`);
    await pZ.evaluate((row) => {
      window.__ok = { green: false, noteWentFirst: null, amberAtNoteFade: null, mark: null };
      const box = document.getElementById(`ocrLineOk${row}`), note = document.getElementById(`ocrLineCheck${row}`), text = document.getElementById(`ocrLineText${row}`);
      new MutationObserver(() => {
        if (box.classList.contains('is-ok') && getComputedStyle(box, '::before').backgroundColor === 'rgb(22, 163, 74)') {
          window.__ok.green = true;
          const mark = getComputedStyle(box, '::before'); window.__ok.mark = { content: mark.content, image: mark.backgroundImage.slice(0, 40) };
        }
        if (note.style.opacity && Number(note.style.opacity) < 1 && window.__ok.noteWentFirst === null) { window.__ok.noteWentFirst = Number(box.style.opacity) > 0; window.__ok.amberAtNoteFade = text.classList.contains('border-amber-500'); }
      }).observe(document.getElementById('ocrLines'), { attributes: true, subtree: true, attributeFilter: ['style', 'class'] });
    }, row);
    await okBox.click();
    await pZ.waitForSelector(`#ocrLineCheck${row}`, { state: 'detached', timeout: 5000 });
    const okSeen = await pZ.evaluate(() => window.__ok);
    ok('ticking Looks right turns the box green, fades the note out a few frames before the box goes, and the field returns to normal with its text unchanged',
      okSeen.green && okSeen.noteWentFirst === true && okSeen.amberAtNoteFade === false && !(await pZ.$(`#ocrLineOk${row}`)) && !(await pZ.getAttribute(`#ocrLineText${row}`, 'aria-describedby'))
      && !(await pZ.$eval(`#ocrLineText${row}`, el => el.classList.contains('border-amber-500'))) && (await pZ.inputValue(`#ocrLineText${row}`)) === lineBefore && (await pZ.textContent('#ocrSummary')).includes('42024'), JSON.stringify(okSeen));
    // Cute round O2 (raven575, 2026-10-21): the tick is a feather check in the branded edition, the plain tick in plain
    ok(EDITION_PLAIN ? 'plain edition: a ticked Looks right box shows the plain tick' : 'a ticked Looks right box shows Glyph\'s feather check, drawn inline (still a check mark, not just a colour)',
      !!okSeen.mark && (EDITION_PLAIN ? okSeen.mark.content === '"\u2713"' && okSeen.mark.image === 'none' : okSeen.mark.content === '""' && okSeen.mark.image.startsWith('url("data:image/svg+xml')), JSON.stringify(okSeen.mark));
    // Editing a flagged line still clears its note at once (a fresh read of the same photo)
    await pZ.click('#ocrBackBtn');
    await pZ.click('#runOcrBtn');
    await readEnds(pZ);
    const row2 = (await pZ.$$eval('#ocrLines select', s => s.map(x => x.value))).indexOf('cityStateZip');
    await pZ.fill(`#ocrLineText${row2}`, 'Portage, MI 49024');
    ok('editing a flagged line clears its note and box at once', !(await pZ.$(`#ocrLineCheck${row2}`)) && !(await pZ.$(`#ocrLineOk${row2}`)) && (await pZ.textContent('#ocrSummary')).includes('49024'));
    // Easy + premium step 3: a flagged line offers big buttons under its flag. The ZIP line has no guesses, so it shows
    // "Type it" (puts the cursor in the line) and, with the photo still on the Capture card, "Take it again".
    await pZ.click('#ocrBackBtn');
    await pZ.click('#runOcrBtn');
    await readEnds(pZ);
    const row3 = (await pZ.$$eval('#ocrLines select', s => s.map(x => x.value))).indexOf('cityStateZip');
    const pickLook = await pZ.evaluate((r) => {
      const item = document.getElementById(`ocrLineCheck${r}`).closest('.read-line'), flag = item.querySelector('.read-flag');
      const bs = [...item.querySelectorAll('.read-guesses button')];
      return { labels: bs.map(b => b.textContent), small: bs.filter(b => b.getBoundingClientRect().height < 48).length, guesses: item.querySelectorAll('.read-guess').length,
        under: bs.length > 0 && bs[0].getBoundingClientRect().top >= flag.getBoundingClientRect().bottom };
    }, row3);
    ok('step 3: a flagged line with no guesses offers "Type it" and "Take it again" as big buttons (48 px) under its flag',
      pickLook.labels.join('|') === '⌨️ Type it|📸 Take it again' && pickLook.small === 0 && pickLook.guesses === 0 && pickLook.under, JSON.stringify(pickLook));
    await pZ.click(`#ocrLineType${row3}`);
    ok('step 3: "Type it" puts the cursor in the line, with the flag still up until the line is changed',
      (await pZ.evaluate(() => document.activeElement && document.activeElement.id)) === `ocrLineText${row3}` && !!(await pZ.$(`#ocrLineCheck${row3}`)));
    await pZ.click(`#ocrLineRedo${row3}`); await pZ.waitForTimeout(400);
    ok('step 3: "Take it again" goes back to the photo on the Capture card, as Back to the photo does',
      (await pZ.evaluate(() => document.documentElement.dataset.card)) === 'capture' && await pZ.isVisible('#runOcrBtn'));
    // Guesses come from the letters the reader nearly read (unit-tested from the reader's output to the review lines);
    // here the review's own drawing is given a line with two guesses, the way MOD05 hands them on.
    if (process.env.SERVE_DIR) notRunHere('step 3: a guess button fills the line in one tap', 'the built app has no /src modules to draw with');
    else {
      await pZ.click('#runOcrBtn');
      await readEnds(pZ);
      const picked = await pZ.evaluate(async () => {
        const { renderReviewRows } = await import('/src/modules/mod04-ocr/readCard.js');
        const line = { text: 'Dana Whitlcck', role: 'name', check: 'The reader was not sure of some letters here. Please check them.', guesses: ['Dana Whitlock', 'Dana Whitleck'] };
        let edited = 0;
        document.getElementById('ocrLines').replaceChildren(...renderReviewRows([line], { roles: [['name', 'Name'], ['ignore', 'Ignore']], iconNames: {}, onEdit: () => { edited++; } }));
        const bs = [...document.querySelectorAll('#ocrLines .read-guesses button')];
        const before = { labels: bs.map(b => b.textContent), tall: bs.every(b => b.getBoundingClientRect().height >= 48), named: document.getElementById('ocrLineGuess0_0').getAttribute('aria-label') };
        document.getElementById('ocrLineGuess0_0').click();
        return { ...before, value: document.getElementById('ocrLineText0').value, kept: line.text, edited, flag: !!document.getElementById('ocrLineCheck0'), box: !!document.getElementById('ocrLineOk0'), buttons: document.querySelectorAll('#ocrLines .read-guesses').length };
      });
      ok('step 3: a shaky line shows its guesses first, then Type it (no Take it again without a photo hand-off), all 48 px tall and named',
        picked.labels.join('|') === 'Dana Whitlock|Dana Whitleck|⌨️ Type it' && picked.tall && picked.named === 'Use Dana Whitlock', JSON.stringify(picked));
      ok('step 3: a guess fills the line in one tap and counts as checked (flag and box gone, the review told)',
        picked.value === 'Dana Whitlock' && picked.kept === 'Dana Whitlock' && picked.edited === 1 && !picked.flag && !picked.box && picked.buttons === 0, JSON.stringify(picked));
    }
    await ctxZ.close();
  });

  // Go (easy + premium step 4): the big green circle on Welcome. You give it a photo; it is read straight away (no OK
  // press) and the review opens with two ways out: Just the contact fills the form and goes to Share, Make it fancy
  // fills it and goes to the card maker. Step by step shows neither.
  await rerunIfPageCrashed('Go', async () => {
    const ctxG = await browser.newContext();
    const pG = await ctxG.newPage();
    await pG.goto(ORIGIN); await pG.click('#navWelcome').catch(() => {});
    await pG.waitForFunction(() => { const b = document.getElementById('welcomeGoBtn'); return b && b.getBoundingClientRect().width >= 96; }, null, { timeout: 10000 }).catch(() => {});
    const goLook = await pG.evaluate(() => { const b = document.getElementById('welcomeGoBtn').getBoundingClientRect(), cs = getComputedStyle(document.getElementById('welcomeGoBtn'));
      return { w: Math.round(b.width), h: Math.round(b.height), round: cs.borderRadius === '50%', note: !!document.getElementById('welcomeGoBtn').getAttribute('aria-describedby') }; });
    ok('step 4: Welcome has a big round Go button (96 px) that says what it does', goLook.w >= 96 && goLook.h >= 96 && goLook.round && goLook.note, JSON.stringify({ ...goLook, card: await pG.evaluate(() => document.documentElement.dataset.card) }));
    const cardPng = await pG.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 1050; c.height = 600; const x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#111';
      x.font = 'bold 52px Arial'; x.fillText('Nora Lindqvist', 60, 90); x.font = '32px Arial'; x.fillText('General Manager', 60, 145);
      ['nora@harborworks.com', 'T 616.555.0142'].forEach((t, i) => x.fillText(t, 60, 250 + i * 70));
      return c.toDataURL('image/png');
    });
    const upload = () => pG.setInputFiles('#imageUpload', { name: 'go.png', mimeType: 'image/png', buffer: Buffer.from(cardPng.split(',')[1], 'base64') });
    await pG.click('#welcomeGoBtn'); await pG.waitForTimeout(500);
    ok('step 4: Go moves to the Capture card', (await pG.evaluate(() => document.documentElement.dataset.card)) === 'capture');
    await upload();
    await readEnds(pG);
    ok('step 4: with Go the photo is read without pressing OK, and the review shows Go\'s two ways out', await pG.isVisible('#goExits') && await pG.isVisible('#goPlainBtn') && await pG.isVisible('#goFancyBtn'));
    await pG.click('#goPlainBtn');
    await pG.waitForFunction(() => document.documentElement.dataset.card === 'share', null, { timeout: 5000 }).catch(() => {});
    ok('step 4: Just the contact fills the form and goes straight to Share; Go is then over',
      (await pG.evaluate(() => document.documentElement.dataset.card)) === 'share' && (await pG.inputValue('#lastName')) === 'Lindqvist' && (await pG.evaluate(() => document.documentElement.dataset.go)) === undefined,
      JSON.stringify({ card: await pG.evaluate(() => document.documentElement.dataset.card), last: await pG.inputValue('#lastName') }));
    // Again, the fancy way: the card maker, already filled in
    await pG.click('#navWelcome').catch(() => {});
    await pG.evaluate(() => document.getElementById('welcomeGoBtn').click()); await pG.waitForTimeout(500);
    await upload();
    await readEnds(pG);
    await pG.click('#goFancyBtn');
    await pG.waitForFunction(() => document.documentElement.dataset.card === 'card', null, { timeout: 5000 }).catch(() => {});
    ok('step 4: Make it fancy fills the form and opens the card maker',
      (await pG.evaluate(() => document.documentElement.dataset.card)) === 'card' && (await pG.inputValue('#lastName')) === 'Lindqvist', await pG.evaluate(() => document.documentElement.dataset.card));
    // Step by step: OK still has to be pressed, and the review has no Go buttons
    await pG.click('#navCapture').catch(() => {});
    await upload(); await pG.waitForTimeout(1500);
    const stillCrop = (await pG.evaluate(() => document.documentElement.dataset.card)) === 'capture' && !(await pG.isVisible('#ocrStepText')) && !(await pG.isVisible('#ocrProgress'));
    await pG.click('#runOcrBtn');
    await readEnds(pG);
    ok('step 4: step by step waits for OK and its review shows no Go buttons', stillCrop && !(await pG.isVisible('#goExits')), JSON.stringify({ stillCrop }));
    await ctxG.close();
  });

  // Easy touch (easy + premium step 7): one switch in Settings > Accessibility; bigger buttons, Go as the start, and the
  // wipe's Yes is a tap (tap Wipe, then a big Yes) instead of a hold
  await rerunIfPageCrashed('Easy touch', async () => {
    const ctxE = await browser.newContext();
    const pE = await ctxE.newPage();
    await pE.goto(ORIGIN); await pE.waitForTimeout(400);
    await pE.click('#navSettings'); await pE.waitForSelector('#settingsSheet', { state: 'visible' });
    await pE.click('label[for="easyToggle"]');
    const easyOn = await pE.evaluate(() => ({ easy: document.documentElement.dataset.easy, entry: localStorage.getItem('vcge_settings') }));
    ok('Easy touch: the switch in Accessibility turns it on and saves easy=1', easyOn.easy === 'on' && /(^|;)easy=1(;|$)/.test(easyOn.entry || ''), JSON.stringify(easyOn));
    await pE.click('#settingsSheet [data-sheet-close]'); await pE.waitForSelector('#settingsSheet', { state: 'hidden' });
    await pE.click('#navWelcome').catch(() => {});
    await pE.waitForFunction(() => document.getElementById('welcomeGoBtn').getBoundingClientRect().width >= 132, null, { timeout: 5000 }).catch(() => {});
    const sizes = await pE.evaluate(() => ({ go: Math.round(document.getElementById('welcomeGoBtn').getBoundingClientRect().width),
      settings: Math.round(document.getElementById('navSettings').getBoundingClientRect().height), tour: Math.round(document.getElementById('welcomeTourBtn').getBoundingClientRect().height) }));
    ok('Easy touch: buttons are bigger (56 px at least) and Go is half as big again', sizes.go >= 132 && sizes.settings >= 56 && sizes.tour >= 56, JSON.stringify(sizes));
    await pE.click('#dockNext'); await pE.waitForTimeout(500);
    const start = await pE.evaluate(() => ({ card: document.documentElement.dataset.card, go: document.documentElement.dataset.go }));
    ok('Easy touch: the start ("Scan a card" on Welcome) takes the Go path', start.card === 'capture' && start.go === 'on', JSON.stringify(start));
    await openVault(pE); await pE.click('#wipeVaultBtn');
    const ask = { yes: (await pE.textContent('#wipeYesText')).trim(), hint: (await pE.textContent('#wipeHoldHint')).trim() };
    ok('Easy touch: the wipe question\'s Yes says "Yes, wipe" and "one tap"', ask.yes === 'Yes, wipe' && ask.hint === 'one tap', JSON.stringify(ask));
    await pE.evaluate(() => { window.__vcgeOldPage = true; });   // the wipe replaces the page: wait for the new one
    await pE.click('#wipeYesBtn');
    await pE.waitForFunction(() => !window.__vcgeOldPage && document.readyState === 'complete' && document.documentElement.dataset.easy === 'on', null, { timeout: 8000 }).catch(() => {});
    const after = await pE.evaluate(() => ({ easy: document.documentElement.dataset.easy, go: document.documentElement.dataset.go, dialog: !!document.querySelector('#wipeDialog:not(.hidden)'), entry: localStorage.getItem('vcge_settings'), old: !!window.__vcgeOldPage, card: document.documentElement.dataset.card, url: location.href }));
    // The harness presses "Scan a card" on every load (pressStartNow); with Easy touch on that start is Go, so the fresh page is
    // on Capture with Go on: the setting survived the wipe and still drives the start
    ok('Easy touch: one tap on Yes wipes and starts fresh, and the setting stays (its start is still Go)', after.easy === 'on' && !after.old && !after.dialog && after.card === 'capture' && after.go === 'on', JSON.stringify(after));
    await ctxE.close();
  });

  // Second look (bench run 2026-10-18): a web line leaning backwards was read as "noriinvind.comiSeat\e" and flagged;
  // re-read as a straightened strip it comes back right and sure. Text rendering differs between engines, so the
  // reading itself is checked in Chromium, where it was measured.
  if (ENGINE === 'chromium') {
    const ctxL = await browser.newContext();
    const pL = await ctxL.newPage();
    pL.on('dialog', d => d.accept());
    const looks = [];
    pL.on('console', m => { if (m.text().includes('Second look:')) looks.push(m.text()); });
    await pL.goto(ORIGIN); await pL.waitForTimeout(300);
    const dataUrl = await pL.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 900; c.height = 520; const x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#111';
      x.font = '44px Arial'; x.fillText('Jane Rivera', 40, 70); x.font = '30px Arial'; x.fillText('Studio Manager', 40, 115);
      x.fillText('jane@northwind.com', 40, 200); x.fillText('206.555.0142', 40, 250);
      // Leaning backwards: the top of each letter sits further left than its foot
      x.setTransform(1, 0, 0.3, 1, -0.3 * 330, 0); x.font = '36px Arial'; x.fillText('northwind.com/Seattle', 40, 330);
      return c.toDataURL('image/png');
    });
    await pL.setInputFiles('#imageUpload', { name: 'lean.png', mimeType: 'image/png', buffer: Buffer.from(dataUrl.split(',')[1], 'base64') }); await pL.waitForTimeout(300);
    await pL.click('#runOcrBtn');
    await readEnds(pL);
    const lines = await pL.$$eval('#ocrLines input[id^="ocrLineText"]', els => els.map(e => e.value));
    const row = lines.findIndex(t => /(^|[^\w.-])northwind\.com\//.test(t));
    ok('second look: a web line leaning backwards is read again straightened, and comes back right without a "please check" note',
      looks.length >= 1 && row >= 0 && lines[row] === 'northwind.com/Seattle' && !(await pL.$(`#ocrLineCheck${row}`)), JSON.stringify({ looks, lines }));
    ok('second look: lines read right the first time are left as they were', lines.includes('Jane Rivera') && lines.some(t => t.endsWith('jane@northwind.com')) && lines.some(t => t.endsWith('206.555.0142')), JSON.stringify(lines));
    await ctxL.close();
  }

  // Digits look (raven575's yes, 2026-11-10, accuracy round 1): a slightly blurred bold phone number was read
  // "(616) 55-0158" (a real 5 lost); read again allowing only phone characters, every digit comes back. Measured in
  // Chromium, where text is drawn the way the trial ran.
  if (ENGINE === 'chromium') {
    const ctxD = await browser.newContext();
    const pD = await ctxD.newPage();
    const looks = [];
    pD.on('console', m => { if (m.text().includes('Digits look:')) looks.push(m.text()); });
    await pD.goto(ORIGIN); await pD.waitForTimeout(300);
    const dataUrl = await pD.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 900; c.height = 520; const x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#111'; x.filter = 'blur(1.2px)';
      x.font = '44px Arial'; x.fillText('Jane Rivera', 40, 70); x.font = '30px Arial'; x.fillText('Studio Manager', 40, 115);
      x.fillText('jane@northwind.com', 40, 200);
      x.font = 'bold 26px Arial'; x.fillText('T (616) 555-0158', 40, 260); x.fillText('M 269.380.6655', 40, 320);
      return c.toDataURL('image/png');
    });
    await pD.setInputFiles('#imageUpload', { name: 'digits.png', mimeType: 'image/png', buffer: Buffer.from(dataUrl.split(',')[1], 'base64') }); await pD.waitForTimeout(300);
    await pD.click('#runOcrBtn');
    await readEnds(pD);
    const lines = await pD.$$eval('#ocrLines input[id^="ocrLineText"]', els => els.map(e => e.value));
    const digits = lines.map(t => t.replace(/\D/g, ''));
    ok('digits look: a blurred bold phone number is read again in digits only and keeps every digit',
      looks.length >= 1 && digits.some(d => d.endsWith('6165550158')) && digits.some(d => d.endsWith('2693806655')), JSON.stringify({ looks, lines }));
    await ctxD.close();
  }

  // Printed QR code (accuracy round 1, raven575's yes 2026-11-10): a card with a vCard QR code fills the fields from the
  // code; the printed lines for the same fields are set to Ignore with a note. Made-up data only.
  await rerunIfPageCrashed('Printed QR code on a card', async () => {
    const ctxQ = await browser.newContext();
    const pQ = await ctxQ.newPage();
    await pQ.goto(ORIGIN); await pQ.waitForTimeout(300);
    const dataUrl = await pQ.evaluate(() => {
      const vcard = 'BEGIN:VCARD\r\nVERSION:3.0\r\nN:Rivera;Jane;;;\r\nFN:Jane Rivera\r\nORG:Northwind Studio\r\nTITLE:Studio Manager\r\nTEL;TYPE=CELL:206.555.0199\r\nEMAIL:jane@northwind.example\r\nEND:VCARD';
      const q = window.qrcode(0, 'M'); q.addData(vcard); q.make();
      const n = q.getModuleCount(), cell = 5, quiet = 4 * cell;
      const c = document.createElement('canvas'); c.width = 900; c.height = 520; const x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#111';
      x.font = '44px Arial'; x.fillText('Jane Rivera', 40, 70); x.font = '30px Arial'; x.fillText('Studio Manager', 40, 115);
      x.fillText('M 206.555.0199', 40, 200); x.fillText('jane@northwind.example', 40, 250);
      const left = c.width - n * cell - quiet - 20, top = 60;
      for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (q.isDark(r, k)) x.fillRect(left + k * cell, top + r * cell, cell, cell);
      return c.toDataURL('image/png');
    });
    await pQ.setInputFiles('#imageUpload', { name: 'qr-card.png', mimeType: 'image/png', buffer: Buffer.from(dataUrl.split(',')[1], 'base64') }); await pQ.waitForTimeout(300);
    // Counts reader start-ups: a code holding a whole contact needs none (raven575, 2026-11-27, HQ-0427)
    await pQ.evaluate(() => { const real = window.Tesseract.createWorker; window.__readers = 0; window.Tesseract.createWorker = (...args) => { window.__readers++; return real(...args); }; });
    await pQ.click('#runOcrBtn');
    await readEnds(pQ);
    const lines = await pQ.$$eval('#ocrLines input[id^="ocrLineText"]', els => els.map(e => e.value));
    const summary = await pQ.textContent('#ocrSummary');
    ok('printed QR: the code\'s name, title and company come first and fill the fields', lines[0] === 'Jane Rivera' && lines[1] === 'Studio Manager' && lines[2] === 'Northwind Studio' && summary.includes('Northwind Studio'), JSON.stringify({ lines, summary }));
    ok('printed QR: a code holding a whole contact fills the card without reading its text (no reader started, only the code\'s lines)', await pQ.evaluate(() => window.__readers) === 0 && lines.length === 5 && lines.includes('jane@northwind.example'), JSON.stringify(lines));
    await ctxQ.close();
  });

  // Cancel while reading: the reader stops, the photo step comes back with Retake, and Extract works again
  await rerunIfPageCrashed('Cancel while reading', async () => {
    const ctxS = await browser.newContext();
    const pS = await ctxS.newPage();
    const errorsS = []; pS.on('pageerror', e => errorsS.push(String(e)));
    await pS.goto(ORIGIN); await pS.waitForTimeout(300);
    // The first reader is held until Cancel is pressed: a fast run once finished reading before the press landed
    // (iPhone build run, 2026-10-19). Extract afterwards gets a fresh, real reader.
    await pS.evaluate(() => { const real = window.Tesseract.createWorker; let first = true;
      window.Tesseract.createWorker = async (...args) => { const w = await real(...args); if (first) { first = false; w.recognize = () => new Promise(() => {}); } return w; }; });
    await pS.setInputFiles('#imageUpload', await renderCardImage(pS)); await pS.waitForTimeout(300);
    await pS.click('#runOcrBtn');
    ok('reading shows the photo under the shimmer with a Cancel button on the Read card, OK held back', await pS.isVisible('#ocrProgress') && (await pS.getAttribute('#ocrReadPhoto', 'src') || '').startsWith('data:image') && await pS.isVisible('#ocrStopBtn') && (await pS.evaluate(() => document.documentElement.dataset.card)) === 'read' && await pS.isDisabled('#runOcrBtn'));
    await pS.click('#ocrStopBtn');
    await pS.waitForSelector('#ocrProgress', { state: 'hidden', timeout: 10000 });
    ok('Cancel drops the photo from the Read card', !(await pS.getAttribute('#ocrReadPhoto', 'src')));
    await pS.waitForFunction(() => document.documentElement.dataset.card === 'capture', null, { timeout: 5000 }).catch(() => {});
    ok('Cancel stops reading and goes back to the photo on the Capture card (Retake or OK again)', (await pS.evaluate(() => document.documentElement.dataset.card)) === 'capture' && await pS.isVisible('#captureReview') && !(await pS.isVisible('#cropReviewModal')) && await pS.isVisible('#retakePhotoBtn') && await pS.isVisible('#runOcrBtn') && !(await pS.isDisabled('#runOcrBtn')),
      JSON.stringify(await pS.evaluate(() => { const v = (id) => { const e = document.getElementById(id); return !!e && !!(e.offsetWidth || e.offsetHeight); };
        return { card: document.documentElement.dataset.card, review: v('captureReview'), crop: v('cropReviewModal'), retake: v('retakePhotoBtn'), run: v('runOcrBtn'), runDisabled: document.getElementById('runOcrBtn').disabled, progress: v('ocrProgress') }; })));
    await pS.click('#runOcrBtn');
    await readEnds(pS);
    ok('after Cancel, Extract reads the photo with a fresh reader', (await pS.$$('#ocrLines select')).length >= 8);
    ok('Cancel while reading: no page errors', errorsS.length === 0, errorsS.join(' | '));
    await ctxS.close();
  });

  // Cancel during the QR search (WebKit CI 2026-11-11): the QR code is searched for before the reader starts, and a
  // reader started after Cancel held the next read until it timed out. Now nothing starts after Cancel.
  await rerunIfPageCrashed('Cancel during the QR search', async () => {
    const ctxC = await browser.newContext();
    const pC = await ctxC.newPage();
    const started = [];
    pC.on('console', m => { if (m.text().includes('OCR extraction pipeline')) started.push(m.text()); });
    await pC.goto(ORIGIN); await pC.waitForTimeout(300);
    // The first picture decode (the QR search's) waits 1.5 s, so Cancel lands while the code is being looked for
    await pC.evaluate(() => { const real = HTMLImageElement.prototype.decode; let first = true;
      HTMLImageElement.prototype.decode = function () { if (first && String(this.src).startsWith('data:')) { first = false; return new Promise(r => setTimeout(r, 1500)).then(() => real.call(this)); } return real.call(this); }; });
    await pC.setInputFiles('#imageUpload', await renderCardImage(pC)); await pC.waitForTimeout(300);
    await pC.click('#runOcrBtn');
    await pC.click('#ocrStopBtn');
    await pC.waitForTimeout(2500);
    ok('Cancel during the QR search: the reader never starts, and the photo is back on the Capture card', started.length === 0 && (await pC.evaluate(() => document.documentElement.dataset.card)) === 'capture' && !(await pC.isDisabled('#runOcrBtn')), JSON.stringify(started));
    await pC.click('#runOcrBtn');
    await readEnds(pC);
    ok('Cancel during the QR search: OK afterwards reads the card', (await pC.$$('#ocrLines select')).length >= 8);
    await ctxC.close();
  });

  // Cancel pressed just as the reader finishes (the wash fills, the review is a moment away) still cancels: it used to
  // be ignored and the review opened anyway (Shutout's local run, 2026-10-19)
  {
    const ctxF = await browser.newContext();
    const pF = await ctxF.newPage();
    await pF.goto(ORIGIN); await pF.waitForTimeout(300);
    await pF.setInputFiles('#imageUpload', await renderCardImage(pF)); await pF.waitForTimeout(300);
    await pF.evaluate(() => { const bar = document.getElementById('ocrProgressBar');
      new MutationObserver((_, o) => { if (bar.getAttribute('aria-valuenow') === '100') { o.disconnect(); window.__pressedAtFull = true; document.getElementById('ocrStopBtn').click(); } })
        .observe(bar, { attributes: true, attributeFilter: ['aria-valuenow'] }); });
    await pF.click('#runOcrBtn');
    await pF.waitForFunction(() => window.__pressedAtFull === true, null, { timeout: 90000 }).catch(() => {});
    await pF.waitForFunction(() => document.documentElement.dataset.card === 'capture', null, { timeout: 5000 }).catch(() => {});
    await pF.waitForTimeout(400);
    ok('Cancel pressed as the reading finishes still cancels: back to the photo with Retake, no review opened', await pF.evaluate(() => window.__pressedAtFull === true)
      && (await pF.evaluate(() => document.documentElement.dataset.card)) === 'capture' && !(await pF.isVisible('#cropReviewModal')) && !(await pF.isVisible('#ocrStepText')) && await pF.isVisible('#retakePhotoBtn'),
      await readStage(pF));
    await ctxF.close();
  }

  // One more photo (raven575, 2026-10-20): a reading without the name asks for another photo; the two readings are put
  // together, and Fix it by hand opens the review with what the first photo got
  await rerunIfPageCrashed('one more photo', async () => {
    const card = (page, lines) => page.evaluate((lines) => {
      const c = document.createElement('canvas'); c.width = 900; c.height = 420; const x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#111';
      lines.forEach(([text, size], i) => { x.font = `${size}px Arial`; x.fillText(text, 40, 80 + i * 90); });
      return { name: 'card.png', mimeType: 'image/png', buffer: c.toDataURL('image/png').split(',')[1] };
    }, lines).then(f => ({ ...f, buffer: Buffer.from(f.buffer, 'base64') }));
    const noName = [['Seattle, WA 98101', 34], ['jane@northwind.com', 34], ['206.555.0142', 34]];
    const ctxM = await browser.newContext();
    const pM = await ctxM.newPage();
    const errorsM = []; pM.on('pageerror', e => errorsM.push(String(e)));
    await pM.goto(ORIGIN); await pM.waitForTimeout(300);
    await pM.setInputFiles('#imageUpload', await card(pM, noName)); await pM.waitForTimeout(300);
    await pM.click('#runOcrBtn');
    await readEnds(pM, '#ocrMorePhotoModal');
    ok('one more photo: a reading with no name asks for another photo, saying what is missing and that it would be photo 2 of 3',
      /but not the name/.test(await pM.textContent('#ocrMorePhotoText')) && (await pM.textContent('#ocrMorePhotoCount')).includes('photo 2 of 3') && await pM.isVisible('#ocrAnotherPhotoBtn') && await pM.isVisible('#ocrFixByHandBtn'),
      await readStage(pM));
    await pM.waitForTimeout(500);   // Glyph's pupils settle (0.4 s)
    // Creative's Glyph: the movable one reads along on the Read card (movable-v1), the helper one puzzles on "One more photo?" (raven575 2026-11-11)
    const owlM = await pM.evaluate(() => { const cs = (sel) => getComputedStyle(document.querySelector(sel)); const more = document.getElementById('ocrMorePhotoOwl');
      const box = document.getElementById('ocrProgress'); const was = box.classList.contains('is-done');
      box.classList.remove('hidden', 'is-done'); const pupilsShown = cs('#ocrReadOwl .glyph-pupils').transform; if (was) box.classList.add('is-done'); box.classList.add('hidden');
      return { pupilsShown, read: cs('#ocrReadOwl').display, more: cs('#ocrMorePhotoOwl').display !== 'none' && more.getBoundingClientRect().width > 0,
        hidden: [document.getElementById('ocrReadOwl'), more].every(o => o.getAttribute('aria-hidden') === 'true'), helper: !!more.querySelector('.o-glyph-cant-read'),
        pupils: cs('#ocrReadOwl .glyph-pupils').visibility, closed: cs('#ocrReadOwl .glyph-eyes-closed').visibility, progress: box.style.getPropertyValue('--read-progress') }; });
    ok(EDITION_PLAIN ? 'plain edition: no owl on the Read card or on "One more photo?"' : 'Glyph\'s eyes follow the wash to the end and close when the read is done; he puzzles over the card on "One more photo?"; screen readers skip both',
      EDITION_PLAIN ? owlM.read === 'none' && !owlM.more
        : owlM.read !== 'none' && owlM.more && owlM.hidden && owlM.helper && owlM.progress === '1' && owlM.pupilsShown === 'matrix(1, 0, 0, 1, 4, 0)' && owlM.pupils === 'hidden' && owlM.closed === 'visible', JSON.stringify(owlM));
    ok('one more photo: the first photo is dropped once read; only its text is held, in OCR\'s vault slot', !(await pM.getAttribute('#reviewImage', 'src')) && !(await pM.evaluate(() => JSON.stringify(localStorage)).then(s => s.includes('northwind'))));
    pM.once('filechooser', () => {});
    await pM.click('#ocrAnotherPhotoBtn');
    await pM.setInputFiles('#imageUpload', await card(pM, [['Jane Rivera', 44], ['jane@northwind.com', 34], ['Seattle, WA 98101', 34]])); await pM.waitForTimeout(300);
    ok('one more photo: the Capture card says this is photo 2 of 3 of the card', await pM.isVisible('#photoCountNote') && (await pM.textContent('#photoCountNote')).startsWith('Photo 2 of 3'));
    const pawDots = await pM.$eval('#photoCountNote', n => ({ photo: n.dataset.photo, of: n.dataset.of, dots: getComputedStyle(n, '::before').content }));
    ok(EDITION_PLAIN ? 'one more photo (plain): no paw dots by the count' : 'one more photo: Iris\'s paw dots show by the count (photo 2 of 3)',
      pawDots.photo === '2' && pawDots.of === '3' && (EDITION_PLAIN ? pawDots.dots === 'none' : pawDots.dots !== 'none'), JSON.stringify(pawDots));
    await pM.click('#runOcrBtn');
    await readEnds(pM);
    const merged = await pM.$$eval('#ocrLines input[id^="ocrLineText"]', els => els.map(e => e.value));
    const roles = await pM.$$eval('#ocrLines select', els => els.map(e => e.value));
    ok('one more photo: the two readings are put together: the name from photo 2, the phone only photo 1 had, each line once',
      merged.includes('Jane Rivera') && roles[merged.indexOf('Jane Rivera')] === 'name' && merged.some(t => t.endsWith('206.555.0142')) && merged.filter(t => t.endsWith('jane@northwind.com')).length === 1,
      JSON.stringify({ merged, roles }));
    ok('one more photo: once the review opens, the held readings are let go and the photo count is gone', !(await pM.isVisible('#photoCountNote')));
    ok('one more photo: no page errors', errorsM.length === 0, errorsM.join(' | '));
    await ctxM.close();

    const ctxH = await browser.newContext();
    const pH = await ctxH.newPage();
    await pH.emulateMedia({ reducedMotion: 'reduce' });
    await pH.goto(ORIGIN); await pH.waitForTimeout(300);
    await pH.setInputFiles('#imageUpload', await card(pH, noName)); await pH.waitForTimeout(300);
    await pH.click('#runOcrBtn');
    await readEnds(pH, '#ocrMorePhotoModal');
    const owlH = await pH.evaluate(() => { const cs = (sel) => getComputedStyle(document.querySelector(sel));
      const box = document.getElementById('ocrProgress'); box.classList.remove('hidden'); const pupils = cs('#ocrReadOwl .glyph-pupils').transform; box.classList.add('hidden');
      return { pupils, move: cs('#ocrReadOwl .glyph-pupils').transitionDuration, closed: cs('#ocrReadOwl .glyph-eyes-closed').visibility, open: cs('#ocrReadOwl .glyph-pupils').visibility, done: box.classList.contains('is-done') }; });
    ok('reduce motion: Glyph is one still picture: his eyes never move or close, even when the read is done', owlH.done && owlH.pupils === 'none' && owlH.move === '0s' && owlH.closed === 'hidden' && owlH.open === 'visible', JSON.stringify(owlH));
    await pH.click('#ocrFixByHandBtn');
    await readEnds(pH);
    const byHand = await pH.$$eval('#ocrLines input[id^="ocrLineText"]', els => els.map(e => e.value));
    ok('Fix it by hand: the review opens with what the photo got, and no second photo is asked for', byHand.some(t => t.endsWith('jane@northwind.com')) && byHand.some(t => t.endsWith('206.555.0142')) && !(await pH.isVisible('#ocrMorePhotoModal')) && !(await pH.isVisible('#photoCountNote')),
      JSON.stringify(byHand));
    await ctxH.close();

    // Between photos only the readings are held (the photo is dropped): that still counts as something to lose, so
    // with a PIN, going out of view locks, and the PIN brings the readings back (Ghost's review, 2026-10-20)
    const ctxK = await browser.newContext();
    const pK = await ctxK.newPage();
    await pK.goto(ORIGIN); await pK.waitForTimeout(300);
    await setPin(pK, '2468');
    await pK.setInputFiles('#imageUpload', await card(pK, noName)); await pK.waitForTimeout(300);
    await pK.click('#runOcrBtn');
    await readEnds(pK, '#ocrMorePhotoModal');
    await pK.waitForTimeout(5200);   // past any picker grace (5 s), so out of view counts as leaving
    await setVisibility(pK, 'hidden');
    ok('between photos with a PIN: out of view locks, though only the readings are held', await pK.isVisible('#vaultModal') && !(await pK.isVisible('#ocrMorePhotoModal')));
    await setVisibility(pK, 'visible');
    await pK.fill('#vaultPin', '2468');
    await pK.waitForSelector('#vaultModal', { state: 'hidden' });
    ok('between photos: the PIN brings the readings back, and the Capture card says photo 2 of 3', await onScreen(pK, '#photoCountNote') && (await pK.textContent('#photoCountNote')).startsWith('Photo 2 of 3'),
      await pK.textContent('#photoCountNote'));
    await ctxK.close();
  });

  // Reading that never finishes (a phone stopped the engine): the wash is full at 55 s, then Try Again or Cancel
  {
    const ctxT = await browser.newContext();
    const pT = await ctxT.newPage();
    await pT.clock.install();
    await pT.goto(ORIGIN); await pT.waitForTimeout(300);
    await pT.evaluate(() => { window.Tesseract.createWorker = async () => ({ setParameters: async () => {}, recognize: () => new Promise(() => {}), terminate() { window.__terminated = (window.__terminated || 0) + 1; } }); });
    await pT.setInputFiles('#imageUpload', await renderCardImage(pT)); await pT.waitForTimeout(300);
    await pT.click('#runOcrBtn');
    await pT.waitForFunction(() => document.getElementById('ocrProgressLabel').textContent === 'Extracting…' && !document.getElementById('ocrProgress').classList.contains('hidden'));
    await pT.clock.runFor(30000);
    const half = Number(await pT.getAttribute('#ocrProgressBar', 'aria-valuenow'));
    ok('the wash fills faster than real time at first (about 79% at 30 s of 55)', half >= 75 && half <= 83, String(half));
    await pT.clock.runFor(26000);
    await pT.waitForSelector('#ocrTimeoutModal', { state: 'visible', timeout: 10000 });
    ok('at 55 s the wash is full and Try Again / Cancel pops up; the stuck reader is stopped', (await pT.getAttribute('#ocrProgressBar', 'aria-valuenow')) === '100' && await pT.isVisible('#ocrTryAgainBtn') && await pT.isVisible('#ocrTimeoutCancelBtn') && (await pT.evaluate(() => window.__terminated)) === 1 && /55 seconds/.test(await pT.textContent('#ocrTimeoutText')));
    await pT.click('#ocrTryAgainBtn');
    ok('Try Again reads the same photo again', !(await pT.isVisible('#ocrTimeoutModal')) && await pT.isVisible('#ocrProgress'));
    await pT.waitForFunction(() => document.getElementById('ocrProgressLabel').textContent === 'Extracting…');
    await pT.clock.runFor(56000);
    await pT.waitForSelector('#ocrTimeoutModal', { state: 'visible', timeout: 10000 });
    await pT.click('#ocrTimeoutCancelBtn');
    ok('Cancel after a timeout goes back to the photo on the Capture card', !(await pT.isVisible('#ocrTimeoutModal')) && (await pT.evaluate(() => document.documentElement.dataset.card)) === 'capture' && await pT.isVisible('#captureReview') && await pT.isVisible('#retakePhotoBtn') && !(await pT.isVisible('#ocrProgress')));
    await ctxT.close();
  }

  // Blurry photo: OCR runs but the result is unreadable -> retake prompt, form untouched
  await rerunIfPageCrashed('blurry photo', async () => {
    const ctx4 = await newContext();
    const p4 = await ctx4.newPage();
    await p4.goto(ORIGIN); await p4.waitForTimeout(300);
    await p4.fill('#firstName', 'Typed');
    await p4.setInputFiles('#imageUpload', await renderCardImage(p4, 6)); await p4.waitForTimeout(300);
    await p4.click('#runOcrBtn');
    await p4.waitForSelector('#ocrRetakeNotice', { state: 'visible', timeout: 90000 }).catch(() => {});
    await p4.waitForFunction(() => document.documentElement.dataset.card === 'capture', null, { timeout: 5000 }).catch(() => {});
    ok('blurry photo: retake prompt shown on the Capture card, OK turned into Try again', await p4.isVisible('#ocrRetakeNotice') && await p4.isVisible('#retakePhotoBtn') && await p4.isVisible('#runOcrBtn') && (await p4.textContent('#runOcrBtn')).trim() === 'Try again' && (await p4.evaluate(() => document.documentElement.dataset.card)) === 'capture', await readStage(p4));
    ok('blurry photo: form left unchanged', (await p4.inputValue('#firstName')) === 'Typed' && (await p4.inputValue('#emailValue0')) === '');
    ok('blurry photo: the retake advice is about blur, with no Type it in', (await p4.textContent('#ocrRetakeNotice')).includes('too blurry') && !(await p4.isVisible('#typeItInBtn')));
    const chooser = p4.waitForEvent('filechooser', { timeout: 5000 }).then(() => true, () => false);
    await p4.click('#retakePhotoBtn');
    ok('Retake photo opens the photo picker', await chooser && !(await p4.isVisible('#cropReviewModal')));
    await p4.setInputFiles('#imageUpload', await renderCardImage(p4)); await p4.waitForTimeout(300);
    ok('new photo resets the crop step (OK back, prompt hidden)', await p4.isVisible('#runOcrBtn') && (await p4.textContent('#runOcrBtn')).trim() === 'OK' && !(await p4.isVisible('#ocrRetakeNotice')));
    await p4.click('#runOcrBtn');
    await readEnds(p4);
    await proceed(p4);
    ok('sharp retake is read normally', (await rowValue(p4, 'email', 'work')) === 'maria.gonzalez@northwind.com', JSON.stringify(await rows(p4, 'email')));
    await ctx4.close();
  });

  // raven575's phone run (2026-12-07): "I shouldn't have to rotate that ... and if it doesn't make sense, then it needs to go
  // back and reread". A sideways two-column card is snapped to, turned upright and read with no Left or Right, its
  // services list kept in Notes, its phone a phone and the company found.
  await rerunIfPageCrashed('sideways two-column card', async () => {
    const ctx = await newContext();
    const p = await ctx.newPage();
    await p.goto(ORIGIN); await p.waitForTimeout(300);
    await p.setInputFiles('#imageUpload', await renderSidewaysListCard(p)); await p.waitForTimeout(300);
    await p.click('#runOcrBtn');
    await readEnds(p);
    const review = await p.evaluate(() => Array.from(document.querySelectorAll('#ocrLines select')).map((sel, i) => ({ role: sel.value, text: (document.getElementById(`ocrLineText${i}`) || {}).value || '' })));
    const roleOf = (re) => (review.find(l => re.test(l.text)) || {}).role;
    const shown = await p.evaluate(() => { const i = document.getElementById('reviewImage'); return { w: i.naturalWidth, h: i.naturalHeight }; });
    ok('12-07 sideways card: read with no Left or Right, and the photo on the Capture card is turned upright to match', shown.w > shown.h, JSON.stringify(shown));
    ok('12-07 sideways card: the phone number is a phone, the email an email', /^phone/.test(roleOf(/555/) || '') && roleOf(/@nexpointstaff/) === 'email', JSON.stringify(review));
    ok('12-07 sideways card: the services list is kept in Notes, never the name or the company', ['Light Industrial', 'Office Services', 'Skilled Trades'].every(t => roleOf(new RegExp(t)) === 'notes') && !review.some(l => l.role === 'name'), JSON.stringify(review));
    ok('12-07 sideways card: the company is the logo with the words under it', review.some(l => l.role === 'organization' && /Nexpoint Staffing Partners/i.test(l.text)), JSON.stringify(review));
    ok('12-07 sideways card: the town comes off the street line', review.some(l => l.role === 'cityStateZip' && /Grand Rapids, MI 49503/.test(l.text)) && review.some(l => l.role === 'street' && l.text === '4410 Maple Court Suite B'), JSON.stringify(review));
    await ctx.close();
  });

  // Sharp photo, lettering the reader can't read: say so (not "blurry") and offer Type it in (raven575, 2026-10-22)
  await rerunIfPageCrashed('sharp photo, unreadable lettering', async () => {
    const ctx = await newContext();
    const p = await ctx.newPage();
    await p.goto(ORIGIN); await p.waitForTimeout(300);
    await p.setInputFiles('#imageUpload', await renderMirroredCard(p)); await p.waitForTimeout(300);
    await p.click('#runOcrBtn');
    await p.waitForSelector('#ocrRetakeNotice', { state: 'visible', timeout: 90000 }).catch(() => {});
    const notice = await p.textContent('#ocrRetakeNotice');
    ok('sharp unreadable photo: the advice names the lettering, not blur', await p.isVisible('#ocrRetakeNotice') && notice.includes('lettering') && !notice.includes('blurry'), `${notice} ${await readStage(p)}`);
    ok('sharp unreadable photo: Type it in, Retake photo and Try again are offered', await p.isVisible('#typeItInBtn') && await p.isVisible('#retakePhotoBtn') && await p.isVisible('#runOcrBtn') && (await p.textContent('#runOcrBtn')).trim() === 'Try again');
    // No printed-or-handwritten choice (raven575, 2026-12-15): the handwriting reader tried this photo by itself and its
    // junk reading was not kept, so the advice stands and names no button
    ok('sharp unreadable photo: no Handwritten button, and the advice names none', !(await p.$('#handwrittenBtn')) && !notice.includes('Handwritten'), notice);
    // Try again reads the same photo once more: the notice goes while it reads, then comes back for this photo
    await p.click('#runOcrBtn');
    const hidWhileReading = await p.waitForSelector('#ocrRetakeNotice', { state: 'hidden', timeout: 5000 }).then(() => true, () => false);
    await p.waitForSelector('#ocrRetakeNotice', { state: 'visible', timeout: 90000 }).catch(() => {});
    ok('Try again reads the photo once more and lands on the same advice', hidWhileReading && await p.isVisible('#ocrRetakeNotice') && (await p.textContent('#ocrRetakeNotice')).includes('lettering') && await p.isVisible('#typeItInBtn'), await readStage(p));
    await p.click('#typeItInBtn');
    await p.waitForFunction(() => document.documentElement.dataset.card === 'fields', null, { timeout: 5000 }).catch(() => {});
    ok('Type it in opens the Fields card ready for typing, the photo dropped', (await p.evaluate(() => document.documentElement.dataset.card)) === 'fields' && (await p.evaluate(() => document.activeElement && document.activeElement.id)) === 'firstName' && !(await p.isVisible('#typeItInBtn')) && !(await p.isVisible('#ocrRetakeNotice')), await p.evaluate(() => `${document.documentElement.dataset.card} ${document.activeElement && document.activeElement.id}`));
    await ctx.close();
  });

  // Crooked photo: drag the corners onto the card, extract, fix a line, change a picker, fill the form
  // Handwritten mode reads with the AccuScan handwriting model (raven575's pick, 2026-12-03 21:17 UTC): a made-up handwritten
  // note in a slanted pen-like style, read line by line by the bundled model (under the app's own CSP, no internet), every line to check
  await rerunIfPageCrashed('handwritten note', async () => {
    const ctx = await newContext();
    const p = await ctx.newPage();
    const egress = [];
    p.on('request', r => { const u = new URL(r.url()); if (!/^(data|blob):$/.test(u.protocol) && u.origin !== new URL(ORIGIN).origin) egress.push(u.origin); });
    await p.goto(ORIGIN); await p.waitForTimeout(300);
    const dataUrl = await p.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 1050; c.height = 600;
      const x = c.getContext('2d'); x.fillStyle = '#fbfaf5'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#1d2a6b';
      const lines = [['italic 64px serif', 'Juniper Vale'], ['italic 52px serif', 'call 555 0119'], ['italic 52px serif', 'Tuesday at noon']];
      let y = 150; for (const [f, t] of lines) { x.font = f; x.fillText(t, 90, y); y += 150; }
      return c.toDataURL('image/png');
    });
    await p.setInputFiles('#imageUpload', { name: 'note.png', mimeType: 'image/png', buffer: Buffer.from(dataUrl.split(',')[1], 'base64') }); await p.waitForTimeout(300);
    await p.click('#runOcrBtn');
    // A note has no email, so the app may first ask for one more photo; Fix it by hand opens the review of this one
    await p.waitForFunction(() => ['ocrStepText', 'ocrFixByHandBtn'].some(id => { const e = document.getElementById(id); return e && (e.offsetWidth || e.offsetHeight); }), null, { timeout: 90000 }).catch(() => {});
    if (await p.isVisible('#ocrFixByHandBtn')) { await p.click('#ocrFixByHandBtn'); await readEnds(p); }
    const review = await p.$$eval('#ocrStepText input[id^="ocrLineText"]', els => els.map(e => e.value).filter(Boolean).join(' / ')).catch(() => '');
    ok('handwritten note: read line by line with nothing to switch on', /Juniper/.test(review) && /Tuesday/.test(review), `${review} ${await readStage(p)}`);
    ok('handwritten note: nothing was fetched from outside the app while the handwriting model loaded and read', egress.length === 0, egress.join());
    await ctx.close();
  });
  await rerunIfPageCrashed('handwriting found by itself', async () => {
    // A note in heavily jittered handwriting-style letters: the card reader gives up or is unsure (it differs by browser),
    // so the handwriting reader reads the same photo by itself, with no choice to make (raven575, 2026-12-15).
    const ctx = await newContext();
    const p = await ctx.newPage();
    await p.goto(ORIGIN); await p.waitForTimeout(300);
    const dataUrl = await p.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 1200; c.height = 800;
      const x = c.getContext('2d'); x.fillStyle = '#fbfaf5'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#1d2a6b';
      let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      const lines = ['Juniper Vale meets', 'call 555 0119 today', 'Tuesday at noon by the river', 'bring the blue folder'];
      let y = 110; x.font = 'italic 50px serif';
      for (const t of lines) {
        let cx = 80;
        for (const ch of t) { x.save(); x.translate(cx, y + (rnd() - 0.5) * 34); x.rotate((rnd() - 0.5) * 34 / 40); x.fillText(ch, 0, 0); x.restore(); cx += x.measureText(ch).width + 1; }
        y += 140;
      }
      return c.toDataURL('image/png');
    });
    await p.setInputFiles('#imageUpload', { name: 'note.png', mimeType: 'image/png', buffer: Buffer.from(dataUrl.split(',')[1], 'base64') }); await p.waitForTimeout(300);
    await p.click('#runOcrBtn');
    await p.waitForFunction(() => ['ocrStepText', 'ocrFixByHandBtn'].some(id => { const e = document.getElementById(id); return e && (e.offsetWidth || e.offsetHeight); }), null, { timeout: 150000 }).catch(() => {});
    ok('handwriting found by itself: no Try Handwritten offer is shown', !(await p.isVisible('#toastAction')) || (await p.textContent('#toastAction')) !== 'Try Handwritten');
    if (await p.isVisible('#ocrFixByHandBtn')) { await p.click('#ocrFixByHandBtn'); await readEnds(p); }
    const review = await p.$$eval('#ocrStepText input[id^="ocrLineText"]', els => els.map(e => e.value).filter(Boolean).join(' / ')).catch(() => '');
    ok('handwriting found by itself: the shaky note is read as handwriting', /555/.test(review) && /blue/.test(review), `${review} ${await readStage(p)}`);
    await ctx.close();
  });
  await rerunIfPageCrashed('crooked photo', async () => {
    const ctx5 = await newContext();
    const p5 = await ctx5.newPage();
    await p5.goto(ORIGIN); await p5.waitForTimeout(300);
    const crooked = await renderSkewedCard(p5);
    await p5.setInputFiles('#imageUpload', crooked.file); await p5.waitForTimeout(500);
    ok('crop handles shown on the photo', (await p5.$$('#cropStage [data-corner]')).length === 4 && await p5.isVisible('[data-corner="0"]'));
    ok('the handles start at the full edge of the photo, never pushed in', (await p5.getAttribute('#cropPolygon', 'points')) === '0,0 1600,0 1600,1200 0,1200', await p5.getAttribute('#cropPolygon', 'points'));
    await p5.click('#snapCardBtn'); await p5.waitForTimeout(200);
    const snapped = (await p5.getAttribute('#cropPolygon', 'points')).split(' ').map(pt => pt.split(',').map(Number));
    ok('Snap to card moves the handles onto the card\'s corners', snapped.every(([x, y], i) => Math.hypot(x - crooked.corners[i].x, y - crooked.corners[i].y) < 12), JSON.stringify(snapped) + ' vs ' + JSON.stringify(crooked.corners));
    // Finding 51: the snapped area has a clear edge (bold outline, the rest of the photo dimmed)
    const edge = await p5.evaluate(() => { const o = getComputedStyle(document.getElementById('cropPolygon')), sh = getComputedStyle(document.getElementById('cropShade'));
      return { stroke: o.strokeWidth, fill: o.fill, shadeFill: sh.fill, shadeRule: sh.fillRule, shadeD: document.getElementById('cropShade').getAttribute('d') }; });
    ok('Snap to card: a bold edge round the card and the rest of the photo dimmed', edge.stroke === '3px' && edge.fill === 'none' && /rgba\(2, 6, 23, 0\.5\)/.test(edge.shadeFill) && edge.shadeRule === 'evenodd' && /^M0,0H1600V1200H0Z M/.test(edge.shadeD), JSON.stringify(edge));
    await p5.waitForTimeout(600);
    await dragCorners(p5, crooked.corners);
    const outline = await p5.getAttribute('#cropPolygon', 'points');
    const placed = outline.split(' ').map(pt => pt.split(',').map(Number));
    ok('dragged corners land on the card corners', placed.every(([x, y], i) => Math.hypot(x - crooked.corners[i].x, y - crooked.corners[i].y) < 12), outline);
    await p5.focus('[data-corner="0"]'); await p5.keyboard.press('ArrowRight');
    const nudged = (await p5.getAttribute('#cropPolygon', 'points')).split(' ')[0].split(',').map(Number);
    ok('arrow key nudges the focused corner', nudged[0] > placed[0][0]);
    await p5.keyboard.press('ArrowLeft');
    await p5.click('#runOcrBtn');
    await p5.waitForSelector('#ocrStepText', { state: 'visible', timeout: 90000 }).catch(() => {});
    const summary = await p5.textContent('#ocrSummary').catch(() => '');
    ok('straightened crooked card is read (name, email, phone)', summary.includes('Maria') && summary.includes('maria.gonzalez@northwind.com') && summary.includes('555-0147'), summary || await readStage(p5));
    const roles = await p5.$$eval('#ocrLines select', s => s.map(x => x.value));
    const nameRow = roles.indexOf('name'), siteRow = roles.indexOf('website');
    await p5.fill(`#ocrLineText${nameRow}`, 'Mariah Gonzalez');
    await p5.selectOption(`#ocrLineRole${siteRow}`, 'notes');
    const after = await p5.textContent('#ocrSummary');
    ok('summary follows edits and picker changes live', after.includes('Mariah') && !/Website/.test(after) && /Notes/.test(after), after);
    await p5.click('#ocrBackBtn');
    await p5.waitForFunction(() => document.documentElement.dataset.card === 'capture', null, { timeout: 5000 }).catch(() => {});
    ok('Back to photo returns to the crop step on the Capture card', (await p5.evaluate(() => document.documentElement.dataset.card)) === 'capture' && await p5.isVisible('#captureReview') && !(await p5.isVisible('#cropReviewModal')));
    await p5.click('#runOcrBtn');
    await readEnds(p5);
    const roles2 = await p5.$$eval('#ocrLines select', s => s.map(x => x.value));
    await p5.fill(`#ocrLineText${roles2.indexOf('name')}`, 'Mariah Gonzalez');
    await p5.selectOption(`#ocrLineRole${roles2.indexOf('website')}`, 'notes');
    await proceed(p5);
    ok('Fill form applies the edited review', (await p5.inputValue('#firstName')) === 'Mariah' && (await rows(p5, 'website')).every(r => !r.value) && /(^|[^\w.-])northwind\.com\b/.test(await p5.inputValue('#notes')) && (await rowValue(p5, 'email', 'work')) === 'maria.gonzalez@northwind.com',
      [await p5.inputValue('#firstName'), JSON.stringify(await rows(p5, 'website')), await p5.inputValue('#notes')].join(' | '));
    ok('review text cleared from the page after Fill form', (await p5.$$('#ocrLines input')).length === 0 && !(await p5.isVisible('#cropReviewModal')));
    // Rotate left and Rotate right (finding 49): each turns the photo 90° its own way and the corners reset. The test
    // photo is white with a red top-left corner, so where the red lands shows the direction.
    const marked = await p5.evaluate(() => { const c = document.createElement('canvas'); c.width = 400; c.height = 200; const x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, 400, 200); x.fillStyle = '#f00'; x.fillRect(0, 0, 100, 50); return c.toDataURL('image/png'); });
    await p5.setInputFiles('#imageUpload', { name: 'marked.png', mimeType: 'image/png', buffer: Buffer.from(marked.split(',')[1], 'base64') }); await p5.waitForTimeout(500);
    const redCorner = () => p5.evaluate(() => { const i = document.getElementById('reviewImage'), c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight;
      const x = c.getContext('2d'); x.drawImage(i, 0, 0); const red = (fx, fy) => x.getImageData(Math.floor(c.width * fx), Math.floor(c.height * fy), 1, 1).data[1] < 100;
      return { size: `${c.width}x${c.height}`, at: red(0.05, 0.05) ? 'tl' : red(0.95, 0.05) ? 'tr' : red(0.95, 0.95) ? 'br' : red(0.05, 0.95) ? 'bl' : 'none' }; });
    await p5.click('#rotateRightBtn'); await p5.waitForTimeout(500);
    const right = await redCorner();
    ok('Rotate right turns the photo 90° clockwise', right.size === '200x400' && right.at === 'tr', JSON.stringify(right));
    ok('Rotate right: the corners reset to the full edge of the turned photo', (await p5.getAttribute('#cropPolygon', 'points')) === '0,0 200,0 200,400 0,400', await p5.getAttribute('#cropPolygon', 'points'));
    await p5.click('#rotateLeftBtn'); await p5.waitForTimeout(500);
    await p5.click('#rotateLeftBtn'); await p5.waitForTimeout(500);
    const left = await redCorner();
    ok('Rotate left turns the photo 90° counter-clockwise (right then left twice: one quarter turn back)', left.size === '200x400' && left.at === 'bl', JSON.stringify(left));
    // Finding 51: after a snap the view zooms onto the card. A card in the middle of a big photo (a card in a screenshot, as on the iPad).
    const smallCard = await p5.evaluate(() => { const c = document.createElement('canvas'); c.width = 1600; c.height = 1200; const x = c.getContext('2d');
      x.fillStyle = '#6b7280'; x.fillRect(0, 0, 1600, 1200); x.fillStyle = '#fff'; x.fillRect(420, 383, 760, 434); x.fillStyle = '#111';
      for (let i = 0; i < 6; i++) x.fillRect(470, 430 + i * 60, 520 - i * 50, 26); return c.toDataURL('image/png'); });
    await p5.setInputFiles('#imageUpload', { name: 'small.png', mimeType: 'image/png', buffer: Buffer.from(smallCard.split(',')[1], 'base64') }); await p5.waitForTimeout(500);
    await deckSettled(p5);
    await p5.click('#snapCardBtn'); await p5.waitForTimeout(600);
    const snapView = await p5.evaluate(() => {
      const stage = document.getElementById('cropStage').getBoundingClientRect(), view = document.getElementById('cropView');
      const handles = Array.from(document.querySelectorAll('#cropStage [data-corner]')).map(h => { const r = h.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width }; });
      return { transform: view.style.transform, scale: Number(view.style.getPropertyValue('--crop-scale')), stage: { l: stage.left, t: stage.top, r: stage.right, b: stage.bottom }, handles,
        points: document.getElementById('cropPolygon').getAttribute('points') };
    });
    ok('Snap to card: the view zooms in onto the card, all four corners still in view', snapView.scale > 1.6 && /scale\(/.test(snapView.transform)
      && snapView.handles.every(h => h.x >= snapView.stage.l && h.x <= snapView.stage.r && h.y >= snapView.stage.t && h.y <= snapView.stage.b), JSON.stringify(snapView));
    ok('Snap to card: the handles keep their size when zoomed', snapView.handles.every(h => Math.abs(h.w - 24) < 1), JSON.stringify(snapView.handles));
    ok('Snap to card: the corners land on the card in the middle', snapView.points.split(' ').map(pt => pt.split(',').map(Number)).every(([x, y], i) => Math.hypot(x - [420, 1180, 1180, 420][i], y - [383, 383, 817, 817][i]) < 12), snapView.points);
    // A double click (a double tap on a phone) goes back to the whole photo; the corners stay put
    const img5 = await p5.locator('#reviewImage').boundingBox();
    await p5.mouse.dblclick(img5.x + img5.width / 2, img5.y + img5.height / 2); await p5.waitForTimeout(600);
    ok('a double click on the photo goes back to the whole photo, the corners stay put', (await p5.$eval('#cropView', v => v.style.transform)) === '' && (await p5.getAttribute('#cropPolygon', 'points')) === snapView.points, await p5.$eval('#cropView', v => v.style.transform));
    // Not boxed in (raven575, 2026-10-20): the stage is the full width, and zoomed in, the photo's corner can be dragged to
    // the middle of the stage (it used to stop at the photo's own edges)
    const stageFit = await p5.evaluate(() => { const s = document.getElementById('cropStage').getBoundingClientRect(), b = document.getElementById('captureReview').getBoundingClientRect(), i = document.getElementById('reviewImage').getBoundingClientRect(); return { s: s.width, review: b.width, photo: i.width }; });
    ok('crop step: the stage is the full width of the crop step, wider than the photo', Math.abs(stageFit.s - stageFit.review) < 2 && stageFit.s > stageFit.photo, JSON.stringify(stageFit));
    await p5.evaluate(() => { const s = document.getElementById('cropStage'), r = s.getBoundingClientRect();
      for (let i = 0; i < 4; i++) s.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true })); });
    const zoomedTo = await p5.$eval('#cropView', v => Number(v.style.getPropertyValue('--crop-scale')));
    await p5.locator('#cropStage').scrollIntoViewIfNeeded();   // every drag must start and end on screen
    const st5 = await p5.locator('#cropStage').boundingBox();
    for (let i = 0; i < 8; i++) {   // mouse drags inside the stage toward its far corner (the browser's own image drag must not cut them short)
      await p5.mouse.move(st5.x + 20, st5.y + 20); await p5.mouse.down();
      await p5.mouse.move(st5.x + st5.width - 20, st5.y + st5.height - 20, { steps: 6 }); await p5.mouse.up();
    }
    const tl = await p5.evaluate(() => { const s = document.getElementById('cropStage').getBoundingClientRect(), i = document.getElementById('reviewImage').getBoundingClientRect();
      return { dx: i.left - (s.left + s.width / 2), dy: i.top - (s.top + s.height / 2), drag: document.getElementById('reviewImage').draggable }; });
    ok('crop step: zoomed in (up to 6x), the photo\'s corner can be dragged to the middle of the stage, not boxed in; the corners stay put', zoomedTo === 6 && !tl.drag && Math.abs(tl.dx) < 2 && Math.abs(tl.dy) < 2
      && (await p5.getAttribute('#cropPolygon', 'points')) === snapView.points, JSON.stringify({ zoomedTo, tl }));
    await ctx5.close();
  });

  // OCR engine cannot start (language model missing, as on a host that refuses .gz): no hang, clear message, form untouched
  {
    const ctx3 = await newContext();
    await ctx3.route('**/eng.traineddata.gz', r => r.fulfill({ status: 404, body: 'not found' }));
    const p3 = await ctx3.newPage();
    await p3.goto(ORIGIN); await p3.waitForTimeout(300);
    await p3.fill('#firstName', 'Typed'); await p3.fill('#emailValue0', 'typed@example.com');
    await p3.setInputFiles('#imageUpload', await renderCardImage(p3)); await p3.waitForTimeout(300);
    await p3.click('#runOcrBtn');
    const settled = await p3.waitForSelector('#cropReviewModal', { state: 'hidden', timeout: 30000 }).then(() => true, () => false);
    ok('missing OCR model: extraction ends instead of hanging', settled && (await p3.textContent('#runOcrBtn')).trim() === 'OK' && !(await p3.isDisabled('#runOcrBtn')));
    ok("missing OCR model: user told the reader's files could not be reached", (await p3.textContent('#toastMessage')).includes("reader's files couldn't be reached"), await p3.textContent('#toastMessage'));
    ok('missing OCR model: form left unchanged (no sample text)', (await p3.inputValue('#firstName')) === 'Typed' && (await p3.inputValue('#emailValue0')) === 'typed@example.com' && (await p3.inputValue('#lastName')) === '');
    await ctx3.close();
  }

  // MOD03 Capture card (0.8 redo R2, CRTV-0020): the viewfinder first with its corners, hint and zoom chips; Photo, the
  // shutter and Flip under it; the shutter that sinks and pops back, a shot that is exactly what the viewfinder showed,
  // handles at the full edge, Snap to card, bad uploads turned away with a toast, the left-hand mirror
  {
    // Playwright's Firefox sends no pointer events for the mouse in a page with touch turned on (only mousedown, mouseup
    // and click), so the presses below would never reach the app there. The app never looks for touch, so Firefox runs
    // this page without it.
    const ctxV = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: ENGINE !== 'firefox' });
    await ctxV.addInitScript(() => {
      // A 640 x 360 test feed: four colours, so the shot can be checked against the window the viewfinder showed
      // The app is handed a camera object of the test's own: WebKit kept its own getUserMedia both when it was assigned and
      // when it was redefined on its camera object ("Invalid constraint"). __camFake says whether the stand-in took.
      const fake = async () => {
        window.__camCalls = (window.__camCalls || 0) + 1;
        const c = document.createElement('canvas'); c.width = 640; c.height = 360; const x = c.getContext('2d');
        const draw = () => {
          x.fillStyle = '#ff0000'; x.fillRect(0, 0, 320, 180); x.fillStyle = '#00ff00'; x.fillRect(320, 0, 320, 180);
          x.fillStyle = '#0000ff'; x.fillRect(0, 180, 320, 180); x.fillStyle = '#ffff00'; x.fillRect(320, 180, 320, 180);
        };
        // Drawn again five times a second like a real camera's frames: WebKit's canvas stream sends a frame only when the
        // canvas is drawn, so a feed drawn once gave the video no frame at all (a black shot sized for no video)
        draw(); setInterval(draw, 200);
        return c.captureStream(5);
      };
      try { Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: fake } });
        window.__camFake = navigator.mediaDevices.getUserMedia === fake ? 'in place' : 'not taken'; } catch (e) { window.__camFake = 'refused: ' + e.message; }
      // Every sound the page starts, with when it starts and stops (the shutter click is the only one there should be)
      window.__clicks = [];
      const Node = window.AudioBufferSourceNode;
      if (Node) {
        const start = Node.prototype.start, stop = Node.prototype.stop;
        Node.prototype.start = function (when = 0, ...rest) { const ctx = this.context; this.__entry = { start: when || (ctx ? ctx.currentTime : 0), stop: null, loop: this.loop }; window.__clicks.push(this.__entry); return start.call(this, when, ...rest); };
        Node.prototype.stop = function (when = 0, ...rest) { if (this.__entry) this.__entry.stop = when; return stop.call(this, when, ...rest); };
      }
    });
    const pV = await ctxV.newPage();
    const errorsV = [];
    pV.on('pageerror', e => errorsV.push(e.message));
    pV.on('console', m => { if (m.type() === 'error') errorsV.push('console: ' + m.text()); });
    await pV.goto(ORIGIN); await pV.waitForTimeout(500);
    const card = () => pV.evaluate(() => document.documentElement.dataset.card);
    const box = (sel) => pV.evaluate((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; }, sel);
    // 0.8 (CRTV-0020): the viewfinder first, nearly full width; under it Photo (upload) on the left, the shutter in the middle
    // and Flip on the right, the whole camera on one screen with no scroll
    const camRow = () => pV.evaluate(() => { const b = (q) => { const r = document.querySelector(q).getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; };
      const body = document.querySelector('#cardCapture .deck-card-body');
      return { view: b('#viewfinderArea'), photo: b('#uploadPhotoBtn'), shut: b('#captureBtn'), flip: b('#switchCameraBtn'), labels: Array.from(document.querySelectorAll('#cardCapture .r2-side > span')).map(e => e.textContent).join(),
        vw: document.documentElement.clientWidth, over: body.scrollHeight - body.clientHeight, dock: document.querySelector('.vcge-dock').getBoundingClientRect().top }; });
    const row = await camRow();
    ok('capture: the viewfinder first, nearly full width; Photo (left), the shutter centred under it, Flip (right); one screen, no scroll', row.view.w >= row.vw - 48 && row.shut.t >= row.view.b
      && Math.abs((row.shut.l + row.shut.r) / 2 - (row.view.l + row.view.r) / 2) < 2 && row.photo.r < row.shut.l && row.flip.l > row.shut.r && Math.abs((row.photo.t + row.photo.b) / 2 - (row.flip.t + row.flip.b) / 2) < 1
      && row.photo.h >= 44 && row.flip.h >= 44 && row.labels === 'Photo,Flip' && row.over <= 0 && row.shut.b <= row.dock, JSON.stringify(row));
    ok('capture: the upload button opens the device\'s own image picker (any image type, no pop-up of our own)', (await pV.getAttribute('#imageUpload', 'accept')) === 'image/*' && (await pV.getAttribute('#imageUpload', 'type')) === 'file');

    // A file that is not a photo is turned away with a toast, the crop step never opens
    await pV.setInputFiles('#imageUpload', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') }); await pV.waitForTimeout(300);
    ok('capture: a non-image upload is rejected with a toast and nothing opens', (await pV.textContent('#toastMessage')).includes('not a photo') && !(await pV.isVisible('#captureReview')) && !(await pV.getAttribute('#reviewImage', 'src')), await pV.textContent('#toastMessage'));

    const noFeed = await cameraFeedMissing(pV);
    if (noFeed) notRunHere('viewfinder, zoom, shutter, shot, Snap on a card-less shot, Retake, an early shutter press and Close camera (22 checks)', `this engine has no ${noFeed} for a test camera`);
    else {
    // The viewfinder: clean, four thin brackets, upright card frame in portrait, fader left (48 px in), shutter right
    await pV.click('#startCameraBtn'); await pV.waitForTimeout(400);
    const started = await pV.isVisible('#cameraPanel');
    ok('viewfinder: the camera starts and the viewfinder shows', started, (await pV.textContent('#eventLog')) + ' | test camera: ' + await pV.evaluate(() => `${window.__camFake || 'script never ran'}, called ${window.__camCalls || 0} times`));
    // Back in the live camera closes the camera and stays in vCGE (raven575, Android Chrome, 2026-10-24: it had left)
    if (started) {
      await pV.goBack(); await pV.waitForTimeout(400);
      ok('viewfinder: Back closes the camera and stays in vCGE', pV.url() === ORIGIN && !(await pV.isVisible('#cameraPanel')) && await pV.isVisible('#startCameraBtn'), pV.url());
      await pV.click('#startCameraBtn'); await pV.waitForTimeout(400);
    }
    // The checks below all need a running camera; without one they are failed together, and the run goes on
    if (!started) ok('viewfinder, zoom, shutter, shot, Snap on a card-less shot, Retake, an early shutter press and Close camera (21 checks)', false, 'not tried: the camera never started (the check above says why)');
    else {
    const view = await box('#viewfinderArea'), frame = await box('#cardFrame'), fader = await box('#zoomChips'), shutter = await box('#captureBtn');
    const overlay = await pV.evaluate(() => Array.from(document.querySelectorAll('#viewfinderArea > *')).filter(e => getComputedStyle(e).display !== 'none').map(e => e.id || e.className));
    ok('viewfinder: over the live picture only the corners, the hint, Close and the zoom chips (the shutter is under it)', overlay.join() === 'cameraPanel,cardFrame,camHint,stopCameraBtn,zoomChips'
      && (await pV.$$('#cardFrame .cap-corner')).length === 4 && !(await pV.$('#focusRing')) && ['Fit the card inside the corners', 'Hold still, then tap the shutter', 'Green shutter = card found'].includes(await pV.textContent('#camHint')), JSON.stringify(overlay));
    // Phone test 562 (11-23): one line with an ellipsis cut the hint to "Hold still…"; the longest hint now shows in full
    const hintFit = await pV.evaluate(() => { const h = document.getElementById('camHint'), was = h.textContent; h.textContent = 'Hold still, then tap the shutter';
      const r = { scroll: h.scrollWidth, client: h.clientWidth, clip: getComputedStyle(h).textOverflow }; h.textContent = was; return r; });
    ok('viewfinder: the hint wraps instead of cutting ("Hold still, then tap the shutter" in full, no ellipsis)', hintFit.scroll <= hintFit.client && hintFit.clip !== 'ellipsis', JSON.stringify(hintFit));
    ok('viewfinder: the card frame is upright in portrait, centred and fills most of the view', (await pV.getAttribute('#cardFrame', 'data-orientation')) === 'portrait' && frame.h > frame.w && Math.abs(frame.w / frame.h - 2 / 3.5) < 0.02
      && frame.h > view.h * 0.8 && Math.abs((frame.l + frame.r) / 2 - (view.l + view.r) / 2) < 2, JSON.stringify({ view, frame }));
    // The corners (mock-up): 3 px white brackets, rounded, nothing filled in; green while a card is in them, the shutter too
    // Read in one go (the live card watch sets these classes itself every 0.6 s), under reduce motion so the 0.3 s fade has landed
    await pV.emulateMedia({ reducedMotion: 'reduce' });
    const { cornerOff, cornerOn, shutOff, shutOn } = await pV.evaluate(() => {
      const v = document.getElementById('viewfinderArea'), b = document.getElementById('captureBtn'), was = [v.classList.contains('found'), b.classList.contains('ready')];
      const look = () => { const s = getComputedStyle(document.querySelector('#cardFrame .cap-corner.tl')); return { w: s.borderTopWidth, l: s.borderLeftWidth, r: s.borderRightWidth, bg: s.backgroundColor, colour: s.borderTopColor, round: s.borderTopLeftRadius }; };
      v.classList.remove('found'); b.classList.remove('ready');
      const cornerOff = look(), shutOff = getComputedStyle(b).backgroundColor;
      v.classList.add('found'); b.classList.add('ready');
      const cornerOn = look(), shutOn = getComputedStyle(b).backgroundColor;
      v.classList.toggle('found', was[0]); b.classList.toggle('ready', was[1]);
      return { cornerOff, cornerOn, shutOff, shutOn };
    });
    await pV.emulateMedia({ reducedMotion: null });
    ok('viewfinder: the corners are 3 px rounded white brackets with nothing filled in, green with a card in them; the shutter turns green with them', cornerOff.w === '3px' && cornerOff.l === '3px' && cornerOff.r === '0px'
      && cornerOff.bg === 'rgba(0, 0, 0, 0)' && cornerOff.round === '12px' && /255, 255, 255/.test(cornerOff.colour) && cornerOn.colour === 'rgb(127, 224, 162)' && shutOff !== shutOn, JSON.stringify({ cornerOff, cornerOn, shutOff, shutOn }));
    const chipText = await pV.$$eval('#zoomChips [data-zoom]', bs => bs.map(b => `${b.textContent}:${b.getAttribute('aria-pressed')}:${Math.round(b.getBoundingClientRect().height)}`).join());
    ok('viewfinder: three zoom chips (.5×, 1×, 2×) centred at the foot of the picture, 1× pressed', chipText === '.5×:false:44,1×:true:44,2×:false:44'
      && Math.abs((fader.l + fader.r) / 2 - (view.l + view.r) / 2) < 2 && fader.b <= view.b - 8 && fader.b >= view.b - 24 && (await pV.textContent('#zoomDisplay')) === '1.0x', JSON.stringify({ chipText, fader, view }));
    const shutterRing = await pV.$eval('#captureBtn', b => { const s = getComputedStyle(b); return { round: s.borderRadius, ring: s.boxShadow, disc: s.backgroundColor, clip: s.backgroundClip }; });
    ok('viewfinder: the shutter is round, under the viewfinder in the middle, a red ring round a red disc', shutter.t >= view.b && Math.abs((shutter.l + shutter.r) / 2 - (view.l + view.r) / 2) < 2 && shutter.w === shutter.h && shutter.w >= 64
      && shutterRing.round.startsWith('999') && /inset/.test(shutterRing.ring) && shutterRing.clip === 'content-box' && shutterRing.ring.includes(shutterRing.disc), JSON.stringify({ shutter, shutterRing }));
    // A chip zooms the same way the fader did: 2× eases to 2x, 1× back
    await pV.bringToFront();   // (a page not in front may get no taps in Firefox, CI 11-02)
    // A real mouse press at the chip's centre on screen, after checking that nothing covers it there.
    // (Playwright's own click in Firefox sent no press at all once the picture was zoomed to 2x: the VM lab
    // saw only a focus event, while a press at the same point reached the chip; 11-03.)
    const pressChip = async (z) => { const at = await pV.$eval(`#zoomChips [data-zoom="${z}"]`, b => { const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      return { x, y, top: document.elementFromPoint(x, y) === b }; }); if (at.top) await pV.mouse.click(at.x, at.y); return at.top; };
    const chip2Top = await pressChip('2');
    const chipLanded = await pV.waitForFunction(() => document.getElementById('cameraStream').style.transform === 'scale(2)', null, { timeout: 5000 }).then(() => true, () => false);
    const chipPressed = await pV.$$eval('#zoomChips [data-zoom]', bs => bs.map(b => b.getAttribute('aria-pressed')).join());
    // (where the 1× tap lands, for a miss: Firefox CI saw the zoom stay at 2x after it)
    const chipHit = await pV.$eval('#zoomChips [data-zoom="1"]', b => { const r = b.getBoundingClientRect(), h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return `${Math.round(r.left)},${Math.round(r.top)} hit ${h ? (h.id || h.getAttribute('data-zoom') || h.className || h.tagName) : 'none'} in ${innerWidth}x${innerHeight}`; });
    // (and which events the tap made, seen first on the window and then on the chip itself)
    await pV.evaluate(() => { const log = window.__chipLog = [], b = document.querySelector('#zoomChips [data-zoom="1"]');
      const note = (where) => (e) => log.push(`${where}:${e.type}${e.pointerType ? '/' + e.pointerType : ''}@${Math.round(e.clientX)},${Math.round(e.clientY)}${e.type === 'click' ? ' d' + e.detail : ''}`);
      ['pointerdown', 'touchstart', 'touchend', 'mousedown', 'mouseup', 'click', 'dblclick', 'focus'].forEach(t => { window.addEventListener(t, note('win'), true); b.addEventListener(t, note('chip')); }); });
    const chip1Top = await pressChip('1');
    const chipIsBack = () => pV.waitForFunction(() => document.getElementById('cameraStream').style.transform === '' && document.getElementById('zoomDisplay').textContent === '1.0x', null, { timeout: 5000 }).then(() => true, () => false);
    let chipBack = await chipIsBack(), chipRetry = '';
    // One retry, only when no press reached the page at all (raven575's one-time exception, 02:34 UTC 11-04): Playwright's Firefox
    // drops the first 1× press after the run's first 2× zoom, with no pointer or mouse event (VM labs 9, 10, 13), while a real tap in
    // Firefox zooms back first time. A press that reached the page and did not zoom back is never retried, so an app bug still fails.
    if (!chipBack && !(await pV.evaluate(() => (window.__chipLog || []).some(e => /^(win|chip):(pointerdown|mousedown)/.test(e))))) {
      const again = await pressChip('1'); chipBack = again && await chipIsBack(); chipRetry = ` | retried: no press reached the page (${again ? 'pressed again' : 'chip covered'})`; }
    const chipAfter = chipBack ? '' : await pV.evaluate(() => `transform "${document.getElementById('cameraStream').style.transform}", readout ${document.getElementById('zoomDisplay').textContent}, slider ${document.getElementById('zoomSlider').value}, pressed ${Array.from(document.querySelectorAll('#zoomChips [data-zoom]')).map(b => b.getAttribute('aria-pressed')).join()}, focus ${document.activeElement && (document.activeElement.getAttribute('data-zoom') || document.activeElement.id)}, finder scrolled ${document.getElementById('viewfinderArea').scrollLeft},${document.getElementById('viewfinderArea').scrollTop}, events ${(window.__chipLog || []).join(' ')}, page zoom ${window.visualViewport ? [visualViewport.scale, Math.round(visualViewport.offsetLeft), Math.round(visualViewport.offsetTop)].join(',') : 'n/a'}`);
    ok('zoom chips: 2× zooms the camera to 2x and shows pressed; 1× takes it back', chip2Top && chip1Top && chipLanded && chipPressed === 'false,false,true' && chipBack && (await pV.$eval('#zoomChips [data-zoom="1"]', b => b.getAttribute('aria-pressed'))) === 'true', `${chip2Top} ${chip1Top} ${chipLanded} ${chipPressed} ${chipBack}${chipRetry}${chipAfter ? ' | 1× tap at ' + chipHit + ' | after: ' + chipAfter : ''}`);
    ok('viewfinder: the shutter sits in the middle 60 percent of the screen height', (shutter.t + shutter.b) / 2 > 844 * 0.2 && (shutter.t + shutter.b) / 2 < 844 * 0.8, String((shutter.t + shutter.b) / 2));

    // The fader eases into a change: the readout passes through a value between 1 and 2 before landing on 2.0x. The test
    // watches the readout itself (every value it shows), not a fixed clock, so a slow runner can't read it too early; a snap
    // straight to 2.0x still fails (12-30: a fixed 120 ms sample read 1.0x on a slow iPhone run).
    await pV.evaluate(() => { const d = document.getElementById('zoomDisplay'); window.__zoomSeen = [d.textContent];
      window.__zoomWatch = new MutationObserver(() => { const t = d.textContent; if (t !== window.__zoomSeen[window.__zoomSeen.length - 1]) window.__zoomSeen.push(t); });
      window.__zoomWatch.observe(d, { childList: true, characterData: true, subtree: true });
      const s = document.getElementById('zoomSlider'); s.value = '2'; s.dispatchEvent(new Event('input', { bubbles: true })); });
    // The ease takes ZOOM_EASE_MS (320 ms); 5 s only absorbs a slow test machine (an iPhone CI run missed 2 s once). A miss is
    // a failed check that says where the zoom and the camera stood, not a thrown wait that stops the whole run.
    const landed = await pV.waitForFunction(() => document.getElementById('cameraStream').style.transform === 'scale(2)', null, { timeout: 5000 }).then(() => true, () => false);
    const zoomState = landed ? '' : await pV.evaluate(() => { const v = document.getElementById('cameraStream');
      return `transform "${v.style.transform}", readout ${document.getElementById('zoomDisplay').textContent}, camera ${v.srcObject ? 'on' : 'off'}, viewfinder ${document.getElementById('cameraPanel').classList.contains('hidden') ? 'hidden' : 'shown'}, log: ${document.getElementById('eventLog').textContent.trim()}`; });
    const seen = await pV.evaluate(() => { window.__zoomWatch.disconnect(); return window.__zoomSeen; });
    const firstMove = seen.find(t => t !== '1.0x');
    ok('zoom: the fader eases into the change instead of snapping', landed && /^1\.[1-9]x$/.test(firstMove || '') && seen[seen.length - 1] === '2.0x' && (await pV.textContent('#zoomDisplay')) === '2.0x', `readouts ${seen.join(' > ')}${zoomState ? ' | did not land on 2x within 5 s: ' + zoomState : ''}`);
    // A pinch on the viewfinder zooms the camera, not the page (raven575, Chrome on Android, 2026-10-24), up to 4x, and
    // turns back at once after going past 4x; the fader follows the fingers
    const camPinch = await pV.evaluate(() => {
      const v = document.getElementById('cameraStream'), r = v.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const fire = (type, id, d) => v.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', isPrimary: id === 21, clientX: cx + (id === 21 ? -d : d), clientY: cy, bubbles: true, cancelable: true }));
      const read = () => `${document.getElementById('zoomDisplay').textContent} ${document.getElementById('zoomSlider').value} ${v.style.transform}`;
      fire('pointerdown', 21, 20); fire('pointerdown', 22, 20); fire('pointermove', 21, 30); fire('pointermove', 22, 30);
      const half = read();
      fire('pointermove', 21, 300); fire('pointermove', 22, 300);
      const top = read();
      fire('pointermove', 21, 150); fire('pointermove', 22, 150);
      const back = read();
      fire('pointerup', 21, 150); fire('pointerup', 22, 150);
      return { action: getComputedStyle(document.getElementById('viewfinderArea')).touchAction, half, top, back, page: window.visualViewport ? window.visualViewport.scale : 1 };
    });
    ok('viewfinder: a pinch zooms the camera, not the page, and the fader follows (2x, fingers 40 -> 60 px apart: 3x)', camPinch.action === 'pan-x pan-y' && camPinch.page === 1 && camPinch.half === '3.0x 3 scale(3)', JSON.stringify(camPinch));
    ok('viewfinder: a pinch stops at 4x and zooms back as soon as the fingers turn back (half way back from 4x: 2x)', camPinch.top === '4.0x 4 scale(4)' && camPinch.back === '2.0x 2 scale(2)', JSON.stringify(camPinch));
    // A fast pinch whose first finger moves before the second lands (Chrome takes that finger as a scroll) still zooms
    // the camera (real touches: Chrome-family only)
    if (ENGINE === 'chromium') {
      await pV.click('#navCapture'); await deckSettled(pV);
      await pV.locator('#viewfinderArea').scrollIntoViewIfNeeded();
      const cdpF = await ctxV.newCDPSession(pV);
      const vb = await pV.locator('#viewfinderArea').boundingBox(), fx = vb.x + vb.width / 2, fy = vb.y + vb.height / 2;
      const touch = (type, pts) => cdpF.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i + 1 })) });
      await touch('touchStart', [[fx - 20, fy]]);
      for (let i = 1; i <= 3; i++) await touch('touchMove', [[fx - 20 - 10 * i, fy - 10 * i]]);
      await touch('touchStart', [[fx - 50, fy - 30], [fx + 20, fy]]);
      for (let i = 1; i <= 4; i++) await touch('touchMove', [[fx - 50 - 10 * i, fy - 30], [fx + 20 + 10 * i, fy]]);
      await touch('touchEnd', []); await pV.waitForTimeout(200);
      const fast = await pV.textContent('#zoomDisplay');
      ok('viewfinder: a fast pinch whose first finger moves before the second lands still zooms the camera', parseFloat(fast) > 2.5, fast);
      await cdpF.detach();
    } else notRunHere('viewfinder: a fast pinch whose first finger moves before the second lands still zooms the camera', 'real touches are sent through Chrome\'s DevTools protocol');
    // Back to 2x for the shot below
    await pV.evaluate(() => { const s = document.getElementById('zoomSlider'); s.value = '2'; s.dispatchEvent(new Event('input', { bubbles: true })); });
    await pV.waitForFunction(() => document.getElementById('cameraStream').style.transform === 'scale(2)', null, { timeout: 5000 }).catch(() => {});

    // The shutter sinks on the press and pops back after the release; the shot is the window the viewfinder showed
    await pV.locator('#captureBtn').scrollIntoViewIfNeeded();
    // A toast over the shutter takes a tap for its 3 s (a tap on it dismisses it); the press waits for it to go, as a
    // Playwright click would (CI WebKit, 11-02)
    await pV.waitForFunction(() => { const t = document.getElementById('toast'); return !t || t.classList.contains('opacity-0'); }, null, { timeout: 9000 }).catch(() => {});
    await pV.waitForTimeout(300);
    const shutterNow = await box('#captureBtn');   // measured again: the pinch above may have scrolled the screen (0.8: the head and the dock take room)
    // The zoomed picture stays inside the viewfinder: the shutter under it takes the press (CI WebKit, 11-02: with
    // overflow: clip the 2x picture took it)
    const shutterHit = await pV.evaluate(([x, y]) => { const h = document.elementFromPoint(x, y); return h ? (h.closest('#captureBtn') ? 'captureBtn' : h.id || h.tagName) : 'none'; }, [shutterNow.l + shutterNow.w / 2, shutterNow.t + shutterNow.h / 2]);
    ok('shutter: at 2x the zoomed picture stays in the viewfinder and the shutter takes the press', shutterHit === 'captureBtn', shutterHit);
    await pV.mouse.move(shutterNow.l + shutterNow.w / 2, shutterNow.t + shutterNow.h / 2); await pV.mouse.down(); await pV.waitForTimeout(60);
    const sunk = await pV.$eval('#captureBtn', b => b.style.transform);
    const clicksBefore = await pV.evaluate(() => window.__clicks.length);
    await pV.mouse.up(); await pV.waitForTimeout(500);
    const popped = await pV.$eval('#captureBtn', b => b.style.transform);
    ok('shutter: sinks while pressed and pops back on release', sunk === 'scale(0.9)' && popped === '', `${sunk} -> ${popped}`);
    // The click (raven575, 2026-10-24): one quiet tk-chk per shot, its two taps over within 0.08 s, nothing before it
    const clicks = await pV.evaluate(() => window.__clicks);
    const clickSpan = clicks.length ? Math.max(...clicks.map(c => c.stop)) - Math.min(...clicks.map(c => c.start)) : -1;
    ok('shutter: the shot plays one short click (two taps, over in 0.08 s), and opening, zoom and the press made no sound', clicksBefore === 0 && clicks.length === 2 && clicks.every(c => !c.loop) && clickSpan > 0 && clickSpan <= 0.0801, JSON.stringify({ clicksBefore, clicks }));
    // Smart burst (CAM-0028): the press watches the camera for a moment (BURST_MS) before the photo opens
    await pV.waitForSelector('#captureReview', { state: 'visible', timeout: 5000 }).catch(() => {});
    const burstLog = await pV.textContent('#eventLog');
    const burstFrames = Number((/best of (\d+) frames/.exec(burstLog) || [])[1] || 0);
    ok('shutter: Smart burst looked at several frames and kept the best (a clean feed is never blended)', burstFrames >= 2, burstLog);
    ok('shutter: a camera with no light shows no light button', !(await pV.isVisible('#lightBtn')));
    ok('shutter: the shot opens the crop step and the camera closes', await pV.isVisible('#captureReview') && (await pV.evaluate(() => document.getElementById('cameraPanel').classList.contains('hidden') && document.getElementById('cameraStream').srcObject === null)) && (await card()) === 'capture');
    // The 390 x 464-ish portrait view covers the 640 x 360 feed (scale by height), zoomed 2x: the window is the middle of it
    const shot = await pV.evaluate(() => new Promise(resolve => {
      const i = document.getElementById('reviewImage');
      const read = () => { const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight; const x = c.getContext('2d'); x.drawImage(i, 0, 0);
        const px = (fx, fy) => Array.from(x.getImageData(Math.floor(c.width * fx), Math.floor(c.height * fy), 1, 1).data).slice(0, 3);
        resolve({ w: c.width, h: c.height, tl: px(0.1, 0.1), tr: px(0.9, 0.1), bl: px(0.1, 0.9), br: px(0.9, 0.9) }); };
      if (i.complete && i.naturalWidth) read(); else i.onload = read;
      setTimeout(() => resolve({ w: 0, h: 0, tl: [], tr: [], bl: [], br: [], none: 'no photo was taken' }), 5000);   // never wait forever
    }));
    const expectW = Math.round(view.w / (view.h / 360) / 2), expectH = 180;   // the view measured before the shot (the camera closes after it)
    ok('shot: exactly the window the viewfinder showed (cover crop and 2x zoom), not the whole frame', Math.abs(shot.w - expectW) <= 1 && shot.h === expectH
      && shot.tl.join() === '255,0,0' && shot.tr.join() === '0,255,0' && shot.bl.join() === '0,0,255' && shot.br.join() === '255,255,0', JSON.stringify({ shot, expectW, expectH }));
    ok('shot: the handles start at the full edge of the frame', (await pV.getAttribute('#cropPolygon', 'points')) === `0,0 ${shot.w},0 ${shot.w},${shot.h} 0,${shot.h}`, await pV.getAttribute('#cropPolygon', 'points'));
    ok('shot: no copy of the photo is left in the capture canvas', (await pV.$eval('#captureCanvas', c => c.width + c.height)) === 0);
    await pV.click('#snapCardBtn'); await pV.waitForTimeout(200);
    ok('Snap to card on a photo with no card in it leaves the handles alone and says so', (await pV.textContent('#toastMessage')).includes('No card edges found') && (await pV.getAttribute('#cropPolygon', 'points')) === `0,0 ${shot.w},0 ${shot.w},${shot.h} 0,${shot.h}`, await pV.textContent('#toastMessage'));
    // Retake after a camera shot opens the camera again; Cancel drops the photo
    await pV.evaluate(() => document.getElementById('retakePhotoBtn').classList.remove('hidden'));
    await pV.click('#retakePhotoBtn'); await pV.waitForTimeout(300);
    ok('Retake after a camera shot opens the camera again and drops the old photo', await pV.isVisible('#cameraPanel') && !(await pV.isVisible('#captureReview')) && !(await pV.getAttribute('#reviewImage', 'src')));
    // A press before the camera's first picture (the video has no size yet) waits for it instead of taking a black photo
    await pV.evaluate(() => Object.defineProperty(document.getElementById('cameraStream'), 'videoWidth', { configurable: true, get: () => 0 }));
    await pV.click('#captureBtn'); await pV.waitForTimeout(1800);
    ok('shutter before the first picture: no photo, the camera stays open and a toast says it is still starting', await pV.isVisible('#cameraPanel') && !(await pV.isVisible('#captureReview'))
      && (await pV.textContent('#toastMessage')).includes('still starting'), await pV.textContent('#toastMessage'));
    await pV.click('#captureBtn'); await pV.waitForTimeout(200);
    const heldBack = await pV.isVisible('#cameraPanel') && !(await pV.isVisible('#captureReview'));
    await pV.evaluate(() => { const v = document.getElementById('cameraStream'); delete v.videoWidth; v.dispatchEvent(new Event('loadeddata')); });
    await pV.waitForSelector('#captureReview', { state: 'visible', timeout: 5000 }).catch(() => {});
    ok('shutter before the first picture: the shot is taken as soon as the picture comes', heldBack && await pV.isVisible('#captureReview') && !(await pV.isVisible('#cameraPanel')));
    await pV.evaluate(() => document.getElementById('retakePhotoBtn').classList.remove('hidden'));
    await pV.click('#retakePhotoBtn'); await pV.waitForTimeout(300);
    // Closing the camera in the middle of a burst drops every frame: no photo, nothing left behind
    await pV.waitForFunction(() => document.getElementById('cameraStream').videoWidth > 0, null, { timeout: 5000 }).catch(() => {});
    await pV.evaluate(() => { document.getElementById('captureBtn').click(); setTimeout(() => document.getElementById('stopCameraBtn').click(), 150); });
    await pV.waitForTimeout(1500);
    ok('Smart burst: closing the camera mid-burst makes no photo and leaves nothing in the capture canvas', !(await pV.isVisible('#captureReview')) && !(await pV.getAttribute('#reviewImage', 'src'))
      && (await pV.$eval('#captureCanvas', c => c.width + c.height)) === 0 && (await pV.evaluate(() => document.getElementById('cameraPanel').classList.contains('hidden'))));
    await pV.click('#startCameraBtn').catch(() => {}); await pV.waitForTimeout(500);
    await pV.click('#stopCameraBtn');
    ok('Close camera stops the feed', await pV.evaluate(() => document.getElementById('cameraStream').srcObject === null && document.getElementById('cameraPanel').classList.contains('hidden')));
    }
    }
    // Scan mode (raven575 11-16): a made-up card on a plain table. The outline follows its edges, Scan shows, and Scan crops
    // to the card and shows it straightened to check (raven575 12-28: Looks good or Adjust corners). The crop step fits above the dock (Android run 11-16: X and OK sat under it).
    {
      const ctxS = await browser.newContext({ viewport: { width: 412, height: 800 } });
      await ctxS.addInitScript(() => {
        const fake = async () => {
          const c = document.createElement('canvas'); c.width = 640; c.height = 480; const x = c.getContext('2d');
          const draw = () => { x.fillStyle = '#3b3f46'; x.fillRect(0, 0, 640, 480); x.fillStyle = '#f7f7f2'; x.fillRect(150, 150, 340, 196);
            x.fillStyle = '#111'; x.font = 'bold 28px sans-serif'; x.fillText('Alex Sample', 180, 205); x.font = '20px sans-serif'; x.fillText('555-0100', 180, 250); x.fillText('alex@example.com', 180, 285); };
          draw(); setInterval(draw, 200);
          return c.captureStream(5);
        };
        try { Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: fake } }); } catch (e) {}
      });
      const pS = await ctxS.newPage();
      const errorsS = []; pS.on('pageerror', e => errorsS.push(e.message));
      await pS.goto(ORIGIN); await pS.waitForTimeout(500);
      await pS.click('#startCameraBtn').catch(() => {});
      await pS.waitForSelector('#scanBtn', { state: 'visible', timeout: 8000 }).catch(() => {});
      const live = await pS.evaluate(() => ({ scan: !!document.getElementById('scanBtn').offsetParent, pts: document.querySelector('#scanOutline polygon').getAttribute('points'),
        outline: !document.getElementById('scanOutline').classList.contains('hidden'), frame: document.getElementById('cardFrame').dataset.orientation, hint: document.getElementById('camHint').textContent }));
      ok('scan: with a card in view the outline is drawn round its edges and Scan shows', live.scan && live.outline && live.pts.split(' ').length === 4, JSON.stringify(live));
      ok('scan: the frame turns wide to match a card held wide, even in a tall viewfinder', live.frame === 'landscape', JSON.stringify(live));
      // (HQ-0479 p2/p3: where the made-up card is small in this engine's viewfinder, the hint asks to move closer instead)
      ok('shutter tip: the first camera start explains the green shutter in the hint', /Green shutter = card found|Hold still, then tap the shutter|Move closer: fill the corners with the card/.test(live.hint), live.hint);
      await pS.click('#scanBtn');
      // Wait for the app's own answer, not a fixed clock: reading starts (the Read screen), or the crop step says it found
      // no edges. The iPhone profile runs about twice as slow as desktop WebKit, and its burst, PNG and snap once ran past
      // 8 s (PR run 45035471345: captured, on the crop step, corners still at the full photo, no answer yet).
      const SCAN_NO_EDGES = 'Couldn\'t find the card\'s edges';
      const scanStart = Date.now();
      await pS.waitForFunction((noEdges) => document.documentElement.dataset.card === 'read' || !document.getElementById('snapConfirm').classList.contains('hidden') || (document.getElementById('toastMessage') || {}).textContent?.includes(noEdges), SCAN_NO_EDGES, { timeout: 30000 }).catch(() => {});
      // The check after the snap (raven575 12-28): the card as it will be read, Looks good or Adjust corners
      const check = await pS.evaluate(() => { const p = document.getElementById('snapPreview'); return { open: !document.getElementById('snapConfirm').classList.contains('hidden'),
        w: p.naturalWidth, h: p.naturalHeight, cropHidden: getComputedStyle(document.getElementById('cropStage')).display === 'none', card: document.documentElement.dataset.card,
        ok: document.getElementById('snapOkBtn').getBoundingClientRect().height, adjust: document.getElementById('snapAdjustBtn').getBoundingClientRect().height }; });
      ok('scan check: after the snap the straightened card shows (wide, about 3.5 : 2) with Looks good and Adjust corners, 48 px tall, before any reading', check.open && check.card === 'capture' && check.cropHidden
        && Math.abs(check.w / check.h - 1.75) < 0.1 && check.ok >= 48 && check.adjust >= 48, JSON.stringify(check));
      await pS.click('#snapAdjustBtn');
      const adjusted = await pS.evaluate(() => ({ open: !document.getElementById('snapConfirm').classList.contains('hidden'), crop: getComputedStyle(document.getElementById('cropStage')).display !== 'none',
        handles: Array.from(document.querySelectorAll('.crop-handle')).filter(h => h.offsetParent).length, card: document.documentElement.dataset.card }));
      ok('scan check: Adjust corners shows the photo with its four corners to drag, and reads nothing', !adjusted.open && adjusted.crop && adjusted.handles === 4 && adjusted.card === 'capture', JSON.stringify(adjusted));
      await pS.click('#runOcrBtn');
      await pS.waitForFunction(() => document.documentElement.dataset.card === 'read', null, { timeout: 30000 }).catch(() => {});
      const scanned = await pS.evaluate(() => ({ card: document.documentElement.dataset.card, log: document.getElementById('eventLog').textContent, pts: document.getElementById('cropPolygon').getAttribute('points'),
        w: document.getElementById('reviewImage').naturalWidth, h: document.getElementById('reviewImage').naturalHeight, toast: (document.getElementById('toastMessage') || {}).textContent || '',
        // What the photo holds, as a 16 x 12 grid of brightness (0-f): the made-up card shows as a light block on a dark
        // table. iPhone plain-edition runs (job 137352666612) found no edges in the photo while the live outline had.
        grid: (() => { const i = document.getElementById('reviewImage'); if (!i.naturalWidth) return '';
          const c = document.createElement('canvas'); c.width = 16; c.height = 12; const x = c.getContext('2d'); x.drawImage(i, 0, 0, 16, 12);
          const d = x.getImageData(0, 0, 16, 12).data, rows = [];
          for (let y = 0; y < 12; y++) { let r = ''; for (let k = 0; k < 16; k++) { const o = (y * 16 + k) * 4; r += Math.min(15, Math.round((d[o] + d[o + 1] + d[o + 2]) / 3 / 17)).toString(16); } rows.push(r); }
          return rows.join(' '); })() }));
      scanned.ms = Date.now() - scanStart;
      // When the snap found no edges, press Snap to card once more on the same photo: snapLater true means the photo was
      // fine and the first snap read it too early (PR #65 iPhone job 137430389794: a clear card, yet no edges).
      if (scanned.card !== 'read' && scanned.w) scanned.snapLater = await pS.evaluate(async () => { const before = document.getElementById('cropPolygon').getAttribute('points');
        const b = document.getElementById('snapCardBtn'); if (!b) return 'no button'; b.click(); await new Promise(r => setTimeout(r, 50));
        return document.getElementById('cropPolygon').getAttribute('points') !== before; }).catch(e => String(e));
      ok('scan: Scan takes the burst, snaps the corners to the card, and OK after adjusting reads it', scanned.card === 'read' && /SCAN: best of \d+ frames/.test(scanned.log) && scanned.pts !== `0,0 ${scanned.w},0 ${scanned.w},${scanned.h} 0,${scanned.h}`, JSON.stringify(scanned));
      await ctxS.close();
      // The crop step on a phone with a tall photo: Cancel and OK sit above the dock
      const ctxF = await browser.newContext({ viewport: { width: 412, height: 800 } });
      const pF = await ctxF.newPage(); await pF.goto(ORIGIN); await pF.waitForTimeout(500);
      const tall = await pF.evaluate(() => { const c = document.createElement('canvas'); c.width = 900; c.height = 1200; const x = c.getContext('2d'); x.fillStyle = '#556'; x.fillRect(0, 0, 900, 1200); x.fillStyle = '#fff'; x.fillRect(200, 300, 500, 600); return c.toDataURL('image/png').split(',')[1]; });
      await pF.setInputFiles('#imageUpload', { name: 'tall.png', mimeType: 'image/png', buffer: Buffer.from(tall, 'base64') }); await pF.waitForTimeout(600);
      const fit = await pF.evaluate(() => { const b = s => document.querySelector(s).getBoundingClientRect(); return { ok: Math.round(b('#runOcrBtn').bottom), cancel: Math.round(b('#cancelReviewBtn').bottom), dock: Math.round(b('.vcge-dock').top) }; });
      ok('crop step: with a tall photo on a phone, Cancel and OK sit fully above the dock (Android run 11-16)', fit.ok <= fit.dock && fit.cancel <= fit.dock, JSON.stringify(fit));
      await ctxF.close();
      ok('scan: no page errors', errorsS.length === 0, errorsS.join(' | '));
      // Quick Scan (raven575 11-24): ?quick opens the camera with no press; the photo takes itself once the made-up card
      // holds still, is read, and the contact leaves through MOD08's .vcf hatch with no review step; then the card is wiped.
      {
        const ctxQ = await browser.newContext({ viewport: { width: 412, height: 800 }, acceptDownloads: true });
        await ctxQ.addInitScript(() => {
          const fake = async () => {
            const c = document.createElement('canvas'); c.width = 640; c.height = 480; const x = c.getContext('2d');
            const draw = () => { x.fillStyle = '#3b3f46'; x.fillRect(0, 0, 640, 480); x.fillStyle = '#f7f7f2'; x.fillRect(150, 150, 340, 196);
              x.fillStyle = '#111'; x.font = 'bold 28px sans-serif'; x.fillText('Alex Sample', 180, 205); x.font = '20px sans-serif'; x.fillText('555-0100', 180, 250); x.fillText('alex@example.com', 180, 285); };
            draw(); setInterval(draw, 200);
            return c.captureStream(5);
          };
          try { Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: fake } }); } catch (e) {}
        });
        const pQ = await ctxQ.newPage();
        const errorsQ = []; pQ.on('pageerror', e => errorsQ.push(e.message));
        const download = pQ.waitForEvent('download', { timeout: 90000 }).catch(() => null);
        await pQ.goto(`${ORIGIN}?quick`);
        await pQ.waitForSelector('#cameraPanel:not(.hidden)', { timeout: 8000 }).catch(() => {});
        const opened = await pQ.evaluate(() => ({ quick: document.documentElement.dataset.quick, url: location.search, camera: !document.getElementById('cameraPanel').classList.contains('hidden') }));
        ok('quick scan: ?quick opens the camera straight away, and the word comes off the address', opened.quick === 'on' && opened.camera && opened.url === '', JSON.stringify(opened));
        const pilots = await pQ.evaluate(() => [...document.querySelectorAll('#scanPro .scan-pro-pilot')].map(e => getComputedStyle(e).display));
        ok(`scan like a pro: Iris's cat and "Iris says" ${EDITION_PLAIN ? 'stay hidden in the plain edition' : 'show in the main edition'}`, pilots.length === 2 && pilots.every(d => EDITION_PLAIN ? d === 'none' : d !== 'none'), pilots.join());
        ok('scan like a pro: the help strip steps aside while the camera is live, so the viewfinder keeps its room', await pQ.evaluate(() => getComputedStyle(document.getElementById('scanPro')).display === 'none'));
        await pQ.waitForFunction(() => /the photo takes itself/.test(document.getElementById('camHint').textContent), null, { timeout: 8000 }).catch(() => {});
        ok('quick scan: the hint says the photo takes itself once the card is found', /Hold still: the photo takes itself/.test(await pQ.textContent('#camHint')));
        // Check it (raven575, 2026-12-01: Quick Scan always checks first): one page, a row per field, ✓ and ✗ on each
        const checkShown = await pQ.waitForSelector('#checkItSheet:not(.hidden)', { timeout: 90000 }).then(() => true, () => false);
        const rows = await pQ.evaluate(() => [...document.querySelectorAll('#checkItList .check-it-row')].map(r => ({ key: r.dataset.key, value: r.querySelector('.check-it-value').textContent,
          ok: !!r.querySelector('.check-it-ok'), fix: !!r.querySelector('.check-it-fix') })));
        ok('check it: the photo takes itself, is read, and Check it lists what was read, each row with ✓ and ✗, nothing sent yet',
          checkShown && rows.length >= 2 && rows.every(r => r.ok && r.fix) && rows.some(r => /Alex|alex@example\.com|555/.test(r.value)), JSON.stringify(rows) + (checkShown ? '' : ' ' + JSON.stringify(await pQ.evaluate(() => ({
            sheet: document.getElementById('checkItSheet').className, quick: document.documentElement.dataset.quick || '', review: !document.getElementById('cropReviewModal').classList.contains('hidden'),
            camera: !document.getElementById('cameraPanel').classList.contains('hidden'), toast: (document.getElementById('toastMessage') || {}).textContent || '',
            first: (document.getElementById('firstName') || {}).value || '', locked: document.documentElement.dataset.locked || '' }))) + ' errors: ' + errorsQ.join(' | ')));
        // ✗ on the email: it opens in place; the fix is kept
        const emailRow = rows.findIndex(r => /^emails\./.test(r.key));
        if (emailRow >= 0) {
          await pQ.click(`#checkItList .check-it-row:nth-child(${emailRow + 1}) .check-it-fix`);
          await pQ.fill('#checkItList .check-it-input', 'alex.fixed@example.com');
          await pQ.click('#checkItList .check-it-done');
        }
        const fixedRow = await pQ.evaluate(() => [...document.querySelectorAll('#checkItList .check-it-value')].map(v => v.textContent).join('|'));
        ok('check it: ✗ opens the line in place and the fix is kept', emailRow < 0 || /alex\.fixed@example\.com/.test(fixedRow), `${emailRow} ${fixedRow}`);
        await pQ.click('#checkItSaveBtn');
        const dl = await download;
        const vcf = dl ? await dl.createReadStream().then(st => new Promise(res => { let t = ''; st.on('data', d => { t += d; }); st.on('end', () => res(t)); })) : '';
        ok('check it: Save to my phone sends the checked contact out through MOD08 (a .vcf here)', !!dl && /\.vcf$/.test(dl.suggestedFilename()) && /BEGIN:VCARD/.test(vcf) && /5550100|555-0100|alex|Alex/i.test(vcf)
          && (emailRow < 0 || /alex\.fixed@example\.com/.test(vcf)), dl ? `${dl.suggestedFilename()} ${vcf.slice(0, 300)}` : 'no download');
        await pQ.waitForFunction(() => !document.documentElement.dataset.quick && document.getElementById('firstName').value === '' && !document.getElementById('reviewImage').getAttribute('src'), null, { timeout: 8000 }).catch(() => {});
        const after = await pQ.evaluate(() => ({ quick: document.documentElement.dataset.quick || '', first: document.getElementById('firstName').value, photo: document.getElementById('reviewImage').getAttribute('src') || '',
          toast: (document.getElementById('toastMessage') || {}).textContent || '' }));
        ok('quick scan: after the hand-off the card and photo are wiped, Check it is closed and Quick Scan ends', after.quick === '' && after.first === '' && after.photo === '' && await pQ.evaluate(() => document.getElementById('checkItSheet').classList.contains('hidden')), JSON.stringify(after));
        // The iPhone home-screen page (quick.html): no script; it sends the icon's press straight into Quick Scan
        const pQ2 = await ctxQ.newPage();
        await pQ2.goto(`${ORIGIN}quick.html`);
        await pQ2.waitForFunction(() => document.documentElement.dataset.quick === 'on', null, { timeout: 10000 }).catch(() => {});
        const home = await pQ2.evaluate(() => ({ quick: document.documentElement.dataset.quick || '', path: location.pathname + location.search }));
        ok('quick scan: the iPhone home-screen page (quick.html) opens vCGE straight into Quick Scan', home.quick === 'on' && home.path === '/', JSON.stringify(home));
        await pQ2.close();
        ok('quick scan: no page errors', errorsQ.length === 0, errorsQ.join(' | '));
        await ctxQ.close();
      }
    }
    await pV.setInputFiles('#imageUpload', await renderCardImage(pV)); await pV.waitForTimeout(300);
    ok('upload: the handles start at the full photo', await pV.isVisible('#captureReview') && (await pV.getAttribute('#cropPolygon', 'points')) === '0,0 1050,0 1050,600 0,600');
    await pV.mouse.move(1, 1);   // (the pointer rests off the buttons, so OK shows its own green, not its hover green)
    ok('crop step: Rotate left, Rotate right, Snap to card, Cancel and a green OK (no Handwritten: found by itself, 12-15); OK is the only green one', (await pV.$$eval('#captureActions button', bs => bs.filter(b => b.offsetParent).map(b => b.textContent.trim()))).join('|') === 'Left|Right|Snap to card|Cancel|OK'
      && (await pV.getAttribute('#rotateLeftBtn', 'aria-label')).includes('counter-clockwise') && (await pV.getAttribute('#rotateRightBtn', 'aria-label')).includes(', clockwise')
      && await pV.$eval('#runOcrBtn', b => getComputedStyle(b).backgroundColor === 'rgb(22, 163, 74)'));
    // Finding 52: a two-finger pinch on the photo zooms the photo like a camera; the page, the buttons and the handles keep
    // their size; the corners do not move. At the whole photo a swipe is still the deck's (touch-action pan-x pan-y).
    await deckSettled(pV);
    // A new size for the photo puts the view back to the whole photo (cropEditor.js, its ResizeObserver). On the iPhone
    // profile WebKit can deliver the last size change of the new photo's layout after the pinch, which then undid the
    // zoom before the pan (main run 45035284962: before and after both ""). So the pinch waits until the photo has kept one
    // size for a few frames, and the size is logged from here on: a change during the pinch or pan shows in the details.
    await pV.evaluate(() => new Promise((done) => {
      const v = document.getElementById('cropView'), log = window.__cropSizes = [];
      new ResizeObserver(() => log.push(`${Math.round(performance.now())} ms ${v.offsetWidth}x${v.offsetHeight}`)).observe(v);
      let last = '', same = 0, frames = 0;
      const tick = () => { const now = `${v.offsetWidth}x${v.offsetHeight}`; same = now === last ? same + 1 : 0; last = now;
        if (same >= 3 || ++frames > 120) done(); else requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    }));
    const okBefore = await box('#runOcrBtn');
    const actionAtFit = await pV.$eval('#cropStage', s => getComputedStyle(s).touchAction);
    const pinch = await pV.evaluate(() => {
      const img = document.getElementById('reviewImage'), r = img.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const fire = (type, id, x, y) => img.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', isPrimary: id === 1, clientX: x, clientY: y, bubbles: true, cancelable: true }));
      fire('pointerdown', 1, cx - 20, cy); fire('pointerdown', 2, cx + 20, cy);
      for (let d = 25; d <= 40; d += 5) { fire('pointermove', 1, cx - d, cy); fire('pointermove', 2, cx + d, cy); }
      const v = document.getElementById('cropView');
      const out = { scale: Number(v.style.getPropertyValue('--crop-scale')), zoomed: document.getElementById('cropStage').dataset.zoomed, action: getComputedStyle(document.getElementById('cropStage')).touchAction,
        handle: document.querySelector('#cropStage [data-corner="0"]').getBoundingClientRect().width, page: window.visualViewport ? window.visualViewport.scale : 1 };
      fire('pointerup', 1, cx - 40, cy); fire('pointerup', 2, cx + 40, cy);
      return out;
    });
    const okAfter = await box('#runOcrBtn');
    ok('pinch on the photo zooms the photo (two fingers 40 px apart -> 80 px: twice the size)', Math.abs(pinch.scale - 2) < 0.01 && pinch.zoomed === '1', JSON.stringify(pinch));
    ok('pinch on the photo: the page does not zoom and the buttons and handles keep their size', pinch.page === 1 && Math.abs(pinch.handle - 24) < 1 && okAfter.w === okBefore.w && okAfter.h === okBefore.h, JSON.stringify({ pinch, okBefore, okAfter }));
    ok('pinch on the photo: the corners stay where they were', (await pV.getAttribute('#cropPolygon', 'points')) === '0,0 1050,0 1050,600 0,600');
    ok('the photo takes every touch only while zoomed; at the whole photo a swipe still moves the deck', actionAtFit === 'pan-x pan-y' && pinch.action === 'none', `${actionAtFit} / ${pinch.action}`);
    // One finger pans the zoomed photo
    const panned = await pV.evaluate(() => {
      const img = document.getElementById('reviewImage'), r = img.getBoundingClientRect(), v = document.getElementById('cropView'), before = v.style.transform;
      const fire = (type, x, y) => img.dispatchEvent(new PointerEvent(type, { pointerId: 3, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, bubbles: true, cancelable: true }));
      fire('pointerdown', r.left + r.width / 2, r.top + r.height / 2); fire('pointermove', r.left + r.width / 2 + 30, r.top + r.height / 2 + 10); fire('pointerup', r.left + r.width / 2 + 30, r.top + r.height / 2 + 10);
      return { before, after: v.style.transform, sizes: window.__cropSizes.slice(-6) };
    });
    // (the scale is the pinch's, which the check above takes to 0.01: Firefox rounds touch points to 1/60 px, so 1.99996)
    const pannedScale = Number((/scale\(([\d.]+)\)/.exec(panned.after) || [])[1]);
    ok('one finger pans the zoomed photo', panned.before !== panned.after && Math.abs(pannedScale - 2) < 0.01 && Math.abs(pannedScale - pinch.scale) < 1e-4, JSON.stringify(panned));
    // A fast pinch past 6x turns back at once (raven575, Chrome on Android, 2026-10-22: a fast pinch "won't let you zoom
    // all the way back out"): 20 px apart -> 240 px asks for 12x and stops at 6x; back to 120 px is half of that, 3x
    const overshoot = await pV.evaluate(() => {
      const img = document.getElementById('reviewImage'), r = img.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2, v = document.getElementById('cropView');
      const fire = (type, id, d) => img.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', isPrimary: id === 11, clientX: cx + (id === 11 ? -d : d), clientY: cy, bubbles: true, cancelable: true }));
      const scale = () => Number(v.style.getPropertyValue('--crop-scale'));
      fire('pointerdown', 11, 10); fire('pointerdown', 12, 10);
      fire('pointermove', 11, 120); fire('pointermove', 12, 120);
      const top = scale();
      fire('pointermove', 11, 60); fire('pointermove', 12, 60);
      const back = scale();
      fire('pointerup', 11, 60); fire('pointerup', 12, 60);
      return { top, back };
    });
    ok('a pinch past 6x zooms back as soon as the fingers turn back (12x asked, held at 6x, half way back is 3x)', overshoot.top === 6 && Math.abs(overshoot.back - 3) < 0.01, JSON.stringify(overshoot));
    // At the whole photo, a pinch whose first finger moves before the second lands still zooms: Chrome takes that finger
    // as a scroll and cancels its pointer, so the pinch is followed from the touches (real touches: Chrome-family only)
    await pV.evaluate(() => document.getElementById('cropStage').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    await pV.waitForFunction(() => document.getElementById('cropView').style.transform === '');
    if (ENGINE === 'chromium') {
      await pV.locator('#cropStage').scrollIntoViewIfNeeded();
      const cdpP = await ctxV.newCDPSession(pV);
      const ib = await pV.locator('#reviewImage').boundingBox(), px = ib.x + ib.width / 2, py = ib.y + ib.height / 2;
      const touch = (type, pts) => cdpP.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i + 1 })) });
      await touch('touchStart', [[px - 20, py]]);
      for (let i = 1; i <= 3; i++) await touch('touchMove', [[px - 20 - 10 * i, py - 10 * i]]);
      await touch('touchStart', [[px - 50, py - 30], [px + 20, py]]);
      for (let i = 1; i <= 4; i++) await touch('touchMove', [[px - 50 - 20 * i, py - 30], [px + 20 + 20 * i, py]]);
      await touch('touchEnd', []); await pV.waitForTimeout(200);
      const late = await pV.$eval('#cropView', v => Number(v.style.getPropertyValue('--crop-scale')));
      ok('at the whole photo, a fast pinch whose first finger moves before the second lands still zooms the photo; the corners stay put', late > 1.5
        && (await pV.getAttribute('#cropPolygon', 'points')) === '0,0 1050,0 1050,600 0,600', String(late));
      await cdpP.detach();
    } else notRunHere('at the whole photo, a fast pinch whose first finger moves before the second lands still zooms the photo; the corners stay put', 'real touches are sent through Chrome\'s DevTools protocol');
    await pV.click('#cancelReviewBtn');
    ok('Cancel on the crop step drops the photo and goes back to Take or Upload', !(await pV.isVisible('#captureReview')) && !(await pV.getAttribute('#reviewImage', 'src')) && await pV.isVisible('#startCameraBtn'));

    if (noFeed) notRunHere('left-hand viewfinder and reduce-motion zoom (2 checks)', `this engine has no ${noFeed} for a test camera`);
    else {
    // Left hand (Settings): the shutter moves to the left and the fader to the right, still 48 px from the edge
    await pV.click('#navSettings'); await setHand(pV, true); await pV.keyboard.press('Escape'); await pV.waitForTimeout(200);
    await pV.click('#startCameraBtn'); await pV.waitForTimeout(400);
    if (!(await pV.isVisible('#cameraPanel'))) ok('left-hand viewfinder and reduce-motion zoom (2 checks)', false, `not tried: the camera never started: ${await pV.textContent('#eventLog')}`);
    else {
    const photoL = await box('#uploadPhotoBtn'), flipL = await box('#switchCameraBtn'), shutterL = await box('#captureBtn'), viewL = await box('#viewfinderArea');
    ok('left hand: Photo and Flip swap sides (Flip on the left), the shutter stays in the middle', flipL.r < shutterL.l && photoL.l > shutterL.r && Math.abs((shutterL.l + shutterL.r) / 2 - (viewL.l + viewL.r) / 2) < 2, JSON.stringify({ photoL, flipL, shutterL }));
    await pV.click('#navSettings'); await setHand(pV, false); await pV.keyboard.press('Escape');
    await pV.evaluate(() => localStorage.clear());
    // Reduce motion: zoom applies at once
    await pV.emulateMedia({ reducedMotion: 'reduce' });
    await pV.evaluate(() => { const s = document.getElementById('zoomSlider'); s.value = '3'; s.dispatchEvent(new Event('input', { bubbles: true })); });
    ok('reduce motion: the zoom lands at once', (await pV.textContent('#zoomDisplay')) === '3.0x');
    await pV.emulateMedia({ reducedMotion: null });
    await pV.click('#stopCameraBtn');
    }
    }
    // An upload is not a photo being taken, so it makes no sound
    await pV.evaluate(() => { window.__clicks.length = 0; });
    await pV.setInputFiles('#imageUpload', await renderCardImage(pV)); await pV.waitForTimeout(400);
    ok('upload: a photo from the picker opens the crop step without a sound', await pV.isVisible('#captureReview') && (await pV.evaluate(() => window.__clicks.length)) === 0, await pV.evaluate(() => JSON.stringify(window.__clicks)));
    ok('capture card: no page errors', errorsV.length === 0, errorsV.join(' | '));
    await ctxV.close();
  }

  // MOD03 cute touches (approved 2026-10-21): paw crop handles with a corner dot (C1), the lynx-eye shutter (C2), Iris
  // peeking on the empty Capture card with one wink (C3), paw dots by MOD04's "Photo 2 of 3" (C9). Branded only.
  {
    const ctxI = await newContext({ viewport: { width: 390, height: 844 } });
    const pI = await ctxI.newPage();
    const errorsI = [];
    pI.on('pageerror', e => errorsI.push(e.message));
    await pI.goto(ORIGIN); await pI.waitForTimeout(400);
    const pseudo = (sel, which, prop) => pI.$eval(sel, (el, [w, p]) => getComputedStyle(el, w)[p], [which, prop]);
    const winking = () => pI.$eval('#capIris', el => el.classList.contains('wink'));
    // The shutter (raven575, 2026-10-24), both editions: red at rest, filled green while pressed, a faint camera pressed
    // into it; in colour-blind mode a press also grows a ring and lights the camera. The viewfinder is shown without a
    // camera, under reduce motion, so the 0.15 s fill lands at once and these are its end states.
    const shutterLook = () => pI.evaluate(() => { const b = document.getElementById('captureBtn'), i = b.querySelector('.cap-shutter-icon');
      return { fill: getComputedStyle(b, '::before').transform, ease: getComputedStyle(b, '::before').transitionDuration, icon: getComputedStyle(i).color, href: i.querySelector('use').getAttribute('href'), ring: getComputedStyle(b).boxShadow }; });
    const fillEase = (await shutterLook()).ease;
    await pI.emulateMedia({ reducedMotion: 'reduce' });
    await pI.evaluate(() => document.getElementById('cameraPanel').classList.remove('hidden'));
    const atRest = await shutterLook();
    await pI.$eval('#captureBtn', b => { b.dataset.pressed = '1'; });
    const held = await shutterLook();
    await pI.evaluate(() => { document.documentElement.dataset.cb = '1'; });
    const heldCb = await shutterLook();
    await pI.evaluate(() => { delete document.documentElement.dataset.cb; });
    await pI.$eval('#captureBtn', b => { delete b.dataset.pressed; });
    await pI.evaluate(() => document.getElementById('cameraPanel').classList.add('hidden'));
    await pI.emulateMedia({ reducedMotion: 'no-preference' });
    ok('the shutter is red with a faint camera pressed into it, and fills green from the middle in 0.15 s while pressed', fillEase === '0.15s' && atRest.fill === 'matrix(0, 0, 0, 0, 0, 0)' && held.fill === 'matrix(1, 0, 0, 1, 0, 0)'
      && atRest.href.endsWith('#camera') && atRest.icon === 'rgb(187, 32, 32)' && held.icon === 'rgb(19, 137, 63)', JSON.stringify({ fillEase, atRest, held }));
    ok('colour-blind mode: a press also grows a ring round the shutter and lights the camera white', heldCb.icon === 'rgb(255, 255, 255)' && heldCb.ring !== held.ring && /255, 255, 255/.test(heldCb.ring), JSON.stringify(heldCb));
    if (EDITION_PLAIN) {
      ok('plain: no Iris on the Capture card', !(await pI.isVisible('#capIris')));
      ok('plain: the shutter has no lynx ear on its rim', (await pseudo('#captureBtn', '::after', 'content')) === 'none');
      await pI.evaluate(() => document.getElementById('cameraPanel').classList.remove('hidden'));
      await pI.$eval('#captureBtn', b => { b.dataset.pressed = '1'; });
      const plainCheck = await pI.$eval('#captureBtn .cap-shutter-check', el => getComputedStyle(el).display);
      await pI.$eval('#captureBtn', b => { delete b.dataset.pressed; });
      await pI.evaluate(() => document.getElementById('cameraPanel').classList.add('hidden'));
      ok('plain: no flair (no lynx peek in the viewfinder, no capture rim, no check mark on the pressed shutter)', (await pseudo('#viewfinderArea', '::after', 'content')) === 'none'
        && (await pseudo('#cropStage', '::after', 'content')) === 'none' && plainCheck === 'none', plainCheck);
      await pI.evaluate(() => { const n = document.getElementById('photoCountNote'); n.dataset.photo = '2'; n.dataset.of = '3'; });
      ok('plain: no paw dots by the photo count', (await pseudo('#photoCountNote', '::before', 'content')) === 'none');
    } else {
      const irisBox = await pI.$eval('#capIris', el => { const r = el.getBoundingClientRect(), c = document.getElementById('startCameraBtn').getBoundingClientRect(), v = document.getElementById('viewfinderArea').getBoundingClientRect();
        return { h: r.height, above: r.bottom <= c.top + 1, inside: r.top >= v.top && r.bottom <= v.bottom }; });
      ok('Iris peeks over a card in the empty viewfinder, above Start the camera', await pI.isVisible('#capIris') && irisBox.h > 30 && irisBox.above && irisBox.inside, JSON.stringify(irisBox));
      ok('the camera screen\'s Iris is Creative\'s, the same drawing as the tour\'s (raven575 2026-11-11: the characters match)', !!(await pI.$('#capIris .o-01-scan-iris')));
      // Her slow sway runs only while Capture is in front (the deck hides the other screens, so nothing moves behind them)
      const sways = () => pI.evaluate(() => document.getAnimations().filter(a => a.playState === 'running' && /^s-/.test(a.animationName || '')).map(a => a.animationName));
      const onCapture = await sways();
      await pI.$eval(DOCK.card, b => b.click()); await deckSettled(pI); await pI.waitForTimeout(200);
      const onCard = await sways();
      await pI.$eval(DOCK.capture, b => b.click()); await deckSettled(pI); await pI.waitForTimeout(200);
      const backOnCapture = await sways();
      ok('Iris sways only while Capture is in front: no pilot drawing moves behind the Card screen', onCapture.includes('s-01-scan-iris') && onCard.length === 0 && backOnCapture.includes('s-01-scan-iris'),
        JSON.stringify({ onCapture, onCard, backOnCapture }));
      await pI.click('#capIris');
      const wunk = await winking();
      await pI.waitForTimeout(900);
      ok(SHELVED ? '0.8 shelf: a tap on Iris does not wink' : 'a tap on Iris winks one eye once, then she is still again', wunk === !SHELVED && !(await winking()));
      await pI.emulateMedia({ reducedMotion: 'reduce' });
      await pI.click('#capIris');
      ok('reduce motion: no wink', !(await winking()));
      await pI.emulateMedia({ reducedMotion: 'no-preference' });

      // C2 now: Iris's cameo on the red shutter, a still lynx ear with a dark tuft on the rim (raven575 chose the ear, 2026-10-24)
      const ear = await pI.$eval('#captureBtn', b => { const s = getComputedStyle(b, '::after'); return { content: s.content, clip: s.clipPath, top: parseFloat(s.top), bg: s.backgroundImage, anim: s.animationName }; });
      ok('the shutter has a still lynx ear with a dark tuft on its rim (Iris\'s cameo)', ear.content !== 'none' && /polygon/.test(ear.clip) && ear.top < 0 && /63, 42, 23/.test(ear.bg) && ear.anim === 'none', JSON.stringify(ear));

      // Capture card flair (raven575 approved 2026-10-24, from 🦎 Flipside): a still lynx peek, a rim that fades in once
      // over 0.6 s when a photo lands, and a check mark on the held shutter. Still pictures and one fade, nothing loops.
      const peek = await pI.$eval('#viewfinderArea', v => { const s = getComputedStyle(v, '::after'); return { content: s.content, img: s.backgroundImage.slice(0, 30), anim: s.animationName, touch: s.pointerEvents, bottom: s.bottom }; });
      ok('flair: Iris peeks still from the viewfinder\'s lower corner and lets touches through', peek.content !== 'none' && /svg/.test(peek.img) && peek.anim === 'none' && peek.touch === 'none' && peek.bottom === '0px', JSON.stringify(peek));
      const rim = () => pI.$eval('#cropStage', st => { const s = getComputedStyle(st, '::after'); return { name: s.animationName, ms: s.animationDuration, count: s.animationIterationCount, colour: s.borderTopColor, width: s.borderTopWidth }; });
      const rimHidden = await rim();
      await pI.evaluate(() => document.getElementById('captureReview').classList.remove('hidden'));
      const rimShown = await rim();
      await pI.emulateMedia({ reducedMotion: 'reduce' });
      const rimStill = await rim();
      await pI.emulateMedia({ reducedMotion: 'no-preference' });
      await pI.evaluate(() => { document.documentElement.dataset.cb = '1'; });
      const rimCb = await rim();
      await pI.evaluate(() => { delete document.documentElement.dataset.cb; document.getElementById('captureReview').classList.add('hidden'); });
      ok('flair: when the photo lands, an amber rim fades in once round it over 0.6 s (at once under reduce motion)', rimHidden.name === 'none' && rimShown.name === 'cap-rim-in' && rimShown.ms === '0.6s' && rimShown.count === '1'
        && rimShown.colour === 'rgb(245, 158, 11)' && rimStill.name === 'none', JSON.stringify({ rimHidden, rimShown, rimStill }));
      ok('flair: colour-blind mode makes the rim grey and thicker', rimCb.colour === 'rgb(148, 163, 184)' && rimCb.width === '4px', JSON.stringify(rimCb));
      // Read with the viewfinder shown, as when it is pressed: WebKit kept the hidden button's old style for its icons
      const checkShown = () => pI.$eval('#captureBtn .cap-shutter-check', el => getComputedStyle(el).display);
      await pI.evaluate(() => document.getElementById('cameraPanel').classList.remove('hidden'));
      const checkUp = await checkShown();
      await pI.$eval('#captureBtn', b => { b.dataset.pressed = '1'; });
      const checkHeld = await checkShown();
      await pI.$eval('#captureBtn', b => { delete b.dataset.pressed; });
      await pI.evaluate(() => document.getElementById('cameraPanel').classList.add('hidden'));
      ok('flair: a check mark sits on the shutter only while it is held green', checkUp === 'none' && checkHeld === 'block' && (await pI.$eval('#captureBtn .cap-shutter-check use', u => u.getAttribute('href'))).endsWith('#circle-check'), JSON.stringify({ checkUp, checkHeld }));

      // C9: the dots wait for MOD04's attributes, then fill one per photo already taken
      ok('paw dots stay off until the photo count carries its numbers', (await pseudo('#photoCountNote', '::before', 'content')) === 'none');
      const dots = async (photo) => { await pI.evaluate((ph) => { const n = document.getElementById('photoCountNote'); n.dataset.photo = ph; n.dataset.of = '3'; }, photo);
        return (await pseudo('#photoCountNote', '::before', 'backgroundImage')).split('radial-gradient').length - 1; };
      await dots('1'); const bg1 = await pseudo('#photoCountNote', '::before', 'backgroundImage');
      await dots('2'); const bg2 = await pseudo('#photoCountNote', '::before', 'backgroundImage');
      await dots('3'); const bg3 = await pseudo('#photoCountNote', '::before', 'backgroundImage');
      ok('paw dots: three, the taken photos filled (photo 2 of 3: one, photo 3 of 3: two)', (await dots('3')) === 3 && new Set([bg1, bg2, bg3]).size === 3, JSON.stringify([bg1, bg2, bg3]));
      await pI.evaluate(() => { const n = document.getElementById('photoCountNote'); delete n.dataset.photo; delete n.dataset.of; });

      // A second photo is under way: Iris steps away while the count shows
      await pI.evaluate(() => document.getElementById('photoCountNote').classList.remove('hidden'));
      ok('Iris steps away while the photo count shows', !(await pI.isVisible('#capIris')));
      await pI.evaluate(() => document.getElementById('photoCountNote').classList.add('hidden'));
    }

    // C1: the crop step's handles (upload a card photo); the corner dot and paw are branded only
    await pI.setInputFiles('#imageUpload', await renderCardImage(pI)); await pI.waitForTimeout(400);
    const handles = await pI.$$eval('.crop-handle', hs => hs.map(h => { const b = getComputedStyle(h, '::before'), a = getComputedStyle(h, '::after'), r = h.getBoundingClientRect();
      return { corner: h.dataset.corner, w: r.width, toes: b.backgroundImage.split('radial-gradient').length - 1, turn: b.transform, dot: a.content !== 'none' && a.content !== '' ? a.width : null }; }));
    ok('crop step: the Iris peek is gone once there is a photo', await pI.isVisible('#captureReview') && !(await pI.isVisible('#capIris')));
    if (EDITION_PLAIN) ok('plain: the crop handles stay plain circles (no paws, no corner dot)', handles.length === 4 && handles.every(h => h.toes === 0 && !h.dot), JSON.stringify(handles));
    else ok('crop handles are paw prints (four toes and a pad), turned out from each corner, with a fine dot on the corner, same size as before',
      handles.length === 4 && handles.every(h => h.toes === 5 && h.dot === '6px' && h.turn !== 'none' && h.w >= 23) && new Set(handles.map(h => h.turn)).size === 4, JSON.stringify(handles));
    ok('cute touches: no page errors', errorsI.length === 0, errorsI.join(' | '));
    await ctxI.close();
  }

  // Camera in use by another app: busy at start, a virtual camera, the feed taken or muted mid-scan -> camera off + pop-up
  {
    const ctxC = await newContext();
    // Firefox never delivers an 'ended' or 'mute' event that a page sends to a camera track (the engine probe showed
    // neither the app's listener nor the test's own one hearing it), so there the stream hands the app a stand-in
    // track: the real one's properties and methods, with events the test can send.
    await ctxC.addInitScript((standIn) => {
      window.__camMode = 'normal';
      // A camera object of the test's own, as on the Capture card above (WebKit kept its own getUserMedia)
      const fake = async () => {
        window.__camCalls = (window.__camCalls || 0) + 1;
        if (window.__camMode === 'busy') throw new DOMException('Could not start video source', 'NotReadableError');
        const c = document.createElement('canvas'); c.width = 640; c.height = 360;
        const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
        const stream = c.captureStream(5), real = stream.getVideoTracks()[0];
        let track = real;
        if (standIn) {
          track = new EventTarget();
          for (const k of ['kind', 'id', 'readyState', 'enabled', 'muted', 'contentHint']) Object.defineProperty(track, k, { configurable: true, get: () => real[k] });
          for (const m of ['stop', 'clone', 'getSettings', 'getConstraints', 'getCapabilities', 'applyConstraints']) if (typeof real[m] === 'function') track[m] = (...a) => real[m](...a);
          stream.getVideoTracks = () => [track];
        }
        Object.defineProperty(track, 'label', { configurable: true, value: window.__camMode === 'virtual' ? 'OBS Virtual Camera' : 'Integrated Camera' });
        window.__camTrack = track;
        return stream;
      };
      try { Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: fake } });
        window.__camFake = navigator.mediaDevices.getUserMedia === fake ? 'in place' : 'not taken'; } catch (e) { window.__camFake = 'refused: ' + e.message; }
    }, ENGINE === 'firefox');
    const pC = await ctxC.newPage();
    // Card readers started (the reader's worker goes through workerGuard.js): the warm-up waits for a live camera picture
    let readerStarts = 0;
    pC.on('worker', w => { if (w.url().includes('workerGuard')) readerStarts++; });
    await pC.goto(ORIGIN); await pC.waitForTimeout(300);
    const noFeedC = await cameraFeedMissing(pC);
    if (noFeedC) notRunHere('camera in use by another app (14 checks)', `this engine has no ${noFeedC} for a test camera`);
    else {
    const popup = () => pC.isVisible('#cameraInUseModal');
    const cameraOff = () => pC.evaluate(() => document.getElementById('cameraStream').srcObject === null && document.getElementById('cameraPanel').classList.contains('hidden'));
    const start = async (mode) => { await pC.evaluate(m => { window.__camMode = m; }, mode); await pC.click('#startCameraBtn'); await pC.waitForTimeout(300); };
    // What the camera module logged, and whether the test's fake track is the one the app is showing (failure details).
    const camState = () => pC.evaluate(() => { const s = document.getElementById('cameraStream').srcObject;
      return `${document.getElementById('eventLog').textContent.trim()} | app shows test track: ${!!s && s.getVideoTracks()[0] === window.__camTrack} | test camera: ${window.__camFake || 'script never ran'}, called ${window.__camCalls || 0} times`; });
    // A missing pop-up is reported by the check before it; closing it must not stop the rest of the section.
    const closePopup = () => pC.click('#cameraInUseOkBtn', { timeout: 2000 }).catch(() => {});

    await start('normal');
    const startedC = await pC.isVisible('#cameraPanel');
    ok('ordinary camera starts with no pop-up', startedC && !(await popup()) && await pC.evaluate(() => !!document.getElementById('cameraStream').srcObject), await camState());
    if (!startedC) ok('camera in use by another app (13 checks)', false, 'not tried: the camera never started (the check above says why)');
    else {
    for (let i = 0; i < 40 && !readerStarts; i++) await pC.waitForTimeout(250);
    ok('warm reader: a live camera picture starts the card reader once', readerStarts === 1, String(readerStarts));
    await pC.click('#stopCameraBtn');

    await start('busy');
    ok('camera held by another app: pop-up shown, camera off', await popup() && await cameraOff(), await camState());
    ok('pop-up tells the user to close the other app or upload', ((await pC.textContent('#cameraInUseMessage', { timeout: 2000 }).catch(() => '')) || '').includes('Another app is using or watching your camera'));
    ok('OK is focused and closes the pop-up', await pC.evaluate(() => document.activeElement && document.activeElement.id === 'cameraInUseOkBtn'));
    await closePopup();
    ok('pop-up closed after OK', !(await popup()));

    await start('virtual');
    ok('virtual camera: pop-up shown, camera off', await popup() && await cameraOff(), await camState());
    await closePopup();
    ok('warm reader: a camera held by another app or a virtual camera starts no card reader', readerStarts === 1, String(readerStarts));

    await start('normal');
    await pC.evaluate(() => window.__camTrack && window.__camTrack.dispatchEvent(new Event('ended')));   // no test track: the check below fails
    await pC.waitForSelector('#cameraInUseModal', { state: 'visible', timeout: 2000 }).catch(() => {});
    ok('feed taken by another app mid-scan: pop-up shown, camera off', await popup() && await cameraOff(), await camState());
    await closePopup();

    await start('normal');
    const muted = await pC.evaluate(() => { const t = window.__camTrack; if (!t) return false; Object.defineProperty(t, 'muted', { get: () => true }); t.dispatchEvent(new Event('mute')); return true; });
    await pC.waitForTimeout(300);
    ok('brief mute does not trigger the pop-up', muted && !(await popup()), muted ? '' : 'not tried: no test track to mute > ' + await camState());
    await pC.waitForSelector('#cameraInUseModal', { state: 'visible', timeout: 3000 }).catch(() => {});   // MUTE_GRACE_MS after the mute
    ok('feed muted while in view: pop-up shown, camera off', await popup() && await cameraOff(), await camState());
    await closePopup();

    await start('normal');
    const startedLast = await pC.isVisible('#cameraPanel');
    if (startedLast) {
      await pC.click('#stopCameraBtn');
      await pC.evaluate(() => window.__camTrack.dispatchEvent(new Event('ended')));
      await pC.waitForTimeout(100);
    }
    ok('closing the camera ourselves raises no pop-up', startedLast && !(await popup()), startedLast ? '' : 'not tried: the camera did not start again > ' + await camState());

    // Upload while the camera is live (raven575, Android Chrome, 2026-10-20): the camera turns off before the picker
    // opens, so the picker pausing the feed (a mute, with the page still in view) raises no pop-up and nothing jumps.
    await start('normal');
    const startedUp = await pC.isVisible('#cameraPanel');
    const [chooser] = startedUp ? await Promise.all([pC.waitForEvent('filechooser', { timeout: 3000 }).catch(() => null), pC.click('#uploadPhotoBtn')]) : [null];
    if (chooser) {
      await pC.evaluate(() => { const t = window.__camTrack; Object.defineProperty(t, 'muted', { configurable: true, get: () => true }); t.dispatchEvent(new Event('mute')); });
      await pC.waitForTimeout(1400);   // past MUTE_GRACE_MS
    }
    ok('Upload with the camera live: the camera turns off first, and the picker pausing the feed raises no pop-up', !!chooser && await cameraOff() && !(await popup()),
      startedUp ? `picker opened: ${!!chooser} > ${await camState()}` : 'not tried: the camera did not start > ' + await camState());
    if (chooser) { await chooser.setFiles(await renderCardImage(pC)); await pC.waitForTimeout(400); }
    ok('the picked photo opens the crop step with the camera still off', !!chooser && await pC.isVisible('#captureReview') && await cameraOff() && !(await popup()), await camState());
    }
    }
    await ctxC.close();
  }

  // MOD01 browser gate: block (the app never starts) when a protection is missing; warn and run when only the
  // system or engine outside the app is weak
  {
    ok('a current browser gets no gate banner', !(await page.$('#browserGateBanner')));
    // The page has no script tag for the app (so the browser cannot fetch it ahead of the checks); the gate added it
    const served = await (await page.request.get(base)).text();
    const appTags = await page.$$eval('script[type="module"]', els => els.map(el => el.getAttribute('src')));
    ok('gate: the page has no script tag for the app; the gate loaded it once, after its checks', !/<script[^>]*type="module"/.test(served) && !/<script[^>]*(?:main\.js|assets\/index-)/.test(served)
      && appTags.length === 1 && (process.env.SERVE_DIR ? /^\.\/assets\/index-[\w-]+\.js$/ : /^src\/main\.js$/).test(appTags[0]), appTags.join(' '));
    const blocked = async (setup, reason) => {
      const ctxG = await browser.newContext();
      const pG = await ctxG.newPage();
      const requested = [], pageErrors = [], failed = [];
      pG.on('request', r => requested.push(r.url()));
      // A request that never got its answer (WebKit run 45043933837: the page "complete" with unsupported.js asked for
      // and no reason drawn) is named in the details with the engine's own error
      pG.on('requestfailed', r => failed.push(`${r.url().split('/').pop()}: ${(r.failure() || {}).errorText || '?'}`));
      pG.on('pageerror', e => pageErrors.push(e.message));
      pG.on('console', m => { if (m.type() === 'error' && !/SyntaxError|Unexpected/.test(m.text())) pageErrors.push(m.text()); });
      await setup(ctxG, pG);
      // WebKit can stall the first page's 'load' when the gate moves on to the 'cannot run' page, and the list can
      // draw after a fixed wait: wait for the move and the list instead (iPhone CI, #39 and #40, 2026-11-15)
      await pG.goto(base, { waitUntil: 'commit' });
      await pG.waitForURL(u => u.href.includes('unsupported/index.html#'), { timeout: 20000, waitUntil: 'commit' }).catch(() => {});
      // (20 s like the move: on the iPhone profile the list once took longer than 10 s to draw, PR run 45035471345 re-run)
      await pG.waitForSelector('#reasonList li', { timeout: 20000 }).catch(() => {});
      await pG.waitForTimeout(300);   // room for a stray app start to show (main.js never runs)
      const url = pG.url();
      const state = await pG.evaluate(() => `${document.readyState}, ${document.querySelectorAll('#reasonList li').length} reasons`).catch(e => `no answer (${String(e.message).split('\n')[0]})`);
      const shown = url.includes('src/modules/mod01-shell/unsupported/index.html#') && url.includes(reason);
      const reasons = shown ? await pG.$$eval('#reasonList li', els => els.map(el => el.getAttribute('data-reason'))) : [];
      const links = shown ? await pG.$$eval('.links a', els => els.map(a => ({ href: a.href, target: a.target, rel: a.rel }))) : [];
      const external = requested.filter(u => !u.startsWith(ORIGIN));
      const ranMain = await pG.evaluate(() => window.name === 'vcge-main-ran').catch(() => null);
      await ctxG.close();
      const why = `${url} (page: ${state}; unsupported.js ${requested.some(u => u.endsWith('/unsupported/unsupported.js')) ? 'requested' : 'never requested'}; failed requests: ${failed.join(', ') || 'none'})`;
      return { shown, url, why, reasons, links, requested, external, pageErrors, ranMain };
    };
    // The app's entry script is swapped for a one-line marker: if the browser ever runs it, the tab's name says so
    const isMain = (u) => /\/src\/main\.js|\/assets\/index-[^/]*\.js/.test(u);
    const noWasm = await blocked((ctxG) => Promise.all([ctxG.addInitScript(() => { delete window.WebAssembly; }),
      ctxG.route((u) => isMain(u.href), (r) => r.fulfill({ contentType: 'text/javascript', body: "window.name = 'vcge-main-ran';" }))]), 'wasm');
    ok('gate: no WebAssembly opens the "cannot run" page with the reason listed', noWasm.shown && noWasm.reasons.includes('wasm'), noWasm.why);
    ok('gate: blocked app never starts (main.js never runs)', noWasm.ranMain === false, String(noWasm.ranMain));
    ok('gate: blocked app never starts (main.js not even requested)', !noWasm.requested.some(u => /\/src\/main\.js|\/assets\/index-[\w-]+\.js/.test(u)), noWasm.requested.filter(u => u.endsWith('.js')).join(' '));
    ok('gate: free & open source browsers are listed first (Firefox, Firefox ESR, Brave)', noWasm.links.slice(0, 3).map(l => new URL(l.href).hostname).join() === 'www.firefox.com,support.mozilla.org,brave.com', noWasm.links.map(l => l.href).join(' '));
    ok('gate: links open in a new tab with no opener, no referrer and no query data', noWasm.links.length === 6 && noWasm.links.every(l => l.target === '_blank' && /noopener/.test(l.rel) && /noreferrer/.test(l.rel) && !new URL(l.href).search && !new URL(l.href).hash));
    ok('gate: the "cannot run" page makes no outside request and draws without errors', noWasm.external.length === 0 && noWasm.pageErrors.length === 0, noWasm.external.concat(noWasm.pageErrors).join(' | '));
    // Routed on the context, like the WebAssembly case: a page-level route of the page's very first script has left
    // WebKit waiting on that script for good in CI (the page never got to its checks)
    const noLock = await blocked((ctxG) => ctxG.route('**/src/modules/mod01-shell/netLock.js', r => r.fulfill({ contentType: 'text/javascript', body: '' })), 'netlock');
    ok('gate fails closed: without vCGE\'s own network lock the app does not start', noLock.shown && noLock.reasons.includes('netlock'), noLock.why + ' (requested: ' + noLock.requested.filter(u => u.endsWith('.js')).map(u => u.split('/').pop()).join(' ') + ')');
    const noCsp = await blocked((ctxG) => ctxG.addInitScript(() => { delete window.SecurityPolicyViolationEvent; }), 'csp');
    ok('gate: no Content-Security-Policy support blocks the app', noCsp.shown && noCsp.reasons.includes('csp'), noCsp.why);
    if (!process.env.SERVE_DIR) {
      const badCode = await blocked((ctxG, pG) => pG.route('**/src/main.js', r => r.fulfill({ contentType: 'text/javascript', body: 'let let = 1;' })), 'script');
      ok('gate: code the browser cannot read opens the "cannot run" page, not a blank one', badCode.shown && badCode.reasons.includes('script'), badCode.why);
    }

    const ctxW = await browser.newContext({ userAgent: 'Mozilla/5.0 (Windows NT 6.1; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0.0.0 Safari/537.36' });
    const pW = await ctxW.newPage();
    await pW.goto(base); await pW.waitForTimeout(600);
    const bannerText = await pW.$eval('#browserGateBanner', el => el.textContent).catch(() => '');
    ok('gate: Windows 7 with Chromium 109 runs the app with a warning banner', bannerText.includes('operating system no longer gets security updates') && bannerText.includes('browser engine no longer gets security updates')
      && (await pW.$eval('#vaultBadgeText', el => el.textContent)) === 'Vault: UNLOCKED', bannerText);
    await pW.click('#browserGateDismiss');
    ok('gate: the warning banner can be dismissed (nothing stored)', !(await pW.$('#browserGateBanner')) && (await pW.evaluate(() => localStorage.length + sessionStorage.length)) === 0);
    await ctxW.close();
  }

  // MOD01 postcard deck, Welcome card, CANCEL / Thank You page and the tour: on every start, nothing stored, six steps
  {
    const ctxH = await plainContext(); await editionRoute(ctxH);
    const errorsH = [], externalH = [];
    const openH = async () => {
      const p = await ctxH.newPage();
      p.on('pageerror', e => errorsH.push(e.message));
      p.on('console', m => { if (m.type() === 'error') errorsH.push('console: ' + m.text()); });
      p.on('request', r => { if (!r.url().startsWith(ORIGIN) && !/^(data|blob):/.test(r.url())) externalH.push(r.url()); });
      p.on('dialog', d => d.accept());
      await p.goto(ORIGIN); await p.waitForTimeout(400);
      return p;
    };
    // First start (raven575, 2026-12-01, replaces the tour opening by itself): once the splash has gone, the first-start
    // page asks Easy or Expert (Easy picked first), then "Show me how to use vCGE" (the tour, no Skip) or "I've used vCGE
    // before". Either saves the mode and tour=1, so it never shows again (Take a Tour still works)
    const SEEN = 'hand=0;cb=0;theme=0;font=0;size=0;wipe=0;tour=1';
    let pH = await openH();
    const early = await pH.evaluate(() => ({ page: !document.getElementById('firstRunPage').classList.contains('hidden'), layer: !!document.getElementById('welcomeLayer'), entry: localStorage.getItem('vcge_settings') }));
    const firstPage = await pH.waitForSelector('#firstRunPage', { state: 'visible', timeout: 6000 }).then(() => true, () => false);
    const pageState = await pH.evaluate(() => ({ easy: document.getElementById('firstRunEasy').getAttribute('aria-checked'), expert: document.getElementById('firstRunExpert').getAttribute('aria-checked'),
      focus: document.activeElement && document.activeElement.id, layer: !!document.getElementById('welcomeLayer'),
      splashGone: getComputedStyle(document.getElementById('vcgeSplash')).visibility === 'hidden' || getComputedStyle(document.getElementById('vcgeSplash')).opacity === '0' }));
    ok('first start: not before the splash goes, then the first-start page with Easy picked and Show me how focused, no tour yet',
      !early.page && !early.layer && early.entry === null && firstPage && pageState.easy === 'true' && pageState.expert === 'false' && pageState.focus === 'firstRunShowBtn' && !pageState.layer && pageState.splashGone, JSON.stringify({ early, pageState }));
    // Expert, then Show me how: the six-step tour with no Skip, a close X instead
    await pH.click('#firstRunExpert');
    await pH.click('#firstRunShowBtn');
    const autoTour = await pH.waitForSelector('#tourTip', { state: 'visible', timeout: 6000 }).then(() => true, () => false);
    const tourFirst = await pH.evaluate(() => ({ step: (document.getElementById('tourStep') || {}).textContent, skip: !!document.getElementById('tourSkipBtn'), x: !!document.getElementById('tourCloseBtn'),
      page: !document.getElementById('firstRunPage').classList.contains('hidden'), easymode: document.documentElement.dataset.easymode || null,
      art: (() => { const a = document.querySelector('#tourTip .vcge-tour-art'); return a ? { pilot: a.dataset.pilot, kind: a.dataset.art, hidden: a.getAttribute('aria-hidden'), h: a.getBoundingClientRect().height,
        svgH: a.querySelector('svg') ? a.querySelector('svg').getBoundingClientRect().height : 0, round: a.querySelector('svg g') ? getComputedStyle(a.querySelector('svg g path')).strokeLinecap : '' } : null; })() }));
    ok('first start: Expert + Show me how opens the six-step tour with no Skip, and a close X', autoTour && tourFirst.step === 'Step 1 of 6' && !tourFirst.skip && tourFirst.x && !tourFirst.page && tourFirst.easymode === null, JSON.stringify(tourFirst));
    if (!EDITION_PLAIN) ok('tour art: step 1 shows Creative\'s Iris drawing, hidden from screen readers, up to 160 px, its styles from tour-art.css (round line ends)',
      !!tourFirst.art && tourFirst.art.pilot === 'iris' && tourFirst.art.kind === 'svg' && tourFirst.art.hidden === 'true' && tourFirst.art.h >= 60 && tourFirst.art.h <= 160
      && tourFirst.art.svgH >= 60 && tourFirst.art.round === 'round', JSON.stringify(tourFirst.art));
    else ok('plain edition: the tour shows no pilot art', tourFirst.art === null, JSON.stringify(tourFirst.art));
    await pH.click('#tourCloseBtn');
    const closed = await pH.waitForSelector('#welcomeLayer', { state: 'detached', timeout: 5000 }).then(() => true, () => false);
    ok('first start: the close X ends the tour; Expert and tour=1 are in the one entry, nothing else', closed
      && (await pH.evaluate(() => [localStorage.getItem('vcge_settings'), Object.keys(localStorage).join(), sessionStorage.length])).join('|') === `${SEEN}|vcge_settings|0`);
    { const oldH = pH; pH = await openH(); await oldH.close(); }
    await pH.waitForTimeout(2600);
    ok('first start: the next start shows neither the page nor the tour; Take a Tour still opens it, with Skip', !(await pH.$('#welcomeLayer')) && !(await pH.isVisible('#firstRunPage'))
      && await pH.evaluate(() => document.getElementById('cardWelcome').classList.contains('is-current'))
      && await pH.evaluate(() => { document.getElementById('welcomeTourBtn').click(); return !!document.getElementById('tourTip') && !!document.getElementById('tourSkipBtn'); }));
    // Easy (as picked) + I've used vCGE before: straight in, Easy mode on (one GO, a photo button, no step bar), easy=2 saved
    {
      const ctxE = await plainContext(); await editionRoute(ctxE);
      const pE = await ctxE.newPage();
      await pE.goto(ORIGIN);
      const shownE = await pE.waitForSelector('#firstRunPage', { state: 'visible', timeout: 6000 }).then(() => true, () => false);
      await pE.click('#firstRunUsedBtn');
      await pE.waitForTimeout(300);
      const easyState = await pE.evaluate(() => ({ page: !document.getElementById('firstRunPage').classList.contains('hidden'), layer: !!document.getElementById('welcomeLayer'),
        easymode: document.documentElement.dataset.easymode, easy: document.documentElement.dataset.easy, entry: localStorage.getItem('vcge_settings'),
        photo: !!document.getElementById('easyPhotoBtn').offsetParent, steps: !!document.querySelector('.vcge-dock .vcge-steps').offsetParent }));
      ok('first start: Easy + I\'ve used vCGE before goes straight in, in Easy mode (GO and a photo button, no step bar), easy=2 and tour=1 saved',
        shownE && !easyState.page && !easyState.layer && easyState.easymode === 'on' && easyState.easy === 'on' && easyState.photo && !easyState.steps && easyState.entry === `${SEEN};easy=2`, JSON.stringify(easyState));
      // Settings shows Easy mode on, and Bigger buttons on and fixed
      await pE.evaluate(() => document.getElementById('navSettings') ? document.getElementById('navSettings').click() : null);
      const sw = await pE.evaluate(() => ({ mode: document.getElementById('easyModeToggle').checked, big: document.getElementById('easyToggle').checked, fixed: document.getElementById('easyToggle').disabled && document.getElementById('easyToggle').hasAttribute('data-fixed'), noPadlock: !document.getElementById('easyToggle').closest('.r5-lockable') && !document.querySelector('[aria-controls="easyToggle"]') }));
      ok('easy mode: Settings shows Easy mode on, and Bigger buttons on and fixed, with no padlock', sw.mode && sw.big && sw.fixed && sw.noPadlock, JSON.stringify(sw));
      await ctxE.close();
    }
    await pH.keyboard.press('Escape');
    { const oldH = pH; pH = await openH(); await oldH.close(); }
    const state = () => pH.evaluate(() => ({
      card: document.documentElement.dataset.card, layer: !!document.getElementById('welcomeLayer'),
      welcomeCurrent: document.getElementById('cardWelcome').classList.contains('is-current'),
      thanks: !document.getElementById('thankYouPage').classList.contains('hidden'),
      vault: !document.getElementById('vaultPage').matches('.hidden, .is-closing'),
      focus: document.activeElement && document.activeElement.id,
      title: (document.getElementById('welcomeTitle') || {}).textContent, tagline: (document.getElementById('welcomeTagline') || {}).textContent
    }));
    // Nothing is stored beyond the first-run tour's tour=1 (checked above)
    const stored = () => pH.evaluate((seen) => localStorage.length - (localStorage.getItem('vcge_settings') === seen ? 1 : 0) + sessionStorage.length + document.cookie.length, SEEN);
    const first = await state();
    ok('welcome: the deck opens on the Welcome card', first.welcomeCurrent && first.card === 'welcome' && !first.thanks && !first.vault, JSON.stringify(first));
    if (!EDITION_PLAIN) {
      ok('welcome: title "Scan a card. Keep the contact." and the tagline "Scan a card once. Keep the person for good."', first.title === 'Scan a card. Keep the contact.' && first.tagline === 'Scan a card once. Keep the person for good.', JSON.stringify(first));
      ok('welcome (0.8): Shutout waves above the title, centred', await pH.isVisible('#welcomeArt')
        && await pH.$eval('#welcomeArt', a => { const r = a.getBoundingClientRect(), t = document.getElementById('welcomeTitle').getBoundingClientRect();
          return r.height >= 100 && r.bottom <= t.top && Math.abs((r.left + r.right) / 2 - (t.left + t.right) / 2) < 2; }));
      ok('welcome: Shutout is raven575\'s hand-drawn waving turtle (CRTV-0150), a picture inside the same SVG, and it has loaded',
        await pH.$eval('#welcomeArt', a => { const i = a.querySelector('image'); return a.dataset.drawn === 'on' && !!i && /^data:image\/webp;base64,/.test(i.getAttribute('href'))
          && i.getBoundingClientRect().width >= 100 && a.getAttribute('aria-label') === 'Shutout the Box Turtle waving'; }));
      ok('Thank You page: the logo is drawn from the bundled file', await pH.$eval('#thankYouPage .vcge-welcome-logo', el => /url\(/.test(getComputedStyle(el).backgroundImage) && el.getAttribute('aria-label') === 'vCGE'));
    } else {
      ok('plain edition: the Welcome card says "Scan a card. Keep the contact." with no tagline and no Shutout', first.title === 'Scan a card. Keep the contact.' && first.tagline === undefined
        && !(await pH.$('#welcomeArt')) && !(await pH.$('#welcomeTagline')), JSON.stringify(first));
      ok('plain edition: the Thank You page has no logo and reads "Session ended."', await logoMarkGone(pH, '#thankYouPage .vcge-welcome-logo')
        && (await pH.textContent('#thankYouText')) === 'Session ended.');
    }
    ok('welcome: buttons read Lock with a PIN or fingerprint, Take a Tour, Close vCGE; the primary is the dock\'s "Scan a card" (no Start button in the card)', (await pH.textContent('#welcomePinBtn')) === 'Lock with a PIN or fingerprint' && (await pH.textContent('#dockNext')) === 'Scan a card'
      && !(await pH.$('#welcomeStartBtn')) && (await pH.textContent('#welcomeTourBtn')) === 'Take a Tour' && (await pH.textContent('#welcomeCancelBtn')) === 'Close vCGE');
    // The mock-up's order: Shutout, the promise, the line under it, the privacy line with its shield, the tagline, "Made by"
    // (in reading order: on a laptop or wider the screen has two columns, so the order runs down the left one, then the right)
    const order = await pH.evaluate(() => { const mid = document.querySelector('#cardWelcome .deck-card-body').getBoundingClientRect(); const half = mid.left + mid.width / 2;
      return ['#welcomeArt', '#welcomeTitle', '.r2-lede', '.r2-privacy', '#welcomeTagline', '#cardWelcome .vcge-maker'].map(q => document.querySelector(q)).filter(Boolean)
        .map(e => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2 > half ? 1 : 0, Math.round(r.top)]; }); });
    ok('welcome (0.8): the mock-up\'s order, top to bottom (column by column on a wide screen), with the shield in the privacy line', order.length === (EDITION_PLAIN ? 4 : 6)
      && order.every(([c, t], i) => !i || c > order[i - 1][0] || (c === order[i - 1][0] && t > order[i - 1][1]))
      && await pH.$eval('.r2-privacy', p => !!p.querySelector('svg') && p.textContent.includes('vCGE saves nothing.')), JSON.stringify(order));
    ok('0.8 shell: the screens out of view are hidden (from sight, taps and assistive tech); only Welcome shows', await pH.evaluate(() => document.querySelectorAll('.deck-card[aria-hidden="true"]').length === 5 && document.getElementById('cardWelcome').getAttribute('aria-hidden') === 'false'
      && Array.from(document.querySelectorAll('.deck-card')).filter(c => getComputedStyle(c).display !== 'none').map(c => c.id).join() === 'cardWelcome'));
    await pH.click('#dockNext'); await pH.waitForTimeout(700);
    ok('welcome: the dock\'s Scan a card moves to the Capture screen and lights its dock step', (await state()).card === 'capture'
      && await pH.$eval('#navCapture', b => b.classList.contains('is-on') && b.getAttribute('aria-current') === 'step' && b.dataset.state === 'now') && await pH.$eval('#navRead', b => !b.classList.contains('is-on')));
    // A slow webview (frames 100 ms apart, under the deck's 150 ms watchdog) must not strand a two-card move on the
    // card in between: the settle waits for the deck's own move to finish (seen on the Linux desktop CI: Read).
    await pH.evaluate(() => {
      const raf = window.requestAnimationFrame.bind(window), caf = window.cancelAnimationFrame.bind(window), late = new Map(), t0 = performance.now();
      window.requestAnimationFrame = (cb) => {
        const since = performance.now() - t0;
        if (since < 60 || since > 320) return raf(cb);
        const id = -late.size - 1 - Math.random(); late.set(id, setTimeout(() => { late.delete(id); cb(performance.now()); }, 100)); return id;
      };
      window.cancelAnimationFrame = (id) => { if (late.has(id)) { clearTimeout(late.get(id)); late.delete(id); } else caf(id); };
    });
    await pH.click('#navFields'); await pH.waitForTimeout(1200);
    ok('0.8 shell: a two-step move through slow frames still lands on the screen asked for, not the one in between', (await state()).card === 'fields'
      && await pH.evaluate(() => { const t = document.getElementById('deck'), c = document.getElementById('cardFields'); return t.dataset.deck === 'still' && !c.hidden && document.getElementById('cardRead').hidden; }), JSON.stringify(await state()));
    await pH.fill('#firstName', 'Welcomed'); await pH.waitForTimeout(400);
    ok('0.8 shell: typing in a field on Details keeps Details in view', (await pH.inputValue('#firstName')) === 'Welcomed' && (await state()).card === 'fields', (await state()).card);
    // The next start is a new tab in the same browser profile, not a reload: in Playwright's WebKit (Safari's engine, desktop
    // and iPhone) any navigation after reloading a page that pushed a history entry (the Back guard) hangs or crashes,
    // even on a plain page with no vCGE code (Ghost's probe, 2026-10-19), and START OVER below navigates. The old tab's
    // own session storage is checked before it closes, so nothing a reload would have kept goes unchecked.
    const lastTab = await stored();
    const oldH = pH; pH = await openH(); await oldH.close();
    ok('welcome: shows again on the next start (nothing remembers the Welcome card was seen)', lastTab === 0 && (await state()).welcomeCurrent && (await stored()) === 0, String(lastTab));
    await pH.click('#welcomePinBtn');
    ok('welcome: Lock with a PIN or fingerprint opens the Vault page', (await state()).vault && await pH.isVisible('#pinSwitch'));
    await pH.keyboard.press('Escape');
    ok('deck: Esc closes a sheet', !(await state()).vault);
    await pH.click('#welcomeSampleBtn'); await pH.waitForTimeout(700);
    ok('welcome: "Try it with a sample card" goes to the Fields card', (await state()).card === 'fields', (await state()).card);
    await pH.keyboard.press('ArrowLeft'); await pH.waitForTimeout(700);
    ok('deck: the arrow keys move one card at a time', (await state()).card === 'read', (await state()).card);
    await pH.click('#navCard'); await pH.waitForTimeout(700);
    ok('0.8 shell: a dock step jumps to its screen', (await state()).card === 'card', (await state()).card);
    await deckSettled(pH);
    await pH.focus('#firstName'); await pH.waitForTimeout(400);
    await pH.keyboard.press('ArrowLeft'); await pH.waitForTimeout(300);
    ok('deck: the arrow keys leave the deck alone while typing', (await state()).card === 'fields', (await state()).card);
    await pH.click('#dockBack'); await deckSettled(pH);
    await pH.click('#dockBack'); await deckSettled(pH);
    ok('0.8 shell: the dock\'s Back goes one step at a time (Details, Read, Capture)', (await state()).card === 'capture', (await state()).card);
    await pH.click('#navWelcome'); await deckSettled(pH);
    await pH.click('#welcomeCancelBtn'); await pH.waitForTimeout(300);
    const cancelled = await state();
    ok('welcome: CANCEL wipes the card and shows the Thank You page with START OVER focused', cancelled.thanks && cancelled.focus === 'thankYouStartOverBtn' && (await pH.inputValue('#firstName')) === ''
      && (await pH.textContent('#thankYouStartOverBtn')) === 'START OVER' && (await pH.textContent('#thankYouCloseBtn')) === 'CLOSE WINDOW', JSON.stringify(cancelled));
    await pH.evaluate(() => { window.close = () => {}; });   // a tab the user opened cannot be closed by the page; the note covers that
    await pH.click('#thankYouCloseBtn'); await pH.waitForTimeout(500);
    ok('thank you: CLOSE WINDOW in a browser tab says the tab can be closed', (await pH.textContent('#thankYouNote')).includes('close this tab'));
    // START OVER opens vCGE afresh (startFresh: location.replace), a full page load. The test waits for that load and then for
    // the app's own ready state (the Welcome card current, the Thank You page gone), never a fixed clock: a slow phone run
    // read the page before it had booted. A START OVER that does nothing never loads, so the wait runs out and the check fails.
    const startOver = async () => {
      const loaded = pH.waitForEvent('load', { timeout: 15000 }).then(() => true, () => false);
      await pH.click('#thankYouStartOverBtn');
      const fresh = await loaded && await pH.waitForFunction(() => { const w = document.getElementById('cardWelcome'), t = document.getElementById('thankYouPage');
        return !!(w && t && w.classList.contains('is-current') && t.classList.contains('hidden')); }, null, { timeout: 15000 }).then(() => true, () => false);
      return { fresh, ...(await state()), stored: await stored() };
    };
    const over1 = await startOver();
    ok('thank you: START OVER starts fresh on the Welcome card', over1.fresh && over1.welcomeCurrent && !over1.thanks && over1.stored === 0, JSON.stringify(over1));
    // A second round: START OVER opens vCGE afresh the way a wipe does, in place of the page's history entry. A reload
    // of the Back guard's entry hung WebKit (Safari's engine) on the second time round.
    await pH.click('#welcomeCancelBtn'); await pH.waitForTimeout(300);
    const over2 = await startOver();
    ok('thank you: START OVER a second time starts fresh again', over2.fresh && over2.welcomeCurrent && !over2.thanks && over2.stored === 0, JSON.stringify(over2));

    await pH.click('#welcomeTourBtn');
    await pH.waitForTimeout(700);
    // Bigger tour text in a wider panel (#33), and Skip tour a full button like Back and Next, only quieter (#34)
    const tipLook = await pH.evaluate(() => { const tip = document.getElementById('tourTip'), skip = document.getElementById('tourSkipBtn'), next = document.getElementById('tourNextBtn'), s = getComputedStyle(skip);
      return { w: tip.getBoundingClientRect().width, vw: document.documentElement.clientWidth, title: parseFloat(getComputedStyle(document.getElementById('tourTitle')).fontSize),
        body: parseFloat(getComputedStyle(document.getElementById('tourBody')).fontSize), skipH: skip.getBoundingClientRect().height, nextH: next.getBoundingClientRect().height,
        pad: parseFloat(s.paddingLeft), bg: s.backgroundColor, border: s.borderTopStyle }; });
    ok('tour: the panel is up to 30rem wide with bigger type', Math.abs(tipLook.w - Math.min(480, tipLook.vw - 32)) < 1 && tipLook.title >= 22 && tipLook.body >= 16.5, JSON.stringify(tipLook));
    ok('tour: Skip tour is a full button (padding, fill and edge) as tall as Next', tipLook.pad >= 16 && tipLook.bg !== 'rgba(0, 0, 0, 0)' && tipLook.border !== 'none' && Math.abs(tipLook.skipH - tipLook.nextH) < 1, JSON.stringify(tipLook));
    const titles = [];
    for (let i = 0; i < 6; i++) {
      await pH.waitForTimeout(700);
      const s = await pH.evaluate((i) => {
        const spot = document.getElementById('tourSpot').getBoundingClientRect(), tip = document.getElementById('tourTip').getBoundingClientRect();
        const area = (i < 4 ? document.getElementById(['capCamera', 'cardFields', 'cardCard', 'cardShare'][i])
          : i === 4 ? document.querySelector('#vaultPage .vcge-sheet-panel') : document.querySelector('header')).getBoundingClientRect();
        // The spotlight surrounds the area as far as it is on screen (its outline is pulled 4 px in at the screen edge)
        const covers = spot.left <= Math.max(area.left, 4) + 1 && spot.top <= Math.max(area.top, 4) + 1 && spot.right >= Math.min(area.right, innerWidth - 4) - 1 && spot.bottom >= Math.min(area.bottom, innerHeight - 4) - 1;
        return { covers, step: document.getElementById('tourStep').textContent, title: document.getElementById('tourTitle').textContent, next: document.getElementById('tourNextBtn').textContent,
          spot: [spot.left, spot.top, spot.right, spot.bottom], tip: [tip.left, tip.top, tip.right, tip.bottom], vw: document.documentElement.clientWidth, vh: innerHeight,
          focus: document.activeElement && document.activeElement.id, card: document.documentElement.dataset.card, vault: !document.getElementById('vaultPage').matches('.hidden, .is-closing') };
      }, i);
      titles.push(s);
      if (i < 5) await pH.click('#tourNextBtn');
    }
    ok('tour: six steps in order, "Step N of 6", Next focused', titles.map(t => t.title).join('|') === 'Scan a business card|Check the details|Your 3D card|Share when you choose|Your card stays private|You’re ready'
      && titles.every((t, i) => t.step === `Step ${i + 1} of 6` && t.focus === 'tourNextBtn'), titles.map(t => t.title + ' ' + t.step).join(' | '));
    ok('tour: the deck moves to each step\'s card and the Vault page opens for its step only', titles.map(t => t.card).join('|') === 'capture|fields|card|share|share|share'
      && titles.map(t => t.vault ? 1 : 0).join('') === '000010', titles.map(t => t.card + (t.vault ? '+vault' : '')).join('|'));
    ok('tour: each step spotlights its area (the viewfinder and shutter row, fields, card, share, Vault page, header)', titles.every(t => t.covers), JSON.stringify(titles.map(t => t.spot)));
    ok('tour: the last step\'s button is START NOW', titles[5].next === 'START NOW' && titles.slice(0, 5).every(t => t.next === 'Next'));
    // The tip sits beside a small area (the top bar); a whole screen or the Vault sheet (0.8: a bottom sheet across the
    // shell's column) leaves no room beside it, so there it sits over the area
    const beside = (t) => t.tip[0] >= t.spot[2] || t.tip[2] <= t.spot[0] || t.tip[1] >= t.spot[3] || t.tip[3] <= t.spot[1];
    const noRoom = (t) => { const w = t.tip[2] - t.tip[0] + 32, h = t.tip[3] - t.tip[1] + 32; return t.spot[0] < w && t.vw - t.spot[2] < w && t.spot[1] < h && t.vh - t.spot[3] < h; };
    ok('tour: every card fits on screen and covers its spotlight only when there is no room beside it', titles.every(t => t.tip[0] >= 0 && t.tip[1] >= 0 && t.tip[2] <= t.vw && t.tip[3] <= t.vh
      && (beside(t) || noRoom(t))) && beside(titles[5]), JSON.stringify(titles.map(t => [t.spot, t.tip])));
    await pH.click('#tourBackBtn');
    ok('tour: Back goes to the previous step', (await pH.textContent('#tourTitle')) === 'Your card stays private' && (await state()).vault);
    await pH.keyboard.press('ArrowRight');
    await pH.click('#tourNextBtn'); await pH.waitForTimeout(700);
    const ended = await state();
    ok('tour: START NOW on the last step closes it on the Capture card', !ended.layer && !ended.vault && ended.card === 'capture', JSON.stringify(ended));

    { const oldH = pH; pH = await openH(); await oldH.close(); }     // a new tab, not a reload (WebKit: see above)
    await pH.click('#welcomeTourBtn'); await pH.click('#tourSkipBtn'); await pH.waitForTimeout(700);
    ok('tour: Skip tour closes it', !(await state()).layer && (await state()).card === 'capture');

    // Phone size: one card fills the screen; the tour card sits under (or over) the area and stays on screen at every step
    { const oldH = pH; pH = await openH(); await oldH.close(); }
    await pH.setViewportSize({ width: 390, height: 844 }); await pH.waitForTimeout(400);
    const phoneDeck = await pH.evaluate(() => { const r = document.getElementById('cardWelcome').getBoundingClientRect(); return { l: r.left, r: r.right, w: innerWidth, sw: document.documentElement.scrollWidth, side: document.documentElement.scrollWidth <= innerWidth }; });
    ok('phone: the Welcome card fills the width and the page does not scroll sideways', phoneDeck.l >= 0 && phoneDeck.r <= 390 && phoneDeck.r - phoneDeck.l >= 370 && phoneDeck.side, JSON.stringify(phoneDeck));
    await pH.click('#welcomeTourBtn');
    const phone = [];
    for (let i = 0; i < 6; i++) {
      await pH.waitForTimeout(700);
      phone.push(await pH.evaluate(() => { const r = document.getElementById('tourTip').getBoundingClientRect(); return { side: document.getElementById('tourTip').dataset.side, l: r.left, t: r.top, r: r.right, b: r.bottom }; }));
      if (i < 5) await pH.click('#tourNextBtn');
    }
    ok('tour on a phone: every card stays on screen, never beside the area', phone.every(p => p.l >= 0 && p.t >= 0 && p.r <= 390 && p.b <= 844 && p.side !== 'right' && p.side !== 'left'), JSON.stringify(phone));
    await pH.click('#tourNextBtn');
    ok('welcome: nothing stored, no outside requests, no page errors', (await stored()) === 0 && externalH.length === 0 && errorsH.length === 0,
      externalH.concat(errorsH).join(' | '));
    await ctxH.close();
  }

  // Opening splash switch (raven575, 2026-11-11): the splash hides no loading, so Settings > Comfort > Opening splash turns it
  // off (splash=1 in vcge_settings); the gate reads it before the page is drawn, so it never shows for a moment
  {
    const ctxS = await browser.newContext();
    const pS1 = await ctxS.newPage();
    await pS1.goto(ORIGIN); await pS1.waitForTimeout(400);
    const onByDefault = await pS1.evaluate(() => ({ attr: document.documentElement.dataset.splash, display: getComputedStyle(document.getElementById('vcgeSplash')).display,
      toggle: document.getElementById('splashToggle').checked }));
    ok('splash: on by default (shown, switch On)', onByDefault.attr === undefined && onByDefault.display !== 'none' && onByDefault.toggle, JSON.stringify(onByDefault));
    await pS1.evaluate(() => { const t = document.getElementById('splashToggle'); t.checked = false; t.dispatchEvent(new Event('change', { bubbles: true })); });
    const offNow = await pS1.evaluate(() => ({ attr: document.documentElement.dataset.splash, entry: localStorage.getItem('vcge_settings') }));
    ok('splash: switching it Off saves splash=1 in the one entry', offNow.attr === 'off' && offNow.entry === 'hand=0;cb=0;theme=0;font=0;size=0;wipe=0;splash=1', JSON.stringify(offNow));
    const pS2 = await ctxS.newPage();
    let firstLook = null;
    pS2.on('domcontentloaded', async () => { firstLook = await pS2.evaluate(() => ({ attr: document.documentElement.dataset.splash, display: getComputedStyle(document.getElementById('vcgeSplash')).display })).catch(e => String(e)); });
    await pS2.goto(ORIGIN); await pS2.waitForTimeout(500);
    ok('splash: Off on the next start hides it from the first paint, and the switch reads Off', !!firstLook && firstLook.attr === 'off' && firstLook.display === 'none'
      && !(await pS2.evaluate(() => document.getElementById('splashToggle').checked)), JSON.stringify(firstLook));
    await pS2.evaluate(() => { const t = document.getElementById('splashToggle'); t.checked = true; t.dispatchEvent(new Event('change', { bubbles: true })); });
    ok('splash: back On takes splash=1 out of the entry', await pS2.evaluate(() => document.documentElement.dataset.splash === undefined && localStorage.getItem('vcge_settings') === 'hand=0;cb=0;theme=0;font=0;size=0;wipe=0'));
    await ctxS.close();
  }

  // MOD01 wide screens (easy + premium plan, step 1, raven575 2026-11-13): on a 1080p monitor and on a 1366 x 768 laptop
  // every screen fits with no scrolling, the step's title sits in the top bar, the dock is one row, the card and its
  // design tools sit side by side, and Share's two groups too. (Phones keep their own layout: this runs without a device.)
  if (!process.env.VCGE_DEVICE) {
    for (const [w, h, tier] of [[1920, 969, 'monitor'], [1366, 657, 'laptop']]) {
      const ctxW = await browser.newContext({ viewport: { width: w, height: h } });
      const pW = await ctxW.newPage();
      await pW.goto(ORIGIN); await pW.waitForTimeout(500);
      ok(`wide ${w} x ${h}: the screen counts as a ${tier}`, (await pW.getAttribute('html', 'data-tier')) === tier);
      await pW.fill('#firstName', 'Wide'); await pW.fill('#lastName', 'Screen');
      const over = [];
      for (const screen of ['welcome', 'capture', 'read', 'fields', 'card', 'share']) {
        await pW.$eval(DOCK[screen], b => b.click()); await deckSettled(pW);
        await pW.waitForFunction((s) => document.documentElement.dataset.card === s, screen, { timeout: 5000 }).catch(() => {});
        const o = await pW.evaluate((s) => {
          const card = document.querySelector(`.deck-card[data-card="${s}"]`);
          const scrolls = [card, ...card.querySelectorAll('*')].filter(e => e.offsetParent !== null && /(auto|scroll)/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1)
            .map(e => `${e.id || e.className.toString().split(' ')[0]} ${e.scrollHeight}/${e.clientHeight}`);
          const page = document.scrollingElement.scrollHeight > innerHeight + 1 ? [`page ${document.scrollingElement.scrollHeight}/${innerHeight}`] : [];
          return scrolls.concat(page);
        }, screen);
        if (o.length) over.push(`${screen}: ${o.join(', ')}`);
      }
      ok(`wide ${w} x ${h}: every screen (Welcome, Capture, Read, Details, Card, Share) fits with no scrolling`, over.length === 0, over.join(' | '));
      const shell = await pW.evaluate(() => {
        const r = (sel) => document.querySelector(sel).getBoundingClientRect();
        const bar = r('.vcge-bar'), title = r('#hTitle'), steps = r('.vcge-steps'), next = r('#dockNext');
        return { titleInBar: title.top >= bar.top && title.bottom <= bar.bottom + 2, dockOneRow: Math.abs((steps.top + steps.bottom) / 2 - (next.top + next.bottom) / 2) < 12 && steps.right <= next.left,
          wide: Math.round(r('.deck').width) };
      });
      ok(`wide ${w} x ${h}: the title sits in the top bar, the dock is one row and the screens use the width`, shell.titleInBar && shell.dockOneRow && shell.wide > 1000, JSON.stringify(shell));
      await pW.$eval(DOCK.card, b => b.click()); await deckSettled(pW);
      const cardSide = await pW.evaluate(() => { const c = document.getElementById('card3DFlipper').getBoundingClientRect(), t = document.getElementById('paletteListContainer').getBoundingClientRect(), f = document.getElementById('flipCardBtn').getBoundingClientRect();
        return { side: c.right <= t.left && f.left >= c.right && document.getElementById('cardTabs').getBoundingClientRect().left >= c.right, cardW: Math.round(c.width) }; });
      ok(`wide ${w} x ${h}: Your card shows the card on the left and its design tools beside it, the card bigger than on a phone`, cardSide.side && cardSide.cardW > 360, JSON.stringify(cardSide));
      await pW.$eval(DOCK.share, b => b.click()); await deckSettled(pW);
      const shareSide = await pW.evaluate(() => { const a = document.getElementById('downloadVcfBtn').getBoundingClientRect(), b = document.getElementById('shareNativeBtn').getBoundingClientRect();
        return { side: a.right <= b.left && Math.abs(a.top - b.top) < 2 }; });
      ok(`wide ${w} x ${h}: Share shows Save and Send side by side`, shareSide.side, JSON.stringify(shareSide));
      await ctxW.close();
    }
  }

  // The logo from the card (raven575, 2026-11-16): after a read, the reader's guess, cut from the photo in colour, is
  // offered on the Logo tab with its picture and goes on the card only on Use it; a card with only text offers none.
  {
    const ctxG = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const pG = await ctxG.newPage();
    // One page for both cards: the reader stays started (a reload would start it again, slow on the iPhone profile)
    await pG.goto(ORIGIN); await pG.waitForTimeout(500);
    const readCard = async (logo) => {
      await pG.$eval(DOCK.capture, b => b.click()); await deckSettled(pG);
      await pG.setInputFiles('#imageUpload', await renderCardImage(pG, 0, logo)); await pG.waitForTimeout(300);
      await pG.click('#runOcrBtn'); await readEnds(pG); await proceed(pG);
      await pG.$eval(DOCK.card, b => b.click()); await deckSettled(pG);
      await pG.click('#cardTabs [data-tab="logo"]');
    };
    // A card with only text first: nothing is offered
    await readCard(false);
    await pG.waitForTimeout(2500);
    const none = await pG.evaluate(() => ({ hidden: document.getElementById('logoGuessRow').classList.contains('hidden'), src: document.getElementById('logoGuessImg').getAttribute('src') }));
    ok('logo from the card: a card with only text offers no logo', none.hidden && !none.src, JSON.stringify(none));
    await readCard(true);
    await pG.waitForSelector('#logoGuessRow:not(.hidden)', { timeout: 8000 }).catch(() => {});
    const offered = await pG.evaluate(() => { const img = document.getElementById('logoGuessImg'), row = document.getElementById('logoGuessRow');
      return { shown: !row.classList.contains('hidden') && row.getClientRects().length > 0, src: (img.getAttribute('src') || '').slice(0, 22), w: img.naturalWidth, h: img.naturalHeight,
        onCard: !!document.querySelector('#formAvatarPreview :is(img, svg)'), btn: Math.round(document.getElementById('useLogoGuessBtn').getBoundingClientRect().height) }; });
    ok('logo from the card: after a read, the Logo tab offers the logo it found, as a colour picture at the photo\'s own size (not yet on the card)',
      offered.shown && offered.src === 'data:image/png;base64,' && offered.w >= 170 && offered.h >= 170 && offered.w <= 1024 && !offered.onCard && offered.btn >= 44, JSON.stringify(offered));
    // Use it can be read (raven575's phone run, 2026-12-15: the Herd style's pill face hid its dark words on a dark
    // pill, so the offer looked gone) and the offer comes first in the Logo panel, above the upload row
    const look = await pG.evaluate(() => {
      const rgb = (c) => (c.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
      const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const btn = document.getElementById('useLogoGuessBtn'), cs = getComputedStyle(btn);
      const [a, b] = [lum(rgb(cs.color)), lum(rgb(cs.backgroundColor))].sort((x, y) => y - x);
      const row = document.getElementById('logoGuessRow'), upload = document.querySelector('#cardCard .r4-logo-row');
      return { contrast: Math.round((a + 0.05) / (b + 0.05) * 10) / 10, rowAbove: row.getBoundingClientRect().bottom <= upload.getBoundingClientRect().top + 1, style: document.documentElement.dataset.style || '' };
    });
    ok('logo from the card: Use it is readable (4.5:1 or more) and the offer sits above the upload row', look.contrast >= 4.5 && look.rowAbove, JSON.stringify(look));
    // Its colours are the photo's: the top of the disc is the card's red, not a trace or a grey copy
    const redness = await pG.evaluate(() => { const img = document.getElementById('logoGuessImg'), c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0); const d = x.getImageData(Math.round(c.width / 2), Math.round(c.height * 0.25), 1, 1).data; return [d[0], d[1], d[2]]; });
    ok('logo from the card: the guess keeps the photo\'s colours (the card screen makes its own contrast choices)', redness[0] > 150 && redness[1] < 80 && redness[2] < 90, JSON.stringify(redness));
    await pG.click('#useLogoGuessBtn');
    await pG.waitForSelector('#formAvatarPreview :is(img, svg)', { timeout: 5000 }).catch(() => {});
    const used = await pG.evaluate(() => ({ onCard: !!document.querySelector('#formAvatarPreview :is(img, svg)'), row: document.getElementById('logoGuessRow').classList.contains('hidden'), remove: !document.getElementById('removeAvatarBtn').classList.contains('hidden') }));
    ok('logo from the card: Use it puts it on the card (traced or as a picture, Remove logo offered) and the offer goes away', used.onCard && used.row && used.remove, JSON.stringify(used));
    await ctxG.close();
  }

  // Card maker categories (easy + premium plan, step 2): Colour, Logo, Style and Paper picture buttons over one box that
  // shows only that category; on a phone the card stays pinned at the top and shrinks to a mini card once the box
  // scrolls, and a tap on the mini card scrolls back to the whole card (no spin).
  {
    const ctxT = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const pT = await ctxT.newPage();
    await pT.goto(ORIGIN); await pT.waitForTimeout(500);
    await pT.$eval(DOCK.card, b => b.click()); await deckSettled(pT);
    const tabLook = await pT.$$eval('#cardTabs .r4-tab', bs => bs.map(b => { const r = b.getBoundingClientRect(); return { t: b.dataset.tab, word: b.textContent.trim(), icon: !!b.querySelector('svg'), h: Math.round(r.height), w: Math.round(r.width), pressed: b.getAttribute('aria-pressed') }; }));
    ok('card tabs: four picture buttons with a word under each (Colour, Logo, Style, Paper), at least 44 px, Colour picked first',
      tabLook.map(t => t.word).join() === 'Colour,Logo,Style,Paper' && tabLook.every(t => t.icon && t.h >= 44 && t.w >= 44) && tabLook.map(t => t.pressed).join() === 'true,false,false,false', JSON.stringify(tabLook));
    const shown = () => pT.evaluate(() => ['paletteListContainer', 'avatarUpload', 'flipCardBtn', 'cardFinishSelect', 'logoPresetSelect'].filter(id => {
      const el = document.getElementById(id); const box = id === 'avatarUpload' ? el.closest('label') : (el.closest('.r4-look-group') || el);
      return box.getClientRects().length > 0 && !el.closest('details:not([open])'); }).join());
    const seen = {};
    seen.colour = await shown();
    for (const t of ['logo', 'style', 'paper']) { await pT.click(`#cardTabs [data-tab="${t}"]`); await pT.waitForTimeout(150); seen[t] = await shown();
      seen[t + 'Chips'] = await pT.evaluate(() => ['cardIconsBtn', 'cardFontSelect'].filter(id => document.getElementById(id).closest('.r4-chips > *').getClientRects().length > 0).length); }
    ok('card tabs: each shows only its own controls (Colour the swatches; Logo the upload and ready-made logos; Style the icons, type and size; Paper the finish), with Flip card in every one',
      seen.colour === 'paletteListContainer,flipCardBtn' && seen.logo === 'avatarUpload,flipCardBtn,logoPresetSelect' && seen.style === 'flipCardBtn' && seen.paper === 'flipCardBtn,cardFinishSelect'
      && seen.styleChips === 2 && seen.logoChips === 0 && seen.paperChips === 0
      && await pT.$eval('#cardTabs [data-tab="paper"]', b => b.getAttribute('aria-pressed') === 'true'), JSON.stringify(seen));
    await pT.click('#cardTabs [data-tab="logo"]'); await pT.waitForTimeout(150);
    // (the card shrinks with a transition: WebKit runs none on a page that is not in front, as for the logo guide)
    await pT.bringToFront();
    await pT.$eval('#cardCard .r4-card', b => b.scrollTo(0, b.scrollHeight)); await pT.waitForTimeout(500);
    await pT.waitForFunction(() => document.getElementById('card3DFlipper').getBoundingClientRect().width < 200, null, { timeout: 3000 }).catch(() => {});
    const mini = await pT.evaluate(() => { const body = document.querySelector('#cardCard .r4-card'), c = document.getElementById('card3DFlipper').getBoundingClientRect(), v = body.getBoundingClientRect();
      return { mini: body.dataset.mini, scrolled: body.scrollTop > 0, inView: c.top >= v.top - 1 && c.bottom <= v.bottom && c.width > 60, small: c.width < 200, w: Math.round(c.width) }; });
    ok('mini card: with a long box scrolled, the card stays in view, shrunk into the corner', mini.mini === 'on' && mini.scrolled && mini.inView && mini.small, JSON.stringify(mini));
    // The choices scroll away under a band as tall as the mini card, so none is left half under it (raven575's Play build
    // 562 run, 2026-11-23: the mini card hid the Dots picker, Style and Paper buttons, Icons and the hint)
    const band = await pT.evaluate(() => { const body = document.querySelector('#cardCard .r4-card'), st = getComputedStyle(body, '::before'), v = body.getBoundingClientRect(),
      c = document.getElementById('card3DFlipper').getBoundingClientRect();
      const below = [...body.querySelectorAll('button, select, label')].find(el => { const r = el.getBoundingClientRect(); return r.height > 0 && r.width > 0 && r.top > v.top + parseFloat(st.height) + 2 && r.bottom < v.bottom; });
      const br = below && below.getBoundingClientRect(), hit = below && document.elementFromPoint(br.left + br.width / 2, br.top + Math.min(br.height / 2, 6));
      return { pos: st.position, h: Math.round(parseFloat(st.height)), cardBottom: Math.round(c.bottom - v.top), bg: st.backgroundColor, below: below && (below.id || below.className), hitEl: hit && (hit.id || hit.tagName), belowHit: !!(hit && (hit === below || below.contains(hit))) }; });
    ok('mini card: it sits on a band across the box, at least as tall as the card, and a choice just under the band takes the tap',
      band.pos === 'sticky' && band.h >= band.cardBottom && band.h < 200 && band.bg !== 'rgba(0, 0, 0, 0)' && band.belowHit, JSON.stringify(band));
    // A category button changes the box where it is: no jump back to the top, the mini card stays (raven575's phone run, 2026-11-14)
    // (Paper is shorter than Logo: the box keeps its length so it can stay where it is)
    // (pressed where it is: Playwright's click would first scroll the button into view, which a finger never does)
    const was = await pT.$eval('#cardCard .r4-card', b => Math.round(b.scrollTop));
    await pT.$eval('#cardTabs [data-tab="paper"]', b => b.click()); await pT.waitForTimeout(400);
    const stay = await pT.$eval('#cardCard .r4-card', b => ({ was: 0, top: Math.round(b.scrollTop), room: Math.round(b.scrollHeight - b.clientHeight), mini: b.dataset.mini || 'off', tab: b.dataset.tab }));
    stay.was = was;
    ok('card tabs: a category button changes the box in place, without jumping back to the top or growing the card',
      stay.tab === 'paper' && stay.top >= was - 1 && stay.mini === 'on', JSON.stringify(stay));
    await pT.click('#cardTabs [data-tab="logo"]'); await pT.$eval('#cardCard .r4-card', b => b.scrollTo(0, b.scrollHeight)); await pT.waitForTimeout(500);
    await pT.waitForFunction(() => document.getElementById('card3DFlipper').getBoundingClientRect().width < 200, null, { timeout: 3000 }).catch(() => {});
    const turnedBefore = await pT.$eval('#card3DFlipper', el => el.style.transform);
    const cb = await pT.locator('#card3DFlipper').boundingBox();
    await pT.touchscreen.tap(cb.x + cb.width * 0.8, cb.y + cb.height / 2); await pT.waitForTimeout(900);
    const back = await pT.evaluate(() => ({ top: document.querySelector('#cardCard .r4-card').scrollTop, mini: document.querySelector('#cardCard .r4-card').dataset.mini || 'off', turn: document.getElementById('card3DFlipper').style.transform }));
    ok('mini card: a tap on it scrolls back to the whole card and does not spin it', back.top === 0 && back.mini === 'off' && back.turn === turnedBefore, JSON.stringify(back));
    // Flip card from a scrolled box turns the mini card where it is: no scroll back up, the choices stay put (raven575's
    // Android run, 2026-11-16: the jump back to the whole card pushed the choices down).
    // Waits on the state itself, not a fixed time: the mini flag follows the scroll a frame late, and a slow phone engine
    // (WebKit iPhone in CI) took over 0.5 s for that frame
    await pT.$eval('#cardCard .r4-card', b => b.scrollTo(0, b.scrollHeight));
    await pT.waitForFunction(() => document.querySelector('#cardCard .r4-card').dataset.mini === 'on', null, { timeout: 3000 }).catch(() => {});
    const miniAgain = await pT.$eval('#cardCard .r4-card', b => b.dataset.mini);
    const flipBtnBefore = await pT.$eval('#flipCardBtn', b => Math.round(b.getBoundingClientRect().top));
    await pT.$eval('#flipCardBtn', b => b.click());
    await pT.waitForFunction(() => document.querySelector('#cardCard .r4-card').dataset.face === 'back', null, { timeout: 3000 }).catch(() => {});
    await pT.waitForTimeout(800);
    const flipped = await pT.evaluate(() => ({ top: document.querySelector('#cardCard .r4-card').scrollTop, mini: document.querySelector('#cardCard .r4-card').dataset.mini || 'off', turn: document.getElementById('card3DFlipper').style.transform,
      btn: Math.round(document.getElementById('flipCardBtn').getBoundingClientRect().top) }));
    ok('mini card: Flip card turns the mini card where it is (no scroll back up, Flip card stays under the finger)', miniAgain === 'on' && flipped.top > 0 && flipped.mini === 'on' && flipped.turn !== turnedBefore && Math.abs(flipped.btn - flipBtnBefore) <= 2, JSON.stringify({ miniAgain: String(miniAgain), flipBtnBefore, ...flipped }));
    // QR side up: Checkers takes the head and his few QR picks replace Card design (raven575's phone run, 2026-11-14)
    await pT.waitForFunction(() => document.querySelector('#cardCard .r4-card').dataset.face === 'back', null, { timeout: 3000 }).catch(() => {});
    const qrSide = await pT.evaluate(() => ({ face: document.querySelector('#cardCard .r4-card').dataset.face, head: [hEmoji.textContent, hName.textContent, hTitle.textContent].join('|'),
      qr: qrDesign.getClientRects().length > 0, tabs: cardTabs.getClientRects().length > 0, swatches: paletteListContainer.getClientRects().length > 0, flip: flipCardBtn.getClientRects().length > 0,
      lists: ['cardQrColour', 'cardQrDots', 'cardQrEyes'].map(id => [...document.getElementById(id).options].map(o => o.value).join('/')) }));
    ok('QR side: the head says Checkers ("Your QR code") and QR code design (Colours, Dots, Corners) replaces Card design, Flip card stays',
      qrSide.face === 'back' && (EDITION_PLAIN || qrSide.head === '🦓|Checkers|Your QR code') && qrSide.qr && !qrSide.tabs && !qrSide.swatches && qrSide.flip
      && qrSide.lists[0].startsWith('themed/') && qrSide.lists[0].includes('/bw/') && qrSide.lists[1] === 'square/rounded/round/diamond/bars' && qrSide.lists[2] === 'square/rounded/circle', JSON.stringify(qrSide));
    // Phone test 562 (11-23): two pickers to a phone row left 38 px for the name, so it broke mid-word ("Squa|re", "Diamon|d")
    const qrNames = await pT.evaluate(() => {
      const ctx = document.createElement('canvas').getContext('2d'), cut = [];
      for (const b of document.querySelectorAll('#qrDesign .vcge-pick-btn .vcge-pick-text b, #qrDesign .vcge-pick-row .vcge-pick-text b')) {
        const cs = getComputedStyle(b); ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        const longest = Math.max(...b.textContent.replace(/\u2713/g, '').split(/\s+/).filter(Boolean).map(w => ctx.measureText(w).width));
        const room = b.getBoundingClientRect().width;
        if (room > 0 && longest > room + 0.5) cut.push(`${b.textContent.trim()} ${Math.round(longest)}>${Math.round(room)}`);
      }
      return cut;
    });
    ok('QR side: every Colours, Dots and Corners name fits its picker whole (no word broken mid-way)', qrNames.length === 0, JSON.stringify(qrNames));
    await pT.evaluate(() => { const f = document.getElementById('firstName'); f.value = 'Sam'; f.dispatchEvent(new Event('input', { bubbles: true })); }); await pT.waitForTimeout(300);
    const qrBefore = await pT.$eval('#qrCanvas', c => c.toDataURL());
    await pT.$eval('#cardQrDots', s => { s.value = 'round'; s.dispatchEvent(new Event('change')); }); await pT.waitForTimeout(200);
    const qrAfter = await pT.evaluate(() => ({ changed: document.getElementById('qrCanvas').toDataURL(), dots: document.getElementById('qrDotsSelect').value }));
    ok('QR side: a Dots pick redraws the card\'s QR at once and is the look Save QR image starts from', qrAfter.changed !== qrBefore && qrAfter.dots === 'round', qrAfter.dots);
    await pT.$eval('#flipCardBtn', b => b.click()); await pT.waitForTimeout(1000);
    const frontAgain = await pT.evaluate(() => ({ head: [hEmoji.textContent, hName.textContent].join('|'), qr: qrDesign.getClientRects().length > 0, tabs: cardTabs.getClientRects().length > 0 }));
    ok('QR side: turning back to the front brings Flipside and Card design back', (EDITION_PLAIN || frontAgain.head === '🦎|Flipside') && !frontAgain.qr && frontAgain.tabs, JSON.stringify(frontAgain));
    // A long name and title wrap onto more lines, whole, instead of ending in "…" (raven575's Play build 562 run,
    // 2026-11-23: "Checkers the Ze…", worse in Mono at Extra large)
    await pT.evaluate(() => {
      for (const [id, v] of [['firstName', 'Checkers'], ['lastName', 'the Zebra'], ['jobTitle', 'QR pilot: a whole person in a square']]) { const f = document.getElementById(id); f.value = v; f.dispatchEvent(new Event('input', { bubbles: true })); }
      for (const [id, v] of [['cardFontSelect', 'font-mono'], ['cardSizeSelect', 'xl']]) { const s = document.getElementById(id); s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); }
    }); await pT.waitForTimeout(300);
    const head = await pT.evaluate(() => ['previewFullName', 'previewTitle'].map(id => { const el = document.getElementById(id), st = getComputedStyle(el), lh = parseFloat(st.lineHeight);
      return { text: el.textContent, fits: el.scrollWidth <= el.clientWidth + 1, ellipsis: st.textOverflow === 'ellipsis' && st.whiteSpace === 'nowrap', lines: Math.round(el.offsetHeight / lh) }; }));   // (layout size: the card may be the shrunk mini card here)
    ok('card: a long name and title in Mono at Extra large wrap onto more lines, whole, with no "…"',
      head[0].text === 'Checkers the Zebra' && head.every(h => h.fits && !h.ellipsis && h.lines >= 2), JSON.stringify(head));
    await ctxT.close();
  }

  // MOD01 shared look: MOD-XX tags in Sixtyfour on every panel, 44 px buttons with 2 px outlines, the near-miss rim for taps
  {
    const ctxU = await browser.newContext({ hasTouch: true, viewport: { width: 1280, height: 800 } });
    const pU = await ctxU.newPage();
    const errorsU = [], missingU = [];
    pU.on('pageerror', e => errorsU.push(e.message));
    pU.on('response', r => { if (r.status() >= 400) missingU.push(`${r.status()} ${r.url()}`); });
    const sixtyfourU = [];
    pU.on('request', r => { if (/sixtyfour/i.test(r.url())) sixtyfourU.push(r.url()); });
    await pU.goto(ORIGIN); await pU.waitForTimeout(500);
    // 0.8 shell (Creative's mock-up): no MOD tag on any screen or sheet, so their Sixtyfour font is never fetched
    ok('0.8 shell: no MOD tag on any screen or sheet', await pU.evaluate(() => document.querySelectorAll('.mod-tag').length === 0));
    await pU.click('#navVault');
    ok('0.8 shell: the Vault sheet shows no tag either', await pU.isVisible('#vaultPage') && await pU.$$eval('#vaultPage .mod-tag', t => t.length) === 0);
    await pU.click('#vaultPage [data-sheet-close]'); await pU.waitForSelector('#vaultPage', { state: 'hidden' });
    ok('0.8 shell: every screen\'s content starts at the same padding (no room kept for tags on the 3D Card)',
      await pU.evaluate(() => getComputedStyle(document.querySelector('#cardCard > .deck-card-body')).paddingTop === getComputedStyle(document.querySelector('#cardFields > .deck-card-body')).paddingTop));
    ok('0.8 shell: the Sixtyfour font is never fetched', !sixtyfourU.length && await pU.evaluate(() => !Array.from(document.fonts).some(f => f.family.includes('Sixtyfour') && f.status !== 'unloaded')), sixtyfourU.join(' '));
    const small = await pU.evaluate(() => Array.from(document.querySelectorAll('button:not(.crop-handle), label'))
      .filter(b => (b.tagName === 'BUTTON' || b.querySelector(':scope > input[type=file]')) && b.offsetParent && getComputedStyle(b).visibility !== 'hidden' && !b.classList.contains('vcge-sr-only'))   // (the QR shortcut is for screen readers and keys only; a sheet still sliding away is hidden, not shown)
      .map(b => { const cs = getComputedStyle(b); return { id: b.id || b.textContent.trim().slice(0, 20), h: b.offsetHeight, w: b.offsetWidth, border: cs.borderTopWidth,
        ring: b.matches('.vcge-mark, .vcge-iconbtn, .vcge-step, .vcge-btn, .vcge-sheet-close, .vcge-trash, .vcge-lockbtn, .r2-quiet, .r2-reopen, .r2-sidebtn, .r2-start, .r2-shutter, .r2-close, .r2-zoom button')
          // (0.8 Welcome and Capture, R2: the mock-up's filled buttons, the shutter's ring and the chips over the picture need no ring)
          && (b.matches('.vcge-mark, .vcge-step, .vcge-btn-primary, .r2-start, .r2-close, .r2-zoom button') || (b.matches('.r2-shutter') && /inset/.test(cs.boxShadow)) || /0px 0px 0px 1(\.5)?px/.test(cs.boxShadow)) }; })
      .filter(b => b.h < 43.5 || b.w < 43.5 || (b.border !== '2px' && !b.ring)));
    ok('buttons: every visible button is at least 44 px with a 2 px outline (the shell\'s own buttons: a 1 px ring and a soft shadow, as in the mock-up)', small.length === 0, JSON.stringify(small));
    // A finger tap on the outer 4 px of a button is ignored; in the middle it works; a mouse click on the edge still works
    await pU.click('#navCard'); await pU.waitForTimeout(700);
    await pU.locator('#flipCardBtn').scrollIntoViewIfNeeded(); await pU.waitForTimeout(200);   // 0.8 Card: Flip card sits below the card
    const flip = await pU.locator('#flipCardBtn').boundingBox();
    const turned = () => pU.$eval('#card3DFlipper', el => el.style.transform);
    await pU.touchscreen.tap(flip.x + flip.width / 2, flip.y + 1.5); await settled(pU);
    ok('near miss: a tap on a button\'s edge does nothing', (await turned()) !== 'rotateY(180deg)', await turned());
    await pU.touchscreen.tap(flip.x + flip.width / 2, flip.y + flip.height / 2); await settled(pU);
    ok('a tap in the middle of the button works', (await turned()) === 'rotateY(180deg)', await turned());
    if (ENGINE === 'firefox') {
      // Playwright's Firefox sends no pointer events for the mouse in a page with touch turned on, so the app would never
      // see this click start. The mouse click runs in a mouse-only page instead.
      const ctxM = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const pM = await ctxM.newPage();
      await pM.goto(ORIGIN); await pM.waitForTimeout(500);
      await pM.click('#navCard'); await pM.waitForTimeout(700);
      await pM.locator('#flipCardBtn').scrollIntoViewIfNeeded(); await pM.waitForTimeout(200);
      const flipM = await pM.locator('#flipCardBtn').boundingBox();
      await pM.mouse.click(flipM.x + flipM.width / 2, flipM.y + 1.5); await settled(pM);
      const turnedM = await pM.$eval('#card3DFlipper', el => el.style.transform);
      ok('a mouse click on the edge still works (only fingers get the near-miss guard)', turnedM === 'rotateY(180deg)', `${turnedM} (mouse-only page)`);
      await ctxM.close();
    } else {
      // (the QR side shows its own picks above Flip card, so the button is measured again where it is now)
      await pU.locator('#flipCardBtn').scrollIntoViewIfNeeded(); await pU.waitForTimeout(200);
      const flipB = await pU.locator('#flipCardBtn').boundingBox();
      await pU.mouse.click(flipB.x + flipB.width / 2, flipB.y + 1.5); await settled(pU);
      ok('a mouse click on the edge still works (only fingers get the near-miss guard)', (await turned()) === 'rotateY(0deg)', await turned());
    }
    await pU.setViewportSize({ width: 390, height: 844 });
    // Read after two frames, as the header checks do: the header drops its names on its resize observer's frame.
    await pU.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    ok('phone width: the app reports the phone layout and nothing scrolls sideways', await pU.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--vcge-layout').trim() === 'phone' && document.documentElement.scrollWidth <= innerWidth));
    ok('shared look: no missing files, no page errors', missingU.length === 0 && errorsU.length === 0, missingU.concat(errorsU).join(' | '));
    await ctxU.close();
  }

  // MOD01 fixes from raven575's iPad video (2026-10-17): the header never overlaps, the swipe waits for the finger and
  // goes one card, the tablet's first card centres, Shutout's own icon, one lit icon for the 3D card, the timer strip
  // never covers a card's title, and the tour stays under the lock screen
  {
    // Playwright's Firefox has no mobile mode (isMobile); the iPad size and touch still apply there
    const ctxV = await browser.newContext({ hasTouch: true, ...(ENGINE === 'firefox' ? {} : { isMobile: true }), viewport: { width: 1024, height: 1366 } });
    const pV = await ctxV.newPage();
    const errorsV = [];
    pV.on('pageerror', e => errorsV.push(e.message));
    pV.on('console', m => { if (m.type() === 'error') errorsV.push('console: ' + m.text()); });
    await pV.goto(ORIGIN); await pV.waitForTimeout(500);
    const deckState = () => pV.evaluate(() => ({ deck: document.getElementById('deck').dataset.deck, card: document.documentElement.dataset.card }));
    // 0.8 shell: the top bar's buttons and the dock's buttons each sit in one row, clear of each other, inside the screen,
    // and nothing scrolls sideways (the old header's names and is-compact are gone with the old header)
    const header = () => pV.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => {
      const row = (sel) => Array.from(document.querySelectorAll(sel)).filter(b => b.offsetParent && b.offsetWidth > 1).map(b => { const r = b.getBoundingClientRect(); return { id: b.id, l: r.left, r: r.right, t: r.top, btm: r.bottom, spill: b.scrollWidth > b.clientWidth + 0.5 }; });
      const rows = [row('.vcge-bar button'), row('.vcge-steps button'), row('.vcge-actions button')];
      const overlaps = rows.flatMap(bs => bs.filter((b, i) => bs.some((a, j) => j < i && b.l < a.r - 0.5 && a.l < b.r - 0.5 && b.t < a.btm - 0.5 && a.t < b.btm - 0.5)).map(b => b.id));
      const all = rows.flat();
      done({ overlaps, spills: all.filter(b => b.spill).map(b => b.id), outside: all.filter(b => b.l < -0.5 || b.r > innerWidth + 0.5).map(b => b.id), wide: document.documentElement.scrollWidth > innerWidth,
        oneRow: rows.every(bs => bs.every(b => Math.abs((b.t + b.btm) / 2 - (bs[0].t + bs[0].btm) / 2) < 1)), iw: innerWidth, tier: document.documentElement.dataset.tier });
    }))));
    const clean = (h) => h.overlaps.length === 0 && h.spills.length === 0 && h.outside.length === 0 && !h.wide && h.oneRow;
    await pV.setViewportSize({ width: 1366, height: 1024 });
    const land = await header();
    ok('0.8 shell (iPad landscape): the top bar and the dock each keep their buttons in one row, nothing overlapping', clean(land), JSON.stringify(land));
    await setPin(pV, '1357');
    await pV.setViewportSize({ width: 1024, height: 1366 });
    const port = await header();
    ok('0.8 shell (iPad portrait, Lock button showing): nothing overlapping, nothing outside the screen (video #16)', await pV.isVisible('#lockVaultBtn') && clean(port), JSON.stringify(port));
    await pV.evaluate(() => { const t = document.getElementById('handToggle'); t.checked = true; t.dispatchEvent(new Event('change', { bubbles: true })); });
    const portLeft = await header();
    ok('0.8 shell (iPad portrait, left hand): the mirrored top bar is just as clear, every button inside the screen', await pV.evaluate(() => document.documentElement.dataset.hand) === 'left' && clean(portLeft), JSON.stringify(portLeft));
    await pV.evaluate(() => { const t = document.getElementById('handToggle'); t.checked = false; t.dispatchEvent(new Event('change', { bubbles: true })); });
    for (const w of [900, 390, 360]) {
      await pV.setViewportSize({ width: w, height: 800 });
      const hw = await header();
      ok(`0.8 shell at ${w} px: no button runs into another, nothing scrolls sideways`, clean(hw), JSON.stringify(hw));
    }
    // The dock (Creative's mock-up): on the bottom edge, every step at least 44 px tall and inside the screen, the screen
    // ends above it; the top bar keeps the session pill and Settings
    const dock = await pV.evaluate(() => { const n = document.querySelector('.vcge-dock').getBoundingClientRect(), d = document.getElementById('deck').getBoundingClientRect();
      const bs = [...document.querySelectorAll('.vcge-dock button')].filter(b => b.offsetWidth > 1).map(b => b.getBoundingClientRect());
      return { bottom: Math.round(innerHeight - n.bottom), top: Math.round(n.top), deckEnd: Math.round(d.bottom), tall: bs.every(r => r.height >= 44), inside: bs.every(r => r.left >= -0.5 && r.right <= innerWidth + 0.5),
        tools: [...document.querySelectorAll('.deck-tools button')].filter(b => b.offsetParent).every(b => b.getBoundingClientRect().bottom <= document.querySelector('.vcge-bar').getBoundingClientRect().bottom + 0.5) }; });
    ok('0.8 dock (phone): the steps and the two buttons sit on the bottom edge, 44 px tall, inside the screen; the screen ends above them; Vault and Settings stay up top',
      dock.bottom === 0 && dock.deckEnd <= dock.top + 1 && dock.tall && dock.inside && dock.tools, JSON.stringify(dock));
    await pV.setViewportSize({ width: 1024, height: 1366 }); await pV.waitForTimeout(300);
    await pV.click('#navWelcome'); await deckSettled(pV);
    const centred = await pV.evaluate(() => { const r = document.getElementById('cardWelcome').getBoundingClientRect(); return { l: r.left, r: innerWidth - r.right }; });
    ok('tablet: the screens sit in one column in the middle (the mock-up is a phone)', Math.abs(centred.l - centred.r) <= 1.5 && centred.l > 20, JSON.stringify(centred));
    ok('0.8 shell: the vCGE mark brings back the start page, where no step is lit (video #30, #91)', (await deckState()).card === 'welcome'
      && await pV.evaluate(() => Array.from(document.querySelectorAll('.vcge-step')).every(b => b.dataset.state === 'todo' && !b.hasAttribute('aria-current')))
      && await pV.$eval('#navWelcome', (b, plain) => (plain ? b.getAttribute('aria-label') === 'Start page: welcome and the tour' : /Shutout/.test(b.getAttribute('aria-label'))), EDITION_PLAIN));

    // A finger swipe on a screen goes one step in the swipe's direction (the dock's Back and the primary button do too).
    // The finger is sent through the Chrome DevTools Protocol, which only Chromium has. Real Chrome and Edge on a desktop
    // turn that sent touch into the browser's back-swipe, so the swipes run in Playwright's Chromium only.
    const cdp = ENGINE === 'chromium' ? await ctxV.newCDPSession(pV) : null;
    if (cdp && !CHANNELS[BROWSER]) {
      const touch = async (from, to, dy = 0) => {
        const y = 900; let x = from;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        const step = (to - from) / 12;
        for (let i = 1; i <= 12; i++) { x += step; await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + dy * i / 12 }] }); await pV.waitForTimeout(16); }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await pV.waitForTimeout(100); await deckSettled(pV); await pV.waitForTimeout(100);
      };
      await pV.click('#navCapture'); await deckSettled(pV);
      await touch(300, 600);
      ok('swipe: left to right goes back one step, to the start page (video #30)', (await deckState()).card === 'welcome', JSON.stringify(await deckState()));
      await touch(600, 580);
      ok('swipe: a nudge shorter than 24 px stays on the same screen', (await deckState()).card === 'welcome', JSON.stringify(await deckState()));
      await touch(700, 500);
      ok('swipe: right to left goes on to the next step', (await deckState()).card === 'capture', JSON.stringify(await deckState()));
      await touch(820, 60);  // starts inside the centred column (40rem), where the screens take the finger
      ok('swipe: a long fling still goes only one step, not two', (await deckState()).card === 'read', JSON.stringify(await deckState()));
      await touch(20, 400);
      ok('swipe: a swipe from the screen\'s edge is left to the browser (its back gesture)', (await deckState()).card === 'read', JSON.stringify(await deckState()));
      await touch(600, 500, -300);
      ok('swipe: a drag mostly up or down scrolls the screen and changes no step', (await deckState()).card === 'read', JSON.stringify(await deckState()));
    } else notRunHere('swipe: the screens under a finger (6 checks)', cdp ? 'real Chrome and Edge on a desktop turn a sent touch into the back-swipe, not a swipe' : 'touch is sent through the Chrome DevTools Protocol, which only Chromium has');

    // The 3D card's QR side: the Card step stays lit for either side, the hidden QR shortcut (screen readers, keys)
    // is current only while the back is up, and the Card step turns the card back to its front
    const lit = () => pV.$$eval('.vcge-steps [aria-current]', b => b.map(x => x.id).join(','));
    const litOnly = (id) => pV.waitForFunction((id) => Array.from(document.querySelectorAll('.vcge-steps [aria-current]')).map(x => x.id).join(',') === id, id, { timeout: 3000 }).catch(() => {});
    await pV.$eval('#navQr', b => b.click()); await litOnly('navCard,navQr');
    ok('0.8 shell: on the QR side the Card step is lit and the QR shortcut is current (video #82)', (await lit()) === 'navCard,navQr' && await pV.$eval('#navCard', b => b.dataset.state === 'now'), await lit());
    await pV.click('#navCard'); await litOnly('navCard'); await pV.waitForTimeout(800);
    ok('0.8 shell: the Card step turns the card back to its front and only it is current', (await lit()) === 'navCard' && (await pV.$eval('#card3DFlipper', el => el.style.transform)) === 'rotateY(0deg)', await lit());

    // The timer never covers a screen (video #95): the session pill's ring shows the time running out, the strip's band stays hidden
    await pV.click('#navFields'); await deckSettled(pV);
    await pV.fill('#firstName', 'Shutout'); await pV.waitForTimeout(1300);
    const strip = await pV.evaluate(() => ({ shown: !document.getElementById('vaultTimerStrip').classList.contains('hidden'), band: getComputedStyle(document.getElementById('vaultTimerBand')).display,
      pill: document.getElementById('sessTxt').textContent, bar: document.querySelector('.vcge-bar').getBoundingClientRect().bottom, top: document.getElementById('cardFields').getBoundingClientRect().top }));
    ok('0.8 shell: with a card in progress the session pill keeps only its ring (no number), no band hangs over the screen, and the screen starts below the bar',
      strip.shown && strip.band === 'none' && strip.pill === '' && strip.top >= strip.bar, JSON.stringify(strip));

    // The tour stays under the lock screen: a lock that comes down mid-tour is on top, its PIN box takes the keys
    await pV.click('#navWelcome'); await pV.waitForTimeout(700);
    await pV.click('#welcomeTourBtn'); await pV.waitForTimeout(700);
    await pV.evaluate(() => document.getElementById('lockVaultBtn').click());     // as the idle timer would
    await pV.waitForSelector('#vaultModal', { state: 'visible' });
    const onTop = await pV.evaluate(() => { const r = document.getElementById('vaultPin').getBoundingClientRect(); const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!el && !!el.closest('#vaultModal'); });
    ok('tour: the lock screen comes down on top of it and its PIN box can be reached (video #35)', onTop);
    await pV.focus('#vaultPin'); await pV.keyboard.press('ArrowRight');
    ok('tour: keys typed into the lock screen do not move the tour', (await pV.textContent('#tourStep')) === 'Step 1 of 6');
    await pV.fill('#vaultPin', '1357'); await pV.waitForSelector('#vaultModal', { state: 'hidden' }); await pV.waitForTimeout(300);
    // A sideways swipe on the tour goes to the next step, and back
    const swipeTour = async (from, to) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from, y: 300 }] });
      for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from + (to - from) * i / 8, y: 300 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await pV.waitForTimeout(500);
      return pV.textContent('#tourStep');
    };
    if (cdp) ok('tour: a swipe right to left goes to the next step, left to right back to the first (video #36)', (await swipeTour(800, 300)) === 'Step 2 of 6' && (await swipeTour(300, 800)) === 'Step 1 of 6');
    else notRunHere('tour: a swipe right to left goes to the next step, left to right back to the first (video #36)', 'touch is sent through the Chrome DevTools Protocol, which only Chromium has');
    await pV.click('#tourSkipBtn');
    ok('video fixes: no page errors', errorsV.length === 0, errorsV.join(' | '));
    await ctxV.close();
  }

  // 3D Card (MOD06, redesign step 8): fall themes on the card face, every line with its label, swipe-to-spin, toasts
  // at the top, the pilots as samples with their animal logos, the Logo controls on this card
  {
    // Playwright's Firefox sends no pointer events for the mouse in a page with touch turned on (only mousedown, mouseup
    // and click), so the presses below would never reach the app there. The app never looks for touch, so Firefox runs
    // this page without it.
    const ctx6 = await browser.newContext({ hasTouch: ENGINE !== 'firefox' });
    const p6 = await ctx6.newPage();
    const errors6 = [], external6 = [], missing6 = [];
    p6.on('pageerror', e => errors6.push(e.message));
    p6.on('console', m => { if (m.type() === 'error') errors6.push('console: ' + m.text()); });
    p6.on('request', r => { if (!r.url().startsWith(ORIGIN) && !/^(data|blob):/.test(r.url())) external6.push(r.url()); });
    p6.on('response', r => { if (r.status() >= 400) missing6.push(`${r.status()} ${r.url()}`); });
    await p6.goto(ORIGIN); await p6.waitForTimeout(300);
    await p6.click('#navCard'); await p6.waitForTimeout(700);
    const rgb = (hex) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;
    const face = () => p6.$eval('#cardFront', el => { const cs = getComputedStyle(el); return { bg: cs.backgroundColor, ink: cs.color }; });
    ok('card: the default theme is Slate Blue, on the card face and in the picker', (await face()).bg === rgb('#3e5572') && (await face()).ink === rgb('#eef3f9') && (await p6.textContent('#currentPaletteLabel')) === 'Slate Blue', JSON.stringify(await face()));
    // The make-it-cute touches (D2, D3): still pictures, hidden from screen readers, gone in the plain edition
    const cute = await p6.evaluate(() => {
      const peek = document.querySelector('#cardBack .card-peek'), tail = document.querySelector('#flipCardBtn .flip-tail'), btn = document.getElementById('flipCardBtn');
      const back = document.getElementById('cardBack').getBoundingClientRect(), qr = document.getElementById('qrCanvas').getBoundingClientRect(), pk = peek.getBoundingClientRect();
      return { peekShown: getComputedStyle(peek).display !== 'none', tailShown: getComputedStyle(tail).display !== 'none', hidden: peek.getAttribute('aria-hidden') === 'true' && tail.getAttribute('aria-hidden') === 'true',
        label: btn.textContent.trim(), noPress: getComputedStyle(peek).pointerEvents === 'none', moving: peek.getAnimations().length + tail.getAnimations().length,
        whole: pk.bottom <= back.bottom - 4 && pk.bottom >= back.bottom - 16 && pk.top > back.top && pk.left > back.left && pk.right <= back.right - 16 && pk.height >= 30, clearOfQr: pk.top >= qr.bottom || pk.left >= qr.right };
    });
    if (EDITION_PLAIN) ok('plain edition: no chameleon on the card\'s back and no tail on Flip card; the button still reads "Flip card"', !cute.peekShown && !cute.tailShown && cute.label === 'Flip card', JSON.stringify(cute));
    else ok('card: Flipside sits whole on the bottom edge of the back (none of it cut off), clear of the QR code, still and untouchable; Flip card has its curled tail and still reads "Flip card"; both hidden from screen readers',
      cute.peekShown && cute.tailShown && cute.hidden && cute.label === 'Flip card' && cute.noPress && cute.moving === 0 && cute.whole && cute.clearOfQr, JSON.stringify(cute));
    ok('card: with no logo the card has no rim', await p6.$eval('#card3DFlipper', el => !('rim' in el.dataset) && getComputedStyle(document.getElementById('cardFront'), '::after').opacity === '0'));
    ok('card: the picker lists the eight fall palettes in order', (await p6.$$eval('#paletteListContainer button', bs => bs.map(b => b.textContent.trim()).join('|'))) === 'Pumpkin|Maple|Harvest Gold|Cranberry|Spruce|Sage|Slate Blue|Twilight');
    // 0.8 Card (gap list row 17): the card comes first, then the spin note, the round colour swatches and the logo tip;
    // the old tool row above the card is gone
    const cardLayout = await p6.evaluate(() => {
      const body = document.querySelector('#cardCard .deck-card-body'), kids = [...body.children];
      const at = (el) => kids.findIndex(k => k === el || k.contains(el));
      const sw = [...document.querySelectorAll('#paletteListContainer button')].map(b => { const r = b.getBoundingClientRect(), cs = getComputedStyle(b); return { w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top), round: cs.borderTopLeftRadius === '50%' || parseFloat(cs.borderTopLeftRadius) >= r.width / 2 - 1, pressed: b.getAttribute('aria-pressed') }; });
      const card = document.getElementById('card3DFlipper').getBoundingClientRect(), flip = document.getElementById('flipCardBtn').getBoundingClientRect();
      return { firstIsCard: at(document.getElementById('card3DFlipper')) === 0, order: [at(document.getElementById('card3DFlipper')), at(body.querySelector('.r4-flipnote')), at(document.getElementById('paletteListContainer')), at(body.querySelector('.r4-logo')), at(document.getElementById('flipCardBtn'))],
        note: body.querySelector('.r4-flipnote').textContent.trim(), tip: body.querySelector('.r4-logo .r4-tip-line').textContent.trim(), sw, toolsBelow: flip.top > card.bottom, oldRow: !!document.getElementById('paletteDropdownBtn'), room: (c => { const cs = getComputedStyle(c); return Math.round(c.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)); })(document.querySelector('#cardCard .r4-card')) };
    });
    ok('0.8 card: the card first, then "Tap the right side to spin right, the left side to spin left.", round 44 px colour swatches in one row, or two rows of four on a narrow phone (Slate Blue pressed), the logo tip with its safe-area guide, then the style controls below the card',
      cardLayout.firstIsCard && cardLayout.order.every((v, i, a) => i === 0 || v > a[i - 1]) && cardLayout.note === 'Tap the right side to spin right, the left side to spin left.'
      && cardLayout.tip === 'Add a logo. You will see a safe-area guide so the rounded corners never clip it.' && cardLayout.sw.length === 8 && cardLayout.sw.every(b => b.w === 44 && b.h === 44 && b.round)
      // one row where eight fit (352 px); on a narrower phone (Galaxy S24, 360 px wide) two rows of four, as screens-r4.css lays them
      && (cardLayout.room >= 352 ? cardLayout.sw.every(b => b.top === cardLayout.sw[0].top) : cardLayout.sw.every((b, i) => b.top === cardLayout.sw[i < 4 ? 0 : 4].top) && cardLayout.sw[4].top > cardLayout.sw[0].top)
      && cardLayout.sw.filter(b => b.pressed === 'true').length === 1 && cardLayout.sw[6].pressed === 'true' && cardLayout.toolsBelow && !cardLayout.oldRow, JSON.stringify(cardLayout));
    await p6.click('#paletteListContainer [data-theme="pumpkin"]');
    ok('0.8 card: the picked swatch is the pressed one', (await p6.$$eval('#paletteListContainer button[aria-pressed="true"]', bs => bs.map(b => b.dataset.theme).join())) === 'pumpkin');
    ok('card: Pumpkin colours the whole face, front and back, with dark ink; the back too', (await face()).bg === rgb('#e8792b') && (await face()).ink === rgb('#2a1407') && (await p6.$eval('#cardBack', el => getComputedStyle(el).backgroundColor)) === rgb('#e8792b') && (await p6.textContent('#toastMessage')) === 'Card colour: Pumpkin stock', JSON.stringify(await face()));
    ok('card: the initials badge is the accent with the card colour on it', (await p6.$eval('#previewAvatar', el => [el.style.background, el.style.color].join('|'))) === `${rgb('#7a3309')}|${rgb('#e8792b')}`, await p6.$eval('#previewAvatar', el => el.style.background));
    // Every phone, email and site, each with its label; the third of a kind is left off the printed card
    await p6.click('#navFields'); await p6.waitForTimeout(500);
    await p6.fill('#firstName', 'Many'); await p6.fill('#lastName', 'Lines');
    for (const n of [0, 1]) { await p6.click('#addPhoneBtn'); await p6.click('#addEmailBtn'); }
    await p6.fill('#phoneValue0', '+1 (312) 555-0101'); await p6.fill('#phoneValue1', '+1 (312) 555-0102'); await p6.fill('#phoneValue2', '+1 (312) 555-0103');
    await p6.selectOption('#phoneType0', 'work'); await p6.selectOption('#phoneType1', 'mobile'); await p6.selectOption('#phoneType2', 'workFax');
    await p6.fill('#emailValue0', 'a@example.com'); await p6.fill('#emailValue1', 'b@example.com'); await p6.fill('#emailValue2', 'c@example.com');
    await p6.fill('#websiteValue0', 'https://example.com');
    const lines = await p6.evaluate(() => {
      const read = (id) => [...document.querySelectorAll(`#${id} .card-line`)].map(p => ({ label: p.querySelector('.card-line-label').textContent, value: p.querySelector('.card-line-value').textContent, printHidden: p.classList.contains('print:hidden') }));
      return { phones: read('previewPhones'), emails: read('previewEmails'), sites: read('previewWebsites') };
    });
    ok('card: every phone and email is on the card with its label (Work, Mobile, Work fax)', lines.phones.length === 3 && lines.phones.map(l => l.label).join('|') === 'Work|Mobile|Work fax' && lines.phones[2].value === '+1 (312) 555-0103' && lines.emails.length === 3 && lines.sites.length === 1 && lines.sites[0].value === 'https://example.com', JSON.stringify(lines));
    ok('card: past two of a kind a line is left off the printed card (no room on 2 in)', !lines.phones[0].printHidden && !lines.phones[1].printHidden && lines.phones[2].printHidden && lines.emails[2].printHidden && !lines.sites[0].printHidden, JSON.stringify(lines));
    ok('card: an empty list reads as before', (await p6.evaluate(() => { document.getElementById('websiteValue0').value = ''; document.getElementById('websiteValue0').dispatchEvent(new Event('input')); return document.querySelector('#previewWebsites .card-line').textContent; })) === 'No website');
    // The spin: a tap flips (0.8 mock-up: 620 ms with a soft ease out, settling exactly on the face); a sideways drag on the card
    // turns it and it settles on the nearest face; a drag from the screen edge is the browser's; the deck stays put.
    await p6.click('#navCard'); await p6.waitForTimeout(700);
    let flipper = await p6.locator('#card3DFlipper').boundingBox();
    const angle = () => p6.$eval('#card3DFlipper', el => el.style.transform);
    const frames = [];
    // The flip's clock starts when the app marks the card moving (data-spin="moving", set as the tween starts), not at the
    // first drawn frame: on a slow phone (iPhone WebKit, PR #65 job 137388950048) that first frame came about 80 ms late.
    await p6.evaluate(() => { window.__spin = []; window.__spinT = []; window.__spinStart = null; new MutationObserver((list) => { const el = document.getElementById('card3DFlipper'); for (const m of list) { if (m.attributeName === 'data-spin' && el.dataset.spin === 'moving' && window.__spinStart === null) window.__spinStart = performance.now(); if (m.attributeName === 'style') { window.__spin.push(el.style.transform); window.__spinT.push(performance.now()); } } }).observe(document.getElementById('card3DFlipper'), { attributes: true, attributeFilter: ['style', 'data-spin'] }); });
    await p6.click('#flipCardBtn'); await settled(p6);
    frames.push(...await p6.evaluate(() => window.__spin));
    const spinT = await p6.evaluate(() => window.__spinT);
    const spinStart = await p6.evaluate(() => window.__spinStart);
    const degs = frames.map(f => parseFloat(/rotateY\(([-\d.]+)deg\)/.exec(f)[1]));
    const flipMs = spinT.length && spinStart !== null ? Math.round(spinT[spinT.length - 1] - spinStart) : 0;
    ok('0.8 card: a flip takes about 0.62 s with a soft ease out (many smooth frames, never past 180, never back) and settles exactly on 180', (await angle()) === 'rotateY(180deg)' && degs.length >= 15 && Math.max(...degs) === 180 && degs.every((d, i) => i === 0 || d >= degs[i - 1]) && flipMs >= 560 && flipMs <= 1000 && (await p6.$eval('#card3DFlipper', el => el.dataset.spin)) === 'still', JSON.stringify({ flipMs, firstFrameMs: spinT.length && spinStart !== null ? Math.round(spinT[0] - spinStart) : null, n: degs.length, degs: degs.map(Math.round) }));
    // Measured again once the card is in view: on a short phone the 0.8 dock covers the bottom of the deck, and the
    // Flip click above may have scrolled the card body, so the first box can be stale or partly under the dock.
    // Flip card turns the card where it is (raven575's Android run, 2026-11-16), so a body scrolled to reach it leaves
    // the mini card, which takes no drags: back to the top first, the whole card.
    await p6.$eval('#cardCard .r4-card', b => b.scrollTo(0, 0));
    await p6.waitForFunction(() => !document.querySelector('#cardCard .r4-card').dataset.mini, null, { timeout: 3000 }).catch(() => {});
    await p6.locator('#card3DFlipper').scrollIntoViewIfNeeded(); await p6.waitForTimeout(400);
    flipper = await p6.locator('#card3DFlipper').boundingBox();
    const cx = flipper.x + flipper.width / 2, cy = flipper.y + flipper.height / 2;
    // Which events reach the card (for the failure detail: desktop WebKit sent neither a lift nor a click after a drag).
    await p6.evaluate(() => {
      window.__cardEvents = [];
      const el = document.getElementById('card3DFlipper');
      for (const t of ['pointerdown', 'pointerup', 'pointercancel', 'gotpointercapture', 'lostpointercapture', 'mousedown', 'mouseup', 'click']) {
        el.addEventListener(t, (e) => window.__cardEvents.push(`${t}:${e.pointerId ?? ''}:${e.target === el ? 'card' : e.target.tagName}`), true);
      }
    });
    const cardEvents = () => p6.evaluate(() => window.__cardEvents.splice(0).join(' '));
    await p6.mouse.move(cx - flipper.width * 0.3, cy); await p6.mouse.down();
    for (let i = 1; i <= 8; i++) await p6.mouse.move(cx - flipper.width * 0.3 + flipper.width * 0.6 * i / 8, cy);
    const midway = await angle();
    await p6.mouse.up(); await settled(p6);
    ok('card: a sideways drag across the card turns it with the finger and it settles on the front', /rotateY\(2[5-9]\d|rotateY\(3[0-5]\d/.test(midway) && (await angle()) === 'rotateY(0deg)', `${midway} -> ${await angle()}`);
    const dragEvents = await cardEvents();
    const noSelect = await p6.evaluate(() => { const st = getComputedStyle(document.getElementById('card3DFlipper')); return { select: st.userSelect || st.webkitUserSelect, picked: String(getSelection()) }; });
    ok('card: a drag across the card selects none of its text (no text drag can take the next press)', noSelect.select === 'none' && noSelect.picked === '', JSON.stringify(noSelect));
    await p6.mouse.move(cx, cy); await p6.mouse.down(); await p6.mouse.move(cx + 3, cy); await p6.mouse.up(); await settled(p6);
    ok('card: a drag shorter than a tap still counts as a tap (flips)', (await angle()) === 'rotateY(180deg)', `${await angle()} | drag: ${dragEvents} | tap: ${await cardEvents()}`);
    // WebKit sends no click after a drag: a drag with no click after it must not eat the next tap.
    await p6.evaluate(([x, y]) => {
      const el = document.getElementById('card3DFlipper'), o = { pointerId: 41, pointerType: 'mouse', button: 0, bubbles: true, cancelable: true, clientY: y };
      el.dispatchEvent(new PointerEvent('pointerdown', { ...o, clientX: x }));
      el.dispatchEvent(new PointerEvent('pointermove', { ...o, clientX: x + 60 }));
      // (the finger stops before it lifts: a slow drag, not a flick)
      return new Promise(r => setTimeout(() => { el.dispatchEvent(new PointerEvent('pointerup', { ...o, clientX: x + 60 })); r(); }, 200));
    }, [cx - 30, cy]);
    await settled(p6);
    const afterDrag = await angle();
    await p6.mouse.click(cx + flipper.width * 0.25, cy); await settled(p6);
    const faceNow = await p6.$eval('#card3DFlipper', el => el.dataset.face);
    ok('card: after a drag the browser sent no click for (WebKit), the next tap still flips', afterDrag === 'rotateY(180deg)' && (await angle()) !== afterDrag && faceNow === 'front', `${afterDrag} -> ${await angle()} ${faceNow}`);
    await p6.$eval('#flipCardBtn', b => b.click()); await settled(p6);   // (no scroll to reach it: the card stays whole, not mini)
    // Flip card keeps its button under the finger by scrolling the box as far as the button moved (cardTabs.js). On the
    // iPhone profile the back's QR picks (a full row each since Play 562 finding 13) push it past the mini card's 40%,
    // and a mini card takes a tap as "show the whole card". These checks are about the whole card, so it comes back first.
    await p6.evaluate(() => { const b = document.querySelector('#cardCard .r4-card'); if (b) b.scrollTop = 0; });
    await p6.waitForFunction(() => document.querySelector('#cardCard .r4-card')?.dataset.mini !== 'on', null, { timeout: 5000 }).catch(() => {});
    // A tap is taken on the lift, not from a click: a press and lift with no click after it (as WebKit sends after a
    // drag) flips the card, and el.click() with no press behind it flips it too, the short way.
    const faceBefore = await p6.$eval('#card3DFlipper', el => el.dataset.face);
    await p6.evaluate(([x, y]) => {
      const el = document.getElementById('card3DFlipper'), o = { pointerId: 42, pointerType: 'mouse', button: 0, bubbles: true, cancelable: true, clientX: x, clientY: y };
      el.dispatchEvent(new PointerEvent('pointerdown', o));
      el.dispatchEvent(new PointerEvent('pointerup', o));
    }, [cx + flipper.width * 0.25, cy]);
    await settled(p6);
    const faceLifted = await p6.$eval('#card3DFlipper', el => el.dataset.face);
    await p6.$eval('#card3DFlipper', el => el.click()); await settled(p6);
    const faceClicked = await p6.$eval('#card3DFlipper', el => el.dataset.face);
    ok('card: a press and lift with no click after it flips the card; a click with no press behind it flips it back', faceLifted !== faceBefore && faceClicked === faceBefore, `${faceBefore} -> ${faceLifted} -> ${faceClicked}`);
    // A click with no pointer events before it (an older browser; Playwright's mouse in Firefox with touch on) still flips.
    await p6.waitForTimeout(700);
    await p6.evaluate(([x, y]) => document.getElementById('card3DFlipper').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: y })), [cx + flipper.width * 0.25, cy]);
    await settled(p6);
    const faceMouseOnly = await p6.$eval('#card3DFlipper', el => el.dataset.face);
    ok('card: a click with no pointer events before it flips the card', faceMouseOnly !== faceBefore, `${faceBefore} -> ${faceMouseOnly}`);
    await p6.$eval('#flipCardBtn', b => b.click()); await settled(p6);   // (no scroll to reach it: the card stays whole, not mini)
    // From the keyboard the card turns with its Flip card button (the card itself is not a stop in the tab order).
    const faceUp = () => p6.$eval('#card3DFlipper', el => el.dataset.face);
    await p6.focus('#flipCardBtn'); await p6.keyboard.press('Enter'); await settled(p6);
    const faceEnter = await faceUp();
    await p6.keyboard.press('Space'); await settled(p6);
    const faceSpace = await faceUp();
    ok('card: from the keyboard, Enter and then Space on Flip card each turn the card over', faceEnter !== faceBefore && faceSpace === faceBefore && (await p6.$eval('#card3DFlipper', el => el.tabIndex)) < 0, `${faceBefore} -> ${faceEnter} -> ${faceSpace}`);
    const cardName = () => p6.evaluate(() => document.documentElement.dataset.card);
    // (focus on Flip card scrolled the box to it on a short phone: back to the whole card, which takes drags)
    await p6.$eval('#cardCard .r4-card', b => b.scrollTo(0, 0));
    await p6.waitForFunction(() => !document.querySelector('#cardCard .r4-card').dataset.mini, null, { timeout: 3000 }).catch(() => {});
    await p6.waitForTimeout(400);
    await p6.mouse.move(cx, cy); await p6.mouse.down();
    for (let i = 1; i <= 6; i++) await p6.mouse.move(cx + flipper.width * 0.2 * i / 6, cy);
    await p6.waitForTimeout(200);   // held still before the lift: a slow drag, not a flick
    await p6.mouse.up(); await settled(p6); await p6.waitForTimeout(400);
    ok('card: a short slow drag settles back on the same face and the deck stays on this card', (await angle()) === 'rotateY(180deg)' && (await cardName()) === 'card', `${await angle()} ${await cardName()}`);
    // A flick (raven575's Android run, 2026-11-16: a quick swipe sprang back): the same short drag, let go while still
    // moving fast, finishes the turn the way it went; a flick back the other way turns it back.
    const flick = (dir) => p6.evaluate(([x, y, dir]) => new Promise((done) => {
      const el = document.getElementById('card3DFlipper'), o = { pointerId: 43, pointerType: 'touch', isPrimary: true, button: 0, bubbles: true, cancelable: true, clientY: y };
      el.dispatchEvent(new PointerEvent('pointerdown', { ...o, clientX: x }));
      let i = 0;
      const step = () => {
        i += 1;
        el.dispatchEvent(new PointerEvent('pointermove', { ...o, clientX: x + dir * 18 * i }));
        if (i < 4) setTimeout(step, 16); else { el.dispatchEvent(new PointerEvent('pointerup', { ...o, clientX: x + dir * 18 * i })); done(); }
      };
      setTimeout(step, 16);
    }), [cx, cy, dir]);
    await flick(1); await settled(p6);
    const flickedOver = await angle(), flickFace = await p6.$eval('#card3DFlipper', el => el.dataset.face);
    await flick(-1); await settled(p6);
    ok('card: a quick flick of a fifth of the card turns it over, and a flick back turns it back', flickedOver === 'rotateY(0deg)' && flickFace === 'front' && (await angle()) === 'rotateY(180deg)', `${flickedOver} ${flickFace} -> ${await angle()}`);
    await p6.mouse.move(20, cy); await p6.mouse.down(); await p6.mouse.move(200, cy); await p6.mouse.up(); await settled(p6);
    ok('card: a drag that starts within 48 px of the screen edge does not spin the card', (await angle()) === 'rotateY(180deg)', await angle());
    await p6.emulateMedia({ reducedMotion: 'reduce' });
    await p6.evaluate(() => { window.__spin = []; });
    await p6.$eval('#flipCardBtn', b => b.click());   // (no scroll to reach it: the card stays whole, not mini)
    ok('card: under reduce motion the flip is instant (one frame)', (await angle()) === 'rotateY(0deg)' && (await p6.evaluate(() => window.__spin.length)) === 1, JSON.stringify(await p6.evaluate(() => window.__spin)));
    await p6.emulateMedia({ reducedMotion: 'no-preference' });
    // Toasts: at the top, 3 s, a tap dismisses, a hold keeps it until 3 s after the release
    // The page notes when the toast shows, so its 3 s are timed on the page's own clock, not from before the tap
    await p6.evaluate(() => { const t = document.getElementById('toast'); window.__toastAt = null;
      new MutationObserver(() => { if (window.__toastAt === null && !t.classList.contains('opacity-0')) window.__toastAt = performance.now(); }).observe(t, { attributes: true, attributeFilter: ['class'] }); });
    await p6.click('#paletteListContainer [data-theme="sage"]');
    // It slides in over 0.26 s. Measured once it has landed, not after a fixed 0.4 s: the iPhone job (PR run 45048139081)
    // measured it still 16 px low, mid-slide, over the dock.
    await p6.waitForFunction(() => { const t = document.getElementById('toast'); return !t.classList.contains('opacity-0') && t.getAnimations().length === 0; }, null, { timeout: 5000 }).catch(() => {});
    const toastBox = await p6.locator('#toast').boundingBox();
    // Phone test 562 finding 10 (raven575 picked "Top", 11-23): near the top, never over the top bar, over no button, far
    // from the dock (the iPhone profile can scroll the page so the bar is partly off screen: the toast stays put)
    const toastRoom = await p6.evaluate(() => {
      const t = document.getElementById('toast').getBoundingClientRect(), barBottom = document.querySelector('.vcge-bar').getBoundingClientRect().bottom;
      const covers = [...document.querySelectorAll('button, a, input, select, [role="button"]')].filter(el => !el.closest('#toast') && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
        .map(el => [el, el.getBoundingClientRect()]).filter(([, r]) => r.width && r.left < t.right && t.left < r.right && r.top < t.bottom && t.top < r.bottom).map(([el]) => el.id || el.className);
      return { top: t.top, bottom: t.bottom, barBottom, dockTop: document.querySelector('.vcge-dock').getBoundingClientRect().top, covers };
    });
    ok('0.8 shell: the toast shows as a pill at the top, just under the top bar, over no button and clear of the dock', toastRoom.top >= Math.max(toastRoom.barBottom, 0) - 1 && toastRoom.top <= 120 && toastRoom.bottom < toastRoom.dockTop && toastRoom.covers.length === 0 && await p6.isVisible('#toast'), JSON.stringify({ toastBox, ...toastRoom }));
    await p6.waitForFunction(() => window.__toastAt !== null && performance.now() - window.__toastAt >= 2600, null, { polling: 50, timeout: 5000 }).catch(() => {});
    const at26 = await p6.evaluate(() => ({ shown: !document.getElementById('toast').classList.contains('opacity-0'), ms: window.__toastAt === null ? null : Math.round(performance.now() - window.__toastAt) }));
    ok('toast: still there at 2.6 s', at26.shown && at26.ms !== null && at26.ms >= 2600 && at26.ms < 3000, JSON.stringify(at26));
    await p6.waitForTimeout(700);
    ok('toast: gone after 3 s', await p6.$eval('#toast', t => t.classList.contains('opacity-0')));
    await p6.click('#paletteListContainer [data-theme="maple"]');
    await p6.waitForTimeout(400);   // after the slide-in
    // A real tap at the toast's middle. The page's own hit test must say the tap reaches the toast (not the 3D card under
    // it), then the mouse presses at exactly that point. Not p6.click('#toastMessage'): on iPhone WebKit, Playwright's own
    // pre-click check can report the card's .card-lines layer as covering the toast while the page's elementFromPoint at
    // the same point is #toastMessage (CI runs 44958665496 and 44851801150 logged both), so it waited 30 s and failed
    // on a tap the app handles. The flip check below proves the card was not turned by the tap.
    const toastTap = await p6.evaluate(() => { const r = document.getElementById('toastMessage').getBoundingClientRect();
      const x = r.x + r.width / 2, y = r.y + r.height / 2, el = document.elementFromPoint(x, y);
      return { x, y, hit: el && (el.id || el.className), onToast: !!(el && el.closest('#toast')), turn: document.getElementById('card3DFlipper').style.transform };
    });
    console.log('toast hit:', JSON.stringify(toastTap));
    ok('toast: a tap at its middle reaches the toast, not the card under it', toastTap.onToast, JSON.stringify(toastTap));
    await p6.mouse.click(toastTap.x, toastTap.y);
    // Waits for the app's own signal (hideToast adds opacity-0), never a fixed clock. 1.5 s is well inside the toast's own 3 s
    // timer, so the timer cannot pass this check for a tap that failed to dismiss.
    const tapGone = await p6.waitForFunction(() => document.getElementById('toast').classList.contains('opacity-0'), null, { timeout: 1500 }).then(() => true, () => false);
    ok('toast: a tap dismisses it at once', tapGone);
    ok('toast: the tap does not turn the card', (await p6.$eval('#card3DFlipper', f => f.style.transform)) === toastTap.turn, JSON.stringify(toastTap));
    await p6.click('#paletteListContainer [data-theme="spruce"]');
    await p6.waitForTimeout(400);   // measured after the slide-in, or the press lands where the toast was, not where it is
    const tb = await p6.locator('#toast').boundingBox();
    await p6.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2); await p6.mouse.down();
    await p6.waitForTimeout(3600);
    ok('toast: held, it stays past 3 s', !(await p6.$eval('#toast', t => t.classList.contains('opacity-0'))));
    await p6.mouse.up();
    await p6.waitForTimeout(2500);
    ok('toast: still there 2.5 s after the release', !(await p6.$eval('#toast', t => t.classList.contains('opacity-0'))));
    await p6.waitForTimeout(800);
    ok('toast: gone 3 s after the release', await p6.$eval('#toast', t => t.classList.contains('opacity-0')));
    // The Logo controls live on this card (under its Logo button): upload on the right by its preview, Remove on the far left once there is a logo
    await p6.click('#cardTabs [data-tab="logo"]'); await p6.waitForTimeout(150);
    const ctl = await p6.evaluate(() => { const r = (id) => document.getElementById(id).getBoundingClientRect(); const card = r('cardCard'); return { upload: r('avatarUpload').width === 0 ? document.getElementById('avatarUpload').parentElement.getBoundingClientRect().left : 0, remove: r('removeAvatarBtn'), preview: r('formAvatarPreview'), inCard: document.getElementById('cardCard').contains(document.getElementById('avatarUpload')) && !document.getElementById('cardFields').contains(document.getElementById('avatarUpload')), cardLeft: card.left, cardW: card.width, label: document.getElementById('avatarUpload').parentElement.textContent.trim() }; });
    ok('logo: the upload reads "Logo", sits on the 3D Card (not the Fields card), on the right with its preview', ctl.inCard && ctl.label === 'Logo' && ctl.upload > ctl.cardLeft + ctl.cardW / 2 && ctl.preview.left < ctl.upload, JSON.stringify(ctl));
    ok('logo: no Remove button while there is no logo', !(await p6.isVisible('#removeAvatarBtn')));
    // A sample brings its animal as the logo (a bundled file, drawn on the device, kept in its own colours). Plain samples
    // have no logo: the badge shows the initials, and an uploaded logo stands in for the rest of these checks.
    const [s1First, s1Last] = samples()[1];
    const LOGO6 = '#previewAvatar img, #previewAvatar svg';   // a sample's own logo is a picture, an uploaded one is traced to a drawing
    await p6.click('#navFields'); await p6.waitForTimeout(500);
    await p6.selectOption('#fakeContactSelect', '1');   // Ghost the Raccoon (plain: Jordan Patel)
    if (EDITION_PLAIN) {
      await p6.waitForTimeout(500);
      ok('plain edition: a sample brings no logo; the badge shows the initials and there is no Remove button', !(await p6.$(LOGO6))
        && (await p6.textContent('#previewAvatar')).trim() === s1First[0] + s1Last[0] && !(await p6.isVisible('#removeAvatarBtn')));
      const mark = await p6.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 96; const x = c.getContext('2d');
        x.fillStyle = '#fff'; x.fillRect(0, 0, 96, 96); x.fillStyle = '#1d4ed8'; x.beginPath(); x.arc(48, 48, 34, 0, Math.PI * 2); x.fill(); return c.toDataURL('image/png'); });
      await p6.setInputFiles('#avatarUpload', { name: 'mark.png', mimeType: 'image/png', buffer: Buffer.from(mark.split(',')[1], 'base64') });
    }
    await p6.waitForFunction((sel) => !!document.querySelector(sel), LOGO6, { timeout: 5000 });
    await p6.waitForTimeout(300);
    const ghost = await p6.evaluate(() => ({ name: document.getElementById('previewFullName').textContent, theme: document.getElementById('currentPaletteLabel').textContent, logo: (document.querySelector('#previewAvatar img') || { src: document.querySelector('#previewAvatar svg') ? 'svg' : '' }).src.slice(0, 21), badge: getComputedStyle(document.getElementById('previewAvatar')).display !== 'none', remove: getComputedStyle(document.getElementById('removeAvatarBtn')).display !== 'none' }));
    ok(`sample: ${s1First} ${s1Last} lands with the Twilight theme and ${EDITION_PLAIN ? 'an uploaded' : 'the raccoon as a'} picture logo in the badge, Remove now shown`, ghost.name === `${s1First} ${s1Last}` && ghost.theme === 'Twilight' && ghost.logo === (EDITION_PLAIN ? 'svg' : 'data:image/png;base64') && ghost.badge && ghost.remove, JSON.stringify(ghost));
    // D1: the logo gives the card's rim its tint, once; grey in colour-blind mode, none in the plain edition
    await p6.waitForFunction(() => 'rim' in document.getElementById('card3DFlipper').dataset, null, { timeout: 5000 }).catch(() => {});
    await p6.waitForTimeout(700);   // the one fade-in
    const rim = () => p6.evaluate(() => { const f = document.getElementById('card3DFlipper'), st = getComputedStyle(document.getElementById('cardFront'), '::after');
      return { set: 'rim' in f.dataset, tint: f.style.getPropertyValue('--card-rim'), colour: st.borderTopColor, width: st.borderTopWidth, opacity: st.opacity, display: st.display }; });
    const rim6 = await rim();
    if (EDITION_PLAIN) ok('plain edition: the logo gives the card no rim', rim6.display === 'none', JSON.stringify(rim6));
    else ok('card: the logo tints the card\'s rim (3 px, in the logo\'s colour) and it holds still', rim6.set && /^rgb\(/.test(rim6.tint) && rim6.colour === rim6.tint && rim6.width === '3px' && rim6.opacity === '1', JSON.stringify(rim6));
    if (!EDITION_PLAIN) {
      await p6.evaluate(() => { document.documentElement.dataset.cb = '1'; });
      const cbRim = await rim();
      await p6.evaluate(() => { delete document.documentElement.dataset.cb; });
      ok('colour-blind mode: the card\'s rim is a neutral grey', cbRim.colour === 'rgb(148, 163, 184)', JSON.stringify(cbRim));
    }
    // Typing on the card does not read the logo again, so the rim never fades out and back in
    await p6.evaluate(() => { window.__rimOff = 0; new MutationObserver(() => { if (!('rim' in document.getElementById('card3DFlipper').dataset)) window.__rimOff++; }).observe(document.getElementById('card3DFlipper'), { attributes: true, attributeFilter: ['data-rim'] }); });
    await p6.click('#navFields'); await p6.fill('#jobTitle', 'Night Owl'); await p6.click('#navCard'); await p6.waitForTimeout(300);
    ok('card: editing the contact keeps the rim as it is (no second fade)', (await p6.evaluate(() => window.__rimOff)) === 0 && (await rim()).set);
    const [dl6] = await Promise.all([p6.waitForEvent('download'), p6.click('#downloadVcfBtn')]);
    const vcf6 = fs.readFileSync(await dl6.path(), 'utf8');
    const email6 = EDITION_PLAIN ? `${s1First}.${s1Last}@example.com`.toLowerCase() : 'vcge.app+ghost@gmail.com';
    ok(`sample: the .vcf carries the ${EDITION_PLAIN ? 'logo' : 'animal'} as a JPEG photo and the 555-01 number`, /PHOTO;TYPE=JPEG;ENCODING=b:/.test(vcf6) && vcf6.includes('+1 (202) 555-0102') && vcf6.includes(email6), vcf6.split('\r\n').filter(l => /^(TEL|EMAIL|PHOTO)/.test(l)).map(l => l.slice(0, 40)).join(' | '));
    await p6.click('#navCard'); await p6.waitForTimeout(500); await p6.click('#cardTabs [data-tab="logo"]'); await p6.waitForTimeout(150);
    const sides = await p6.evaluate(() => { const r = document.getElementById('removeAvatarBtn').getBoundingClientRect(), u = document.getElementById('avatarUpload').parentElement.getBoundingClientRect(); return { gap: u.left - r.right, removeText: document.getElementById('removeAvatarBtn').textContent.trim() }; });
    ok('logo: "Remove logo" sits well away from the upload (on the far left)', sides.removeText === 'Remove logo' && sides.gap > 80, JSON.stringify(sides));
    // Remove logo asks first (video finding #83): No keeps the logo, Yes removes it
    await p6.click('#removeAvatarBtn');
    const asked = await p6.evaluate(() => ({ question: !document.getElementById('removeLogoConfirm').classList.contains('hidden') && document.getElementById('removeLogoConfirm').textContent.includes('Remove the logo?'), button: !document.getElementById('removeAvatarBtn').classList.contains('hidden'), focus: document.activeElement.id, logo: !!document.querySelector('#previewAvatar img, #previewAvatar svg') }));
    ok('logo: Remove logo asks "Remove the logo?" first, focus on No, the logo still on', asked.question && !asked.button && asked.focus === 'removeLogoNo' && asked.logo, JSON.stringify(asked));
    await p6.click('#removeLogoNo');
    ok('logo: No keeps the logo and brings the Remove logo button back', !!(await p6.$(LOGO6)) && await p6.isVisible('#removeAvatarBtn') && !(await p6.isVisible('#removeLogoConfirm')));
    await p6.click('#removeAvatarBtn'); await p6.click('#removeLogoYes');
    ok('logo: Remove takes the logo off and says so; the initials are back', !(await p6.$(LOGO6)) && (await p6.textContent('#previewAvatar')).trim() === (EDITION_PLAIN ? s1First[0] + s1Last[0] : 'GR') && (await p6.textContent('#toastMessage')) === 'Logo removed.');
    ok('card: with the logo removed the rim goes too', await p6.$eval('#card3DFlipper', el => !('rim' in el.dataset) && !el.style.getPropertyValue('--card-rim')));
    await toastUndo(p6).catch(() => {});
    await p6.click('#navFields'); await p6.waitForTimeout(300);
    await p6.click('#clearFormBtn'); await toastUndo(p6);
    await p6.waitForTimeout(300);
    ok('sample: Undo after Clear brings the sample back without its logo (removed before) and with its theme', (await p6.inputValue('#firstName')) === s1First && (await p6.textContent('#currentPaletteLabel')) === 'Twilight' && !(await p6.$(LOGO6)));
    // The logo's look and the card's finish (raven575 test report, 2026-10-22)
    await p6.click('#navCard'); await p6.waitForTimeout(300); await p6.click('#cardTabs [data-tab="colour"]');
    // (easy + premium step 2: the card maker opens on Colour; Logo and Paper each have their own picture button)
    ok('card: on Colour the paper and logo controls are out of sight, so the card stays in view on a phone', !(await p6.$eval('#cardLookPanel', d => d.open)) && !(await p6.isVisible('#cardLookPanel .vcge-pick-btn'))
      && (await p6.getAttribute('#cardTabs [data-tab="colour"]', 'aria-pressed')) === 'true' && (await p6.textContent('#cardTabs [data-tab="logo"]')).trim() === 'Logo' && (await p6.textContent('#cardTabs [data-tab="paper"]')).trim() === 'Paper');
    ok('card: Card design says it changes this card only, over the card colours', (await p6.textContent('#cardDesignNote')).trim() === 'Changes this card only. The app keeps its look.' && await p6.isVisible('#cardDesignHead'));
    // (the guide fades in: WebKit runs no transitions on a page that is not in front, CI 11-02)
    await p6.bringToFront();
    await p6.click('#cardTabs [data-tab="logo"]'); await p6.waitForTimeout(400);
    // (a category button no longer scrolls the box to the top, so the full-size card is brought back here first)
    await p6.$eval('#cardCard .r4-card', b => b.scrollTo(0, 0)); await p6.waitForTimeout(400);
    await p6.waitForFunction(() => parseFloat(getComputedStyle(document.querySelector('#cardFront .r4-safe-guide')).opacity) > 0.3, null, { timeout: 3000 }).catch(() => {});
    ok('0.8 card: with Logo open the card shows its logo safe-area guide (a dashed outline inside the rounded corners)', await p6.$eval('#cardFront .r4-safe-guide', g => { const cs = getComputedStyle(g), r = g.getBoundingClientRect(), f = document.getElementById('cardFront').getBoundingClientRect(); return parseFloat(cs.opacity) > 0.3 && cs.borderTopStyle === 'dashed' && r.left - f.left >= 8 && f.bottom - r.bottom >= 8 && cs.pointerEvents === 'none' && g.getAttribute('aria-hidden') === 'true'; }),
      await p6.$eval('#cardFront .r4-safe-guide', g => { const cs = getComputedStyle(g), r = g.getBoundingClientRect(), f = document.getElementById('cardFront').getBoundingClientRect(); return JSON.stringify({ open: document.getElementById('cardLookPanel').open, opacity: cs.opacity, border: cs.borderTopStyle, left: Math.round(r.left - f.left), bottom: Math.round(f.bottom - r.bottom), pe: cs.pointerEvents }); }).catch(e => String(e).slice(0, 120)));
    const presets = await p6.$$eval('#logoPresetSelect optgroup', gs => gs.map(g => g.label + ':' + g.children.length));
    ok(EDITION_PLAIN ? 'plain edition: the ready-made logos are the eight palette pictures, with no team characters' : 'logo: the ready-made logos are every Team vCGE character (one per sample) and a picture for each of the eight palettes',
      JSON.stringify(presets) === JSON.stringify(EDITION_PLAIN ? ['To match a palette:8'] : [`Team vCGE:${samples().length}`, 'To match a palette:8']), JSON.stringify(presets));
    if (!EDITION_PLAIN) {
      const names = await p6.$$eval('#logoPresetSelect optgroup:first-of-type option', os => os.map(o => o.textContent));
      ok('logo: each Team vCGE logo is named as the sample is ("Ghost the Raccoon", never "the the")', names.includes(`${samples()[1][0]} ${samples()[1][1]}`) && !names.some(n => /\bthe the\b/i.test(n)), JSON.stringify(names));
    }
    await p6.selectOption('#logoPresetSelect', 'theme:pumpkin');
    await p6.waitForFunction(() => !!document.querySelector('#previewAvatar img'), null, { timeout: 5000 }).catch(() => {});
    await p6.waitForTimeout(300);
    const pick = await p6.evaluate(() => ({ toast: document.getElementById('toastMessage').textContent, img: !!document.querySelector('#previewAvatar img'), select: document.getElementById('logoPresetSelect').value, remove: !document.getElementById('removeAvatarBtn').classList.contains('hidden') }));
    ok('logo: a ready-made pumpkin goes on the card like an upload (Remove logo shown) and the picker is ready again', pick.toast === 'Logo: Pumpkin' && pick.img && pick.select === '' && pick.remove, JSON.stringify(pick));
    ok('0.8 card: a logo going on the card brings up its safe-area guide for a moment', (await p6.$eval('#card3DFlipper', el => el.dataset.guide)) === 'on');
    // offsetWidth: the logo's own size, before the card's 3D view and the deck scale it on screen (WebKit draws it 94%).
    const badge = () => p6.$eval('#previewAvatar', el => ({ w: el.offsetWidth, bg: el.style.background, ink: el.style.color }));
    const sizes = {};
    for (const k of ['sm', 'md', 'lg']) { await p6.selectOption('#logoSizeSelect', k); sizes[k] = (await badge()).w; }
    const rem = await p6.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
    ok('logo: Small, Medium and Large make the logo 4, 5 and 6 rem on screen (64, 80 and 96 px at the usual text size); Medium is the start', sizes.sm === Math.round(4 * rem) && sizes.md === Math.round(5 * rem) && sizes.lg === Math.round(6 * rem) && (await p6.$eval('#logoSizeSelect', s => s.options[0].value + s.options[1].value + s.options[2].value)) === 'smmdlg', JSON.stringify({ ...sizes, rem }));
    await p6.selectOption('#logoSizeSelect', 'md');
    await p6.click('#logoBgGroup [data-back="dark"]');
    const dark = await badge();
    await p6.evaluate(() => { const w = document.getElementById('logoBgPicker'); w.value = '#ff8800'; w.dispatchEvent(new Event('input', { bubbles: true })); });
    const wheel = { ...(await badge()), on: await p6.$eval('#logoBgPicker', w => w.classList.contains('is-on')), pressed: await p6.$$eval('#logoBgGroup [aria-pressed="true"]', bs => bs.length) };
    const wheelMark = await p6.$eval('#logoBgPicker', w => { const wrap = w.closest('.logo-bg-wheel-wrap'); return !!wrap && wrap.classList.contains('is-on') && getComputedStyle(wrap, '::after').content !== 'none'; });
    await p6.click('#logoBgGroup [data-back="auto"]');
    // Premium controls (raven575, 2026-11-23): the picked swatch shows a check mark as well as a ring, never colour alone
    const marks = await p6.evaluate(() => ({ auto: getComputedStyle(document.querySelector('#logoBgGroup [data-back="auto"]'), '::after').content,
      other: getComputedStyle(document.querySelector('#logoBgGroup [data-back="dark"]'), '::after').content,
      wheelOff: getComputedStyle(document.querySelector('.logo-bg-wheel-wrap'), '::after').content,
      card: getComputedStyle(document.querySelector('#paletteListContainer [aria-pressed="true"]'), '::after').content,
      cardOther: getComputedStyle(document.querySelector('#paletteListContainer [aria-pressed="false"]'), '::after').content,
      autoLook: getComputedStyle(document.querySelector('#logoBgGroup [data-back="auto"]')).backgroundImage.slice(0, 26) }));
    ok('premium controls: the picked card colour, behind-logo swatch or colour wheel carries a check mark; the others none; Auto shows the no-background checkerboard',
      marks.autoLook.startsWith('repeating-conic-gradient') && wheelMark && marks.auto !== 'none' && marks.other === 'none' && marks.wheelOff === 'none' && marks.card !== 'none' && marks.cardOther === 'none', JSON.stringify({ wheelMark, ...marks }));
    const auto = { ...(await badge()), pressed: await p6.$eval('#logoBgGroup [data-back="auto"]', b => b.getAttribute('aria-pressed')) };
    ok('logo: Dark gray sits behind the logo, the colour wheel sets any colour (no swatch then lit), Auto takes it away again',
      dark.bg === 'rgb(51, 65, 85)' && wheel.bg === 'rgb(255, 136, 0)' && wheel.on && wheel.pressed === 0 && auto.bg !== 'rgb(255, 136, 0)' && auto.pressed === 'true', JSON.stringify({ dark, wheel, auto }));
    const swatches = await p6.$$eval('#logoBgGroup button', bs => bs.map(b => b.getAttribute('aria-label')).join('|'));
    ok('logo: the quick picks are Auto, Mostly white, Light gray, Dark gray and Charcoal, each named for screen readers (no pure white or black)', swatches === 'Auto|Mostly white|Light gray|Dark gray|Charcoal', swatches);
    const finish = () => p6.evaluate(() => { const st = getComputedStyle(document.getElementById('cardFront'), '::before'); return { image: st.backgroundImage.slice(0, 22), opacity: st.opacity, z: st.zIndex, blur: st.filter, blend: st.mixBlendMode, off: document.getElementById('cardFinishStrength').disabled, blurOff: document.getElementById('cardFinishBlur').disabled }; });
    const paper = await finish();
    ok('card: Paper grain is the start (raven575, 2026-11-10): inline SVG noise laid on with overlay at 70% and an 8% soft blur (0.8 px), behind the text',
      paper.image.startsWith('url("data:image/svg+xm') && paper.opacity === '0.7' && paper.blur === 'blur(0.8px)' && paper.blend === 'overlay' && paper.z === '-1' && !paper.off && !paper.blurOff, JSON.stringify(paper));
    // The picture drop-down: a tap opens rows, each with its own sample in the card's colour; picking one sets the select
    await p6.click('#cardLookPanel .r4-look-group:first-of-type .vcge-pick-btn');
    const rows = await p6.$$eval('#cardLookPanel .r4-look-group:first-of-type [role="option"]', os => os.map(o => ({ name: o.querySelector('b').textContent, h: Math.round(o.getBoundingClientRect().height), sample: !!o.querySelector('.finish-sample') })));
    ok('card: the paper picker lists ten finishes with a picture each, every row at least 52 px tall for a finger',
      rows.map(r => r.name).join('|') === 'Paper grain|Cotton paper|Watercolour paper|Light thatch|Linen|Soft gradient|Corner glow|Dots|Stripes|Flat colour' && rows.every(r => r.h >= 52 && r.sample), JSON.stringify(rows));
    await p6.click('#cardLookPanel [role="option"][data-value="dots"]');
    const dots = await finish();
    await p6.fill('#cardFinishStrength', '30');
    const strong = await finish();
    // The slider's filled part follows the thumb (premium controls, 2026-11-23): 30 on 5 to 100 is 26.3% along
    const fill = await p6.$eval('#cardFinishStrength', el => ({ fill: el.style.getPropertyValue('--ctl-fill'), appearance: getComputedStyle(el).appearance }));
    ok('premium controls: the Strength slider is filled in the accent up to its thumb', fill.fill === '26.3%', JSON.stringify(fill));
    await p6.fill('#cardFinishBlur', '20');
    const soft = await finish();
    // Behind the text by construction: the texture is stacked below the face's own content (z-index -1) inside the face
    // (isolation), so it can never cover a line. (Hit-testing cannot see a pseudo-element, and on a phone the open
    // controls push the card under other layers.)
    const textOnTop = await p6.$eval('#cardFront', el => getComputedStyle(el).isolation === 'isolate');
    ok('card: Dots starts at its own 15%, the Strength slider takes it to 30% and Soft blur to 2 px, behind the text',
      (await p6.inputValue('#cardFinishSelect')) === 'dots' && dots.image.startsWith('radial-gradient') && dots.opacity === '0.15' && strong.opacity === '0.3' && soft.blur === 'blur(2px)' && dots.z === '-1' && textOnTop, JSON.stringify({ dots, strong, soft, textOnTop }));
    await p6.selectOption('#cardFinishSelect', 'flat');
    const flat = await finish();
    ok('card: Flat colour has no texture and both sliders are off', flat.image === 'none' && flat.off && flat.blurOff
      && (await p6.textContent('#cardLookPanel .r4-look-group:first-of-type .vcge-pick-btn b')) === 'Flat colour', JSON.stringify(flat));
    await p6.selectOption('#cardFinishSelect', 'paper');
    await p6.click('#removeAvatarBtn'); await p6.click('#removeLogoYes');
    ok('card: no page errors, nothing fetched from outside, no missing files', errors6.length === 0 && external6.length === 0 && missing6.length === 0, errors6.concat(external6, missing6).join(' | '));
    await ctx6.close();
  }

  // 3D Card (MOD06), the iPad test video of 2026-10-17: the header lights one side of the card and takes it back to the
  // front (#82), a tap turns the card the way a push there would and a sideways finger drag is the card's (#73), a logo
  // never clipped by its rounded tile (#74), more typefaces and a text size (#85), line icons with every value lined
  // up (#86), and the MOD tags clear of the card's controls (#87)
  {
    const ctxV = await browser.newContext({ hasTouch: true, viewport: { width: 1280, height: 900 } });
    const pV = await ctxV.newPage();
    const errorsV = [], externalV = [], missingV = [];
    pV.on('pageerror', e => errorsV.push(e.message));
    pV.on('console', m => { if (m.type() === 'error') errorsV.push('console: ' + m.text()); });
    pV.on('request', r => { if (!r.url().startsWith(ORIGIN) && !/^(data|blob):/.test(r.url())) externalV.push(r.url()); });
    pV.on('response', r => { if (r.status() >= 400) missingV.push(`${r.status()} ${r.url()}`); });
    await pV.goto(ORIGIN); await pV.waitForTimeout(300);
    const lit = () => pV.evaluate(() => ['navCard', 'navQr'].filter(id => document.getElementById(id).classList.contains('is-on')).join(','));
    const turn = () => pV.$eval('#card3DFlipper', el => el.style.transform);

    // #82: Flipside lights the front, Checkers the QR back, never both; Flipside turns the card back to its front
    await pV.click('#navCard'); await pV.waitForTimeout(700);
    ok('#82 (0.8 shell): on the 3D card the Card step is lit and current while the front is up, the QR shortcut is not', (await lit()) === 'navCard' && (await pV.getAttribute('#navCard', 'aria-current')) === 'step', await lit());
    await pV.$eval('#navQr', b => b.click()); await settled(pV);
    ok('#82 (0.8 shell): the QR shortcut turns the card to its QR side and is current too; the Card step stays lit', (await turn()) === 'rotateY(180deg)' && (await lit()) === 'navCard,navQr' && (await pV.getAttribute('#navQr', 'aria-current')) === 'step', `${await turn()} ${await lit()}`);
    await pV.click('#navCard'); await settled(pV);
    ok('#82 (0.8 shell): the Card step turns the card back to its front and the QR shortcut goes off', (await turn()) === 'rotateY(0deg)' && (await lit()) === 'navCard', `${await turn()} ${await lit()}`);
    await pV.click('#flipCardBtn'); await settled(pV);
    ok('#82 (0.8 shell): the Flip card button moves the QR shortcut\'s light with the card', (await lit()) === 'navCard,navQr', await lit());
    await pV.click('#navFields'); await pV.waitForTimeout(600);
    ok('#82 (0.8 shell): away from the 3D card neither is lit', (await lit()) === '', await lit());
    await pV.click('#navCard'); await settled(pV); await pV.waitForTimeout(300);
    ok('#82 (0.8 shell): the Card step from another screen arrives on the front', (await turn()) === 'rotateY(0deg)' && (await lit()) === 'navCard', `${await turn()} ${await lit()}`);

    // #73: a tap on the right half turns the card to the right (its right edge goes away: the angle rises), on the left
    // half the other way; the card still settles exactly on a face
    const fl = await pV.locator('#card3DFlipper').boundingBox();
    const spinFrames = async (x) => {
      await pV.evaluate(() => { window.__turn = []; window.__turnObs = new MutationObserver(() => window.__turn.push(parseFloat(/rotateY\(([-\d.]+)deg\)/.exec(document.getElementById('card3DFlipper').style.transform)[1]))); window.__turnObs.observe(document.getElementById('card3DFlipper'), { attributes: true, attributeFilter: ['style'] }); });
      await pV.mouse.click(x, fl.y + fl.height / 2); await settled(pV);
      return pV.evaluate(() => { window.__turnObs.disconnect(); return window.__turn; });
    };
    const right = await spinFrames(fl.x + fl.width * 0.8);
    ok('#73 tap: on the right half the card turns to the right (angles rise past 90 on the way to 180)', right.slice(0, -1).every(a => a >= 0) && right.some(a => a > 90 && a < 180) && (await turn()) === 'rotateY(180deg)', JSON.stringify(right));
    const left = await spinFrames(fl.x + fl.width * 0.2);
    ok('#73 tap: on the left half it turns the other way (the angle falls from 180 to 0) and settles on the front', left.slice(0, -1).every(a => a <= 180) && left.some(a => a > 0 && a < 90) && (await turn()) === 'rotateY(0deg)', JSON.stringify(left));
    const left2 = await spinFrames(fl.x + fl.width * 0.2);
    ok('#73 tap: on the left half from the front the angles go below 0 (the left edge goes away)', left2.slice(0, -1).some(a => a < -90) && (await turn()) === 'rotateY(180deg)', JSON.stringify(left2));
    await pV.click('#flipCardBtn'); await settled(pV);
    // A finger drag that starts sideways is held back from the deck's scroll (iOS gives it to the deck otherwise); one
    // that starts upright is left to scroll
    // WebKit has TouchEvent but no Touch constructor ("Illegal constructor"), so there the touches are plain points on a
    // cancelable event of the same type: the card's handlers read only touches[].clientX/clientY and preventDefault.
    const touchMove = (dx, dy) => pV.evaluate(([dx, dy]) => {
      const el = document.getElementById('card3DFlipper'), r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      let real = true;
      try { new Touch({ identifier: 7, target: el, clientX: x, clientY: y }); } catch { real = false; }
      const t = (cx, cy) => (real ? new Touch({ identifier: 7, target: el, clientX: cx, clientY: cy }) : { identifier: 7, target: el, clientX: cx, clientY: cy });
      const ev = (type, touches, changed) => {
        if (real) return new TouchEvent(type, { touches, changedTouches: changed, bubbles: true, cancelable: true });
        const e = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(e, { touches: { value: touches }, changedTouches: { value: changed } });
        return e;
      };
      el.dispatchEvent(ev('touchstart', [t(x, y)], [t(x, y)]));
      const move = ev('touchmove', [t(x + dx, y + dy)], [t(x + dx, y + dy)]);
      el.dispatchEvent(move);
      el.dispatchEvent(ev('touchend', [], [t(x + dx, y + dy)]));
      return move.defaultPrevented;
    }, [dx, dy]);
    ok('#73 swipe: a sideways finger drag on the card is kept from the deck (its first move is held back)', await touchMove(12, 3));
    ok('#73 swipe: an upright finger drag is left alone, so the page still scrolls', !(await touchMove(3, 12)));
    ok('#73 swipe: the card is still on its front and the deck on the 3D card', (await turn()) === 'rotateY(0deg)' && (await pV.evaluate(() => document.documentElement.dataset.card)) === 'card');
    // A real finger drag (the browser's own touch input, so the pointer starts captured by the line of text under the
    // finger, as on the iPad): it turns the card with the finger and settles on the far face (2026-10-18 iPad retest:
    // the capture handed over to the card ended the drag after the first few pixels)
    if (browser.browserType().name() === 'chromium') {
      const cdpV = await ctxV.newCDPSession(pV);
      const fr = await pV.locator('#card3DFlipper').boundingBox();
      const fx = fr.x + fr.width * 0.3, fy = fr.y + fr.height / 2;
      await cdpV.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: fx, y: fy }] });
      for (let i = 1; i <= 10; i++) await cdpV.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: fx + fr.width * 0.05 * i, y: fy }] });
      const halfway = await turn();
      await cdpV.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await settled(pV);
      ok('#73 swipe: a finger drag over the card\'s text turns it with the finger (half a card width, a quarter turn and more) and it settles on the back', /rotateY\((8[5-9]|9\d)(\.\d+)?deg\)/.test(halfway) && (await turn()) === 'rotateY(180deg)' && (await pV.evaluate(() => document.documentElement.dataset.card)) === 'card', `${halfway} -> ${await turn()}`);
      await pV.click('#flipCardBtn'); await settled(pV);
    }

    // #87 (0.8 shell: no MOD tags now): neither the bar, the head nor the dock lies on any of the card's controls
    const overlaps = await pV.evaluate(() => {
      const tags = Array.from(document.querySelectorAll('#vcgeHead, .vcge-dock, .vcge-bar')).map(t => t.getBoundingClientRect());   // 0.8 shell: the head, the dock and the bar
      // 0.8 Card: the style controls sit below the card and scroll; one scrolled out of the screen's own view is not under
      // the bar or dock, so only the part of each control inside the scrolling screen counts
      const view = document.querySelector('#cardCard .deck-card-body').getBoundingClientRect();
      const clip = (r) => ({ left: Math.max(r.left, view.left), right: Math.min(r.right, view.right), top: Math.max(r.top, view.top), bottom: Math.min(r.bottom, view.bottom) });
      const controls = Array.from(document.querySelectorAll('#cardCard button, #cardCard select, #cardCard label')).filter(c => c.offsetParent).map(c => [c.id || c.textContent.trim(), c.closest('.deck-card-body') ? clip(c.getBoundingClientRect()) : c.getBoundingClientRect()]).filter(([, r]) => r.right > r.left && r.bottom > r.top);
      const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      return controls.filter(([, r]) => tags.some(t => hit(t, r))).map(([id]) => id);
    });
    ok('#87: the bar, the head and the dock lie on none of the 3D Card\'s buttons (Flip card included)', overlaps.length === 0, JSON.stringify(overlaps));
    await pV.setViewportSize({ width: 390, height: 844 }); await pV.waitForTimeout(500);
    const overlapsPhone = await pV.evaluate(() => {
      const tags = Array.from(document.querySelectorAll('#vcgeHead, .vcge-dock, .vcge-bar')).map(t => t.getBoundingClientRect());   // 0.8 shell: the head, the dock and the bar
      const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      const view = document.querySelector('#cardCard .deck-card-body').getBoundingClientRect();   // 0.8 Card: only the part in the screen's view
      const clip = (r) => ({ left: Math.max(r.left, view.left), right: Math.min(r.right, view.right), top: Math.max(r.top, view.top), bottom: Math.min(r.bottom, view.bottom) });
      return Array.from(document.querySelectorAll('#cardCard button, #cardCard select, #cardCard label')).filter(c => c.offsetParent).map(c => [c.id, c.closest('.deck-card-body') ? clip(c.getBoundingClientRect()) : c.getBoundingClientRect()]).filter(([, r]) => r.right > r.left && r.bottom > r.top && tags.some(t => hit(t, r))).map(([id]) => id);
    });
    ok('#87: on a phone too', overlapsPhone.length === 0, JSON.stringify(overlapsPhone));
    await pV.setViewportSize({ width: 1280, height: 900 }); await pV.waitForTimeout(500);

    // #86: an icon in front of every line (handset, mobile, fax, envelope, globe, building or house), every value lined up
    await pV.click('#navFields'); await pV.waitForTimeout(500);
    await pV.fill('#firstName', 'Line'); await pV.fill('#lastName', 'Up');
    await pV.click('#addPhoneBtn'); await pV.click('#addPhoneBtn');
    await pV.selectOption('#phoneType0', 'work'); await pV.fill('#phoneValue0', '+1 (312) 555-0101');
    await pV.selectOption('#phoneType1', 'mobile'); await pV.fill('#phoneValue1', '+1 (312) 555-0102');
    await pV.selectOption('#phoneType2', 'workFax'); await pV.fill('#phoneValue2', '+1 (312) 555-0103');
    await pV.fill('#emailValue0', 'line@example.com'); await pV.fill('#websiteValue0', 'https://example.com');
    await pV.fill('#street', '233 South Wacker Drive'); await pV.fill('#city', 'Chicago');
    await pV.click('#navCard'); await pV.waitForTimeout(700);
    const readLines = () => pV.evaluate(() => Array.from(document.querySelectorAll('#cardFront .card-line')).map(p => {
      const icon = p.querySelector('.card-line-icon'), v = p.querySelector('.card-line-value');
      return { icon: icon ? icon.querySelector('use').getAttribute('href').split('#')[1] : null, iconShown: !!icon && getComputedStyle(icon).display !== 'none' && icon.getBoundingClientRect().width > 0,
        label: p.querySelector('.card-line-label').textContent, value: v.textContent, left: Math.round(v.getBoundingClientRect().left) };
    }));
    const withIcons = await readLines();
    ok('#86 lines: each line has the icon of its kind (handset, mobile, fax, envelope, globe, building for a work address)', withIcons.map(l => l.icon).join(',') === 'phone,device-mobile,printer,mail,world,building' && withIcons.every(l => l.iconShown), JSON.stringify(withIcons));
    ok('#86 lines: every value starts at the same place, the address too (it has its own label now)', new Set(withIcons.map(l => l.left)).size === 1 && withIcons[5].label === 'Work' && withIcons[5].value.startsWith('233 South Wacker Drive'), JSON.stringify(withIcons.map(l => [l.label, l.left])));
    ok('#86 lines: the icons are the header\'s own set, bundled (the sprite has every one)', await pV.evaluate(async () => { const t = await (await fetch('src/vendor/icons/app/sprite.svg')).text(); return ['phone', 'device-mobile', 'printer', 'mail', 'world', 'home', 'building'].every(id => t.includes(`<symbol id="${id}"`)); }));
    await pV.click('#cardIconsBtn');
    const noIcons = await readLines();
    ok('#86 lines: Icons off hides them and the labels name the line instead ("Work phone", "Mobile phone", "Work email")', noIcons.every(l => !l.iconShown) && noIcons.map(l => l.label).join('|') === 'Work phone|Mobile phone|Work fax|Work email|Work website|Work address' && (await pV.getAttribute('#cardIconsBtn', 'aria-pressed')) === 'false', JSON.stringify(noIcons.map(l => l.label)));
    ok('#86 lines: without icons the values still line up', new Set(noIcons.map(l => l.left)).size === 1, JSON.stringify(noIcons.map(l => l.left)));
    await pV.click('#cardIconsBtn');
    await pV.selectOption('#addressType', 'home').catch(() => {});
    await pV.evaluate(() => { const s = document.getElementById('addressType'); s.value = 'home'; s.dispatchEvent(new Event('change', { bubbles: true })); document.getElementById('street').dispatchEvent(new Event('input')); });
    ok('#86 lines: a home address gets the house', (await readLines())[5].icon === 'home');

    // #85: more typefaces (bundled ones the app already loads, and system fonts) and a text size, both on screen only
    const fontOptions = await pV.$$eval('#cardFontSelect option', os => os.map(o => o.value));
    ok('#85 fonts: eleven typefaces, the original three first', fontOptions.length === 11 && fontOptions.slice(0, 3).join(',') === 'font-sans,font-serif,font-mono', fontOptions.join(','));
    await pV.selectOption('#cardFontSelect', 'card-font-lexend');
    const lexend = await pV.evaluate(async () => { await document.fonts.load('16px Lexend'); return { family: getComputedStyle(document.getElementById('previewFullName')).fontFamily, loaded: document.fonts.check('16px Lexend'), back: document.getElementById('cardBack').classList.contains('card-font-lexend') }; });
    ok('#85 fonts: Lexend sets the card face and back, from the bundled file', /^"?Lexend/.test(lexend.family) && lexend.loaded && lexend.back, JSON.stringify(lexend));
    const sizeOf = () => pV.$eval('#previewFullName', el => parseFloat(getComputedStyle(el).fontSize));
    const medium = await sizeOf();
    await pV.selectOption('#cardSizeSelect', 'lg');
    const large = await sizeOf();
    await pV.selectOption('#cardSizeSelect', 'sm');
    const smallText = await sizeOf();
    ok('#85 size: Large and Small scale the card text (name 20 px medium)', medium === 20 && Math.abs(large - 23) < 0.1 && Math.abs(smallText - 17.5) < 0.1, `${medium} ${large} ${smallText}`);
    await pV.selectOption('#cardSizeSelect', 'xl');
    await pV.emulateMedia({ media: 'print' });
    const printed = await sizeOf();
    await pV.emulateMedia({ media: 'screen' });
    ok('#85 size: the printed card keeps its own size (a big setting cannot push lines off 3.5 x 2 in)', printed === 20, String(printed));
    await pV.click('#navFields'); await pV.waitForTimeout(400);
    await pV.click('#clearFormBtn');
    const clearedLook = await pV.evaluate(() => ({ font: document.getElementById('cardFontSelect').value, size: document.getElementById('cardSizeSelect').value }));
    await toastUndo(pV); await pV.waitForTimeout(200);
    const undoneLook = await pV.evaluate(() => ({ font: document.getElementById('cardFontSelect').value, size: document.getElementById('cardSizeSelect').value, icons: document.getElementById('cardIconsBtn').getAttribute('aria-pressed') }));
    ok('#85 Clear goes back to Sans and medium text; Undo brings back the typeface and the size', clearedLook.font === 'font-sans' && clearedLook.size === 'md' && undoneLook.font === 'card-font-lexend' && undoneLook.size === 'xl' && undoneLook.icons === 'true', JSON.stringify([clearedLook, undoneLook]));
    await pV.selectOption('#cardSizeSelect', 'md');

    // #74: a logo that fills its square (an opaque, many-coloured picture reaching its edges) sits inside the tile's
    // rounded corners: every corner of the picture is within the corner's arc, and the tile around it is the logo's edge colour
    await pV.click('#navCard'); await pV.waitForTimeout(600);
    const busy = await pV.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 300; const x = c.getContext('2d'); x.fillStyle = '#16213a'; x.fillRect(0, 0, 300, 300);
      for (let i = 10; i < 290; i += 12) { x.fillStyle = ['#38d6f0', '#f5d020', '#e0287a', '#7a3cf0'][(i - 10) / 12 % 4]; x.fillRect(i, 10, 6, 280); }
      return c.toDataURL('image/png'); });
    await pV.setInputFiles('#avatarUpload', { name: 'striped.png', mimeType: 'image/png', buffer: Buffer.from(busy.split(',')[1], 'base64') });
    // The tile is drawn again once the logo's shape is read: wait for the picture with its tile colour (not the initials)
    await pV.waitForFunction(() => ['previewAvatar', 'formAvatarPreview'].every(id => { const b = document.getElementById(id); return b.querySelector('img') && b.style.background !== ''; }), null, { timeout: 5000 });
    await pV.$eval('#cardTabs [data-tab="logo"]', b => b.click());   // the small preview sits under the card maker's Logo button
    const fit = await pV.evaluate(() => ['previewAvatar', 'formAvatarPreview'].map(id => {
      const box = document.getElementById(id), r = box.getBoundingClientRect(), i = box.firstElementChild.getBoundingClientRect(), rad = parseFloat(getComputedStyle(box).borderTopLeftRadius);
      const inArc = (x, y) => { const cx = x < r.left + rad ? r.left + rad : x > r.right - rad ? r.right - rad : x, cy = y < r.top + rad ? r.top + rad : y > r.bottom - rad ? r.bottom - rad : y; return Math.hypot(x - cx, y - cy) <= rad + 0.01; };
      return { id, inside: [[i.left, i.top], [i.right, i.top], [i.left, i.bottom], [i.right, i.bottom]].every(([x, y]) => inArc(x, y)), rad, inset: i.left - r.left, bg: box.style.background };
    }));
    ok('#74 logo: the picture\'s corners stay inside the rounded corners of the card tile and the small preview', fit.every(f => f.inside && f.rad >= 12), JSON.stringify(fit));
    ok('#74 logo: around an opaque logo the tile takes the logo\'s own edge colour (#16213a, within rounding)', fit.every(f => { const c = (/rgb\((\d+), (\d+), (\d+)\)/.exec(f.bg) || []).slice(1).map(Number); return c.length === 3 && [22, 33, 58].every((v, i) => Math.abs(c[i] - v) <= 2); }), JSON.stringify(fit.map(f => f.bg)));
    ok('3D Card video fixes: no page errors, nothing fetched from outside, no missing files', errorsV.length === 0 && externalV.length === 0 && missingV.length === 0, errorsV.concat(externalV, missingV).join(' | '));
    await ctxV.close();
  }

  // Step 10 (Airlock): the Share card, Ready to share, file names, the Export QR pop-up (styles, logo, Vault hand-off)
  {
    const ctxA = await browser.newContext({ acceptDownloads: true });
    const pA = await ctxA.newPage();
    const errorsA = [], externalA = [];
    pA.on('pageerror', e => errorsA.push(e.message));
    pA.on('console', m => { if (m.type() === 'error') errorsA.push('console: ' + m.text()); });
    pA.on('request', r => { if (!r.url().startsWith(ORIGIN) && !/^(data|blob):/.test(r.url())) externalA.push(r.url()); });
    await pA.goto(ORIGIN); await pA.waitForTimeout(300);
    const decodeCanvas = (id) => pA.evaluate((id) => { const c = document.getElementById(id); if (!c.width) return null; return { w: c.width, h: c.height, data: Array.from(c.getContext('2d').getImageData(0, 0, c.width, c.height).data) }; }, id)
      .then(q => { if (!q) return null; const r = jsQR(Uint8ClampedArray.from(q.data), q.w, q.h); return r && r.data; });
    const coloursOf = (id) => pA.evaluate((id) => { const c = document.getElementById(id), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; const seen = new Set(); for (let i = 0; i < d.length; i += 4) seen.add(`${d[i]},${d[i + 1]},${d[i + 2]}`); return [...seen]; }, id);
    const tA = (id) => pA.$eval('#' + id, el => el.textContent.trim());
    // The look is picture drop-downs (MOD01 pictureSelect): tap the button, then the row, as a person does, then report whether it took.
    // The centre logo is still a 1 px hidden radio inside a 44 px label (export.css).
    const pick = async (id, value) => { await pA.click(`#${id} + .vcge-pick .vcge-pick-btn`); await pA.click(`#${id} + .vcge-pick [role="option"][data-value="${value}"]`); return (await pA.inputValue('#' + id)) === value; };
    const pickFrame = (value) => pick('qrFrameSelect', value);
    const tapChoice = async (name, value) => {
      const select = { qrColour: 'qrColourSelect', qrDots: 'qrDotsSelect' }[name];
      if (select) return pick(select, value);
      const input = `input[name="${name}"][value="${value}"]`; await pA.click(`label:has(> ${input})`); return pA.isChecked(input);
    };

    // An empty card: the Share card says so instead of opening the pop-up or printing
    await pA.click('#navShare'); await pA.waitForTimeout(400);
    const shareCard = await pA.evaluate(() => {
      const ids = ['downloadVcfBtn', 'shareNativeBtn', 'copyVcardBtn', 'exportQrBtn', 'printCardBtn', 'emailBtn', 'smsBtn'];
      const rects = ids.map(id => document.getElementById(id).getBoundingClientRect());
      return { current: document.querySelector('.deck-card.is-current').id, heights: rects.map(r => Math.round(r.height)), allInside: rects.every(r => r.width > 0 && r.height > 0), title: document.getElementById('hTitle').textContent, hint: `${document.getElementById('shareVcfName').textContent}, ${document.getElementById('shareQrName').textContent}` };
    });
    ok('Share screen: all seven ways out on one screen, each at least 44 px tall, the head says "Share or save"', shareCard.current === 'cardShare' && shareCard.heights.every(h => h >= 44) && shareCard.allInside && shareCard.title === 'Share or save', JSON.stringify(shareCard));
    ok('Share card names the files after the contact in its Save rows; an empty card is "Contact"', shareCard.hint === 'Contact.vcf, Contact QR.png', shareCard.hint);
    // 0.8 Share (gap list row 18): "Ready to go.", then Save and Send groups whose rows say what leaves and where, then
    // the reminder that sharing does not clear the card
    const shareLayout = await pA.evaluate(() => {
      const body = document.querySelector('#cardShare .deck-card-body');
      const groups = [...body.querySelectorAll('.r4-group')].map(g => ({ head: g.querySelector('h4').textContent.trim(), rows: [...g.querySelectorAll('button.share-btn')].map(b => b.id), told: [...g.querySelectorAll('button.share-btn')].every(b => b.querySelector('b').textContent.trim() && b.querySelector('small').textContent.trim().length > 15) }));
      const done = body.querySelector('.r4-done'), tip = body.querySelector(':scope > .r4-tip');
      const order = [...body.children].filter(e => getComputedStyle(e).display !== 'none').map(e => e.classList.contains('r4-done') ? 'done' : e.classList.contains('r4-group') ? 'group' : e.classList.contains('r4-tip') ? 'tip' : e.tagName);
      return { groups, ready: done && done.textContent.includes('Ready to go.'), tip: tip && tip.textContent.trim(), order: order.join(','), vcfRow: [...document.getElementById('downloadVcfBtn').querySelectorAll('b, small')].map(e => e.textContent.trim()).join(' ') };
    });
    ok('0.8 Share: "Ready to go." first, then Save (.vcf, QR image, print) and Send (share, copy, email, text), each row naming what leaves and where, then the reminder that sharing does not clear the card',
      shareLayout.ready && shareLayout.order === 'done,group,group,tip' && JSON.stringify(shareLayout.groups.map(g => [g.head, g.rows])) === JSON.stringify([['Save', ['downloadVcfBtn', 'exportQrBtn', 'printCardBtn']], ['Send', ['shareNativeBtn', 'copyVcardBtn', 'emailBtn', 'smsBtn']]])
      && shareLayout.groups.every(g => g.told) && shareLayout.vcfRow === 'Save contact file Contact.vcf goes to your Downloads' && shareLayout.tip === 'Sharing does not clear the card. Lock or close the app to wipe it.', JSON.stringify(shareLayout));
    const plane = await pA.evaluate(() => { const e = document.querySelector('#cardShare > .vcge-emblem svg'), h = document.getElementById('hTitle').getBoundingClientRect(); if (!e) return null;
      const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; return { y: Math.round(y), headTop: Math.round(h.top), cardTop: Math.round(document.getElementById('cardShare').getBoundingClientRect().top),
        drawn: document.elementsFromPoint(x, Math.max(y, r.top + 4)).some(n => n.closest && n.closest('#cardShare > .vcge-emblem')) || getComputedStyle(document.getElementById('deck')).overflowY === 'visible' }; });
    ok('0.8 Share: Airlock\'s paper plane rises behind the head, beside the title, as in the mock-up (not clipped at the screen\'s top)', !!plane && plane.y < plane.cardTop && plane.y > plane.headTop - 60 && plane.drawn, JSON.stringify(plane));
    await pA.click('#exportQrBtn'); await pA.waitForTimeout(200);
    ok('empty card: QR PNG says to add a contact first, no pop-up', !(await pA.isVisible('#exportQrSheet')) && (await tA('toastMessage')) === 'Add a contact first.');
    await pA.click('#printCardBtn'); await pA.waitForTimeout(200);
    ok('empty card: Print / PDF says to add a contact first, no choice sheet', !(await pA.isVisible('#printChoiceSheet')));

    const lightsOff = await pA.evaluate(() => ({ lit: document.querySelectorAll('#readyToShareBtn .ready-light.is-lit').length, dots: document.querySelectorAll('#readyToShareBtn .ready-light').length, words: document.getElementById('readyLightsText').textContent, described: document.getElementById('readyToShareBtn').getAttribute('aria-describedby'), label: document.getElementById('readyToShareBtn').textContent.trim(), hint: document.getElementById('qrHint').classList.contains('hidden') }));
    ok('Airlock E3: an empty card has three unlit runway lights, said in words too; the button still reads "Ready to share"; no QR hint', lightsOff.dots === 3 && lightsOff.lit === 0 && lightsOff.words === 'Lit: none yet.' && lightsOff.described === 'readyLightsText' && lightsOff.label === 'Ready to share' && lightsOff.hint, JSON.stringify(lightsOff));

    // Ready to share on the 3D Card moves the deck to the Share card
    await pA.click('#navFields'); await pA.waitForTimeout(400);
    await pA.fill('#firstName', 'Jane'); await pA.fill('#lastName', 'Doe'); await pA.fill('#organization', 'Smith, Jones'); await pA.fill('#emailValue0', 'jane@example.com');
    await pA.waitForTimeout(400);
    await pA.click('#navCard'); await pA.waitForTimeout(500);
    const lightsOn = await pA.evaluate(() => {
      const dots = [...document.querySelectorAll('#readyToShareBtn .ready-light')].map(d => getComputedStyle(d));
      return { popped: document.querySelectorAll('#readyToShareBtn .ready-light.is-popping').length, lit: document.querySelectorAll('#readyToShareBtn .ready-light.is-lit').length, words: document.getElementById('readyLightsText').textContent, fills: dots.map(d => d.backgroundColor), borders: dots.map(d => d.borderTopWidth) };
    });
    ok(SHELVED ? 'Airlock E3: a name, an email and a scannable code light all three, each filled (not just a colour change); 0.8 shelf: none grows' : 'Airlock E3: a name, an email and a scannable code light all three, each filled (not just a colour change) and each grew once as it came on', lightsOn.lit === 3 && lightsOn.popped === (SHELVED ? 0 : 3) && lightsOn.words === 'Lit: a name, a way to reach them, a scannable QR code.' && lightsOn.fills.every(f => f !== 'rgba(0, 0, 0, 0)') && lightsOn.borders.every(b => b === '2px'), JSON.stringify(lightsOn));
    const unlitFill = await pA.evaluate(() => { const d = document.createElement('span'); d.className = 'ready-light'; document.getElementById('readyToShareBtn').append(d); const f = getComputedStyle(d).backgroundColor; d.remove(); return f; });
    ok('Airlock E3: an unlit light is only an outline (no fill)', unlitFill === 'rgba(0, 0, 0, 0)', unlitFill);
    const qrBack = await pA.evaluate(() => { const c = document.getElementById('qrCanvas'), h = document.getElementById('qrHint'), tail = h.querySelector('.qr-tail'); return { reveal: c.classList.contains('qr-reveal'), anim: getComputedStyle(c).animationName, hint: !h.classList.contains('hidden') && h.textContent.trim(), tail: getComputedStyle(tail).display }; });
    ok(SHELVED ? '0.8 shelf: the first real code shows at once, no stripe reveal' : 'Checkers Q1: the first real code fills in with the stripe reveal', SHELVED ? !qrBack.reveal && qrBack.anim === 'none' : qrBack.reveal && qrBack.anim === 'qr-stripes', JSON.stringify(qrBack));
    ok(`Checkers Q3: "Point a phone camera here" under the code, ${EDITION_PLAIN ? 'without the tail (plain edition)' : 'with the zebra\'s tail'}`, qrBack.hint === 'Point a phone camera here' && (EDITION_PLAIN ? qrBack.tail === 'none' : qrBack.tail !== 'none'), JSON.stringify(qrBack));
    await pA.evaluate(() => { const e = document.getElementById('jobTitle'); e.value = 'Editor'; e.dispatchEvent(new Event('input', { bubbles: true })); }); await pA.waitForTimeout(50);
    ok('Checkers Q1: the reveal plays once, not again on the next keystroke', (await pA.evaluate(() => document.getElementById('qrCanvas').getAnimations().length)) === 0);
    await pA.emulateMedia({ reducedMotion: 'reduce' });
    ok('Checkers Q1: under reduce motion the code shows at once', (await pA.$eval('#qrCanvas', c => getComputedStyle(c).animationName)) === 'none');
    await pA.emulateMedia({ reducedMotion: 'no-preference' });
    // 0.8 (Creative's mock-up): the Card screen has no green button of its own; the dock's "Share" is the one way on
    const ready = await pA.evaluate(() => { const b = document.getElementById('dockNext'), r = b.getBoundingClientRect(), c = document.getElementById('cardCard').getBoundingClientRect(); return { below: r.top >= c.bottom - 1, h: Math.round(r.height), label: b.textContent.trim(), ready: !b.disabled, green: !!document.getElementById('readyToShareBtn').offsetParent }; });
    await pA.click('#dockNext'); await pA.waitForTimeout(700);
    ok('0.8 Card: no green "Ready to share" on the screen; the dock\'s "Share" (under the screen, 44 px) takes the person to the Share card', !ready.green && ready.below && ready.h >= 44 && ready.label === 'Share' && ready.ready && (await pA.evaluate(() => document.querySelector('.deck-card.is-current').id)) === 'cardShare', JSON.stringify(ready));
    ok('the file names in the Save rows follow the contact', (await tA('shareVcfName')) === 'Jane Doe.vcf' && (await tA('shareQrName')) === 'Jane Doe QR.png', `${await tA('shareVcfName')}, ${await tA('shareQrName')}`);

    // Export QR pop-up: a live preview from the same code as the card back, Themed by default
    await pA.click('#exportQrBtn');
    const hatch = await pA.evaluate(() => { const h = document.querySelector('#exportQrBtn .hatch'); return { open: h.classList.contains('is-open'), ring: document.getElementById('exportQrBtn').classList.contains('is-launching'), whoosh: getComputedStyle(h, '::after').animationName, shown: getComputedStyle(h).display, all: document.querySelectorAll('#cardShare button.share-btn .hatch').length }; });
    ok(`Airlock E1: ${EDITION_PLAIN ? 'the plain edition has no hatch doors' : SHELVED ? 'every Share button has a hatch door; 0.8 shelf: a press does not swing it open' : 'every Share button has a hatch door; a press swings it open with air lines and a green ring'}`, hatch.all === 7 && (EDITION_PLAIN ? hatch.shown === 'none' : SHELVED ? hatch.shown !== 'none' && !hatch.open && !hatch.ring : hatch.shown !== 'none' && hatch.open && hatch.ring && hatch.whoosh === 'hatch-whoosh'), JSON.stringify(hatch));
    await pA.waitForSelector('#exportQrSheet', { state: 'visible' });
    await pA.waitForFunction(() => document.getElementById('exportQrPreview').width > 0);
    const expected = await decodeQr(pA);
    const previewed = await decodeCanvas('exportQrPreview');
    ok('Export QR: the preview decodes to the same vCard as the card back', previewed && previewed === expected && previewed.includes('FN:Jane Doe'), previewed && previewed.slice(0, 60));
    const themedColours = await coloursOf('exportQrPreview');
    ok('Export QR: Themed by default (tinted, not pure black on white), Save PNG enabled, file name shown', themedColours.length === 2 && !themedColours.includes('0,0,0') && !(await pA.isDisabled('#exportQrSaveBtn')) && (await tA('exportQrFileName')) === 'Jane Doe QR.png', JSON.stringify(themedColours));
    const logoState = await pA.evaluate(() => ({ scanned: document.querySelector('input[name="qrLogo"][value="scanned"]').disabled, upload: document.querySelector('input[name="qrLogo"][value="upload"]').disabled, reason: document.getElementById('exportQrLogoReason').textContent }));
    ok('no logo on the card yet: "Scanned logo" is greyed out with a reason, Upload stays open', logoState.scanned && !logoState.upload && /No logo on the card yet/.test(logoState.reason), JSON.stringify(logoState));
    const bwPicked = await tapChoice('qrColour', 'bw'); await pA.waitForTimeout(150);
    const bwColours = await coloursOf('exportQrPreview');
    ok('Black & White: pure black on pure white, still the same code', bwPicked && bwColours.length === 2 && bwColours.includes('0,0,0') && bwColours.includes('255,255,255') && (await decodeCanvas('exportQrPreview')) === expected, JSON.stringify(bwColours));
    const squareW = await pA.$eval('#exportQrPreview', c => c.width);
    const roundPicked = await tapChoice('qrDots', 'round') && await pickFrame('circle'); await pA.waitForTimeout(200);
    const circleW = await pA.$eval('#exportQrPreview', c => c.width);
    ok('round dots in a circle frame still decode, on a larger canvas that clears the corners', roundPicked && (await decodeCanvas('exportQrPreview')) === expected && circleW > squareW, `${squareW} -> ${circleW}`);
    const patterns = [];
    for (const frame of ['stripes', 'checkers', 'polka']) { const picked = await pickFrame(frame); await pA.waitForTimeout(200); patterns.push(picked && (await decodeCanvas('exportQrPreview')) === expected ? 'ok' : frame); }
    ok('Checkers Q2 + more patterns: the Stripes, Checkers and Polka dots frames (a dropdown) all still decode to the same vCard', patterns.every(p => p === 'ok'), patterns.join());
    const inks = [];
    for (const colour of ['navy', 'forest', 'plum', 'cocoa']) { const picked = await tapChoice('qrColour', colour); await pA.waitForTimeout(150); const cs = await coloursOf('exportQrPreview'); inks.push(picked && (await decodeCanvas('exportQrPreview')) === expected && !cs.includes('0,0,0') && (await tA('exportQrNote')) === '' ? 'ok' : colour); }
    const diamondPicked = await tapChoice('qrDots', 'diamond'); await pA.waitForTimeout(150);
    ok('more colours (Navy, Forest, Plum, Cocoa, tinted and contrast-checked) and Diamond dots still decode', inks.every(c => c === 'ok') && diamondPicked && (await decodeCanvas('exportQrPreview')) === expected, inks.join());
    const bigger = await pA.evaluate(() => ({ preview: document.getElementById('exportQrPreview').getBoundingClientRect().width, label: document.querySelector('label:has(> input[name="qrLogo"])').getBoundingClientRect().height, select: document.querySelector('#qrFrameSelect + .vcge-pick .vcge-pick-btn').getBoundingClientRect().height }));
    ok('the style options are larger: a bigger preview, 48 px buttons and drop-downs', bigger.label >= 48 && bigger.select >= 48 && bigger.preview > 200, JSON.stringify(bigger));
    // raven575 2026-11-10: many more high-contrast colours, shapes and sizes, in picture drop-downs big enough for fingers
    await pickFrame('none'); await pick('qrDotsSelect', 'square');   // square dots: exactly the pair's two colours, no smoothed edges
    const pairs = [];
    for (const colour of ['cream-navy', 'mint-plum', 'peach-teal', 'sky-maroon', 'lavender-forest', 'lemon-indigo', 'blush-pine', 'ice-burgundy', 'sand-cobalt', 'lilac-olive']) {
      const picked = await pick('qrColourSelect', colour); await pA.waitForTimeout(120); const cs = await coloursOf('exportQrPreview');
      pairs.push(picked && cs.length === 2 && !cs.includes('0,0,0') && (await decodeCanvas('exportQrPreview')) === expected && (await tA('exportQrNote')) === '' ? 'ok' : colour);
    }
    ok('Checkers: all ten high-contrast colour pairs draw in their own two colours and decode in the browser', pairs.every(c => c === 'ok'), pairs.join());
    const looks = [];
    for (const dots of ['square', 'rounded', 'round', 'diamond', 'bars']) for (const eyes of ['square', 'rounded', 'circle']) for (const size of ['1', '0.8']) {
      const picked = await pick('qrDotsSelect', dots) && await pick('qrEyesSelect', eyes) && await pick('qrDotSizeSelect', size); await pA.waitForTimeout(80);
      looks.push(picked && (await decodeCanvas('exportQrPreview')) === expected ? 'ok' : `${dots}/${eyes}/${size}`);
    }
    ok('Checkers: every dot shape with every corner style, at full and 80 percent dot size, decodes in the browser', looks.every(c => c === 'ok'), looks.filter(c => c !== 'ok').join());
    await pA.click('#qrColourSelect + .vcge-pick .vcge-pick-btn');
    const rows = await pA.evaluate(() => [...document.querySelectorAll('#qrColourSelect + .vcge-pick [role="option"]')].map(li => ({ h: li.getBoundingClientRect().height, pic: !!li.querySelector('.vcge-pick-prev canvas'), hint: (li.querySelector('small') || {}).textContent || '' })));
    ok('Checkers: the colour drop-down shows a QR picture and the contrast on every row, each row at least 48 px tall', rows.length === 16 && rows.every(r => r.h >= 48 && r.pic) && rows.filter(r => /^Contrast \d+ to 1$/.test(r.hint)).length === 11, JSON.stringify(rows.slice(0, 3)));
    await pA.click('#qrColourSelect + .vcge-pick .vcge-pick-btn');   // a second tap closes the list
    await pick('qrDotsSelect', 'diamond'); await pick('qrEyesSelect', 'square'); await pick('qrDotSizeSelect', '1'); await pick('qrColourSelect', 'cocoa');
    ok('the note is empty when there is nothing to say', (await tA('exportQrNote')) === '');
    // Esc (a Shell sheet: a sideways swipe or the X do the same) cancels; the next opening starts fresh
    await pA.keyboard.press('Escape');
    ok('Esc cancels the pop-up', !(await pA.isVisible('#exportQrSheet')));
    await pA.click('#exportQrBtn'); await pA.waitForSelector('#exportQrSheet', { state: 'visible' }); await pA.waitForTimeout(200);
    ok('the pop-up keeps the chosen look (Cocoa, diamond dots) for the next export and for Print / PDF, but the logo starts at Nothing', (await pA.inputValue('#qrColourSelect')) === 'cocoa' && (await pA.inputValue('#qrDotsSelect')) === 'diamond' && (await pA.inputValue('#qrFrameSelect')) === 'none' && await pA.isChecked('input[name="qrLogo"][value="none"]')
      && (await pA.textContent('#qrColourSelect + .vcge-pick .vcge-pick-btn b')) === 'Cocoa');

    // Upload a logo for the centre: made ready on the device (traced into a drawing), drawn as an image; the code still decodes around it
    const logoPng = await pA.evaluate(() => { const c = document.createElement('canvas'); c.width = 320; c.height = 80; const x = c.getContext('2d'); x.fillStyle = '#1d4ed8'; x.font = 'bold 56px Arial'; x.fillText('ACME', 20, 62); return c.toDataURL('image/png'); });
    const roundedPicked = await pickFrame('rounded');
    await pA.setInputFiles('#exportQrLogoFile', { name: 'acme.png', mimeType: 'image/png', buffer: Buffer.from(logoPng.split(',')[1], 'base64') });
    await pA.waitForFunction(() => document.querySelector('input[name="qrLogo"][value="upload"]').checked && !document.getElementById('exportQrUseOnCardRow').classList.contains('hidden'), null, { timeout: 5000 });
    await pA.waitForTimeout(300);
    const withLogo = await pA.evaluate(() => { const c = document.getElementById('exportQrPreview'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; const seen = new Set(); for (let i = 0; i < d.length; i += 4) seen.add(`${d[i]},${d[i + 1]},${d[i + 2]}`); return { colours: seen.size, w: c.width, hasPhoto: !!document.querySelector('#previewAvatar img, #previewAvatar svg') }; });
    ok('uploaded logo: drawn in the centre (more than the two code colours), the code still decodes; the card is untouched until asked', roundedPicked && withLogo.colours > 2 && (await decodeCanvas('exportQrPreview')) === expected && !withLogo.hasPhoto, JSON.stringify(withLogo));
    ok('"Also use this logo on my card" is offered, unticked', await pA.isVisible('#exportQrUseOnCardRow') && !(await pA.isChecked('#exportQrUseOnCard')));
    // Save PNG: the file is the preview, named after the contact; with the box ticked the logo reaches the card through the Vault
    await pA.check('#exportQrUseOnCard');
    const [dlQr] = await Promise.all([pA.waitForEvent('download'), pA.click('#exportQrSaveBtn')]);
    ok('Save PNG downloads "Jane Doe QR.png" and closes the pop-up', dlQr.suggestedFilename() === 'Jane Doe QR.png' && !(await pA.isVisible('#exportQrSheet')), dlQr.suggestedFilename());
    const falconOf = () => pA.evaluate(() => { const f = document.getElementById('toastFalcon'); if (!f) return { hidden: true, gone: true }; const cs = getComputedStyle(f); return { hidden: f.classList.contains('hidden'), shown: cs.display, anim: cs.animationName, flap: getComputedStyle(f.querySelector('.falcon-body')).animationName, wide: f.getBoundingClientRect().width, parcel: f.classList.contains('with-parcel') && getComputedStyle(f.querySelector('.falcon-parcel')).display !== 'none' }; });
    const pngFalcon = await falconOf();
    if (SHELVED) ok('0.8 shelf: after Save PNG no falcon flies', pngFalcon.hidden, JSON.stringify(pngFalcon));
    else ok(`Airlock E2 + Checkers Q8: ${EDITION_PLAIN ? 'the plain edition shows no falcon' : 'after Save PNG a big falcon swoops over the toast, beating its wings, carrying the striped parcel'}`, !pngFalcon.hidden && (EDITION_PLAIN ? pngFalcon.shown === 'none' : pngFalcon.shown !== 'none' && pngFalcon.anim === 'falcon-glide' && pngFalcon.flap === 'falcon-flap' && pngFalcon.wide >= 50 && pngFalcon.parcel), JSON.stringify(pngFalcon));
    const pngBytes = fs.readFileSync(await dlQr.path());
    ok('the saved file is a PNG', pngBytes.slice(1, 4).toString() === 'PNG');
    await pA.waitForFunction(() => !!document.querySelector('#previewAvatar img, #previewAvatar svg, #previewLogoStrip img, #previewLogoStrip svg'), null, { timeout: 5000 });
    ok('the logo is on the card too, and the toast says both', !!(await pA.$('#previewAvatar img, #previewAvatar svg, #previewLogoStrip img, #previewLogoStrip svg')) && /Saved Jane Doe QR\.png\. The logo is on your card too\./.test(await tA('toastMessage')), await tA('toastMessage'));
    ok('audit log records the PNG export by name of the action only', (await tA('auditLog')).includes('MOD08 egress: export_png') && !(await tA('auditLog')).includes('Jane Doe'));
    const [dlV] = await Promise.all([pA.waitForEvent('download'), pA.click('#downloadVcfBtn')]);
    const vcfA = fs.readFileSync(await dlV.path(), 'utf8');
    ok('the .vcf now carries that logo as its photo', /\r\nPHOTO;TYPE=JPEG;ENCODING=b:/.test(vcfA), vcfA.slice(0, 80));
    const vcfFalcon = await falconOf();
    ok(SHELVED ? 'Airlock E2: Save .vcf says "Saved Jane Doe.vcf." (0.8 shelf: no falcon)' : 'Airlock E2: Save .vcf says "Saved Jane Doe.vcf." and the falcon flies again, this time without the parcel', (await tA('toastMessage')) === 'Saved Jane Doe.vcf.' && (SHELVED ? vcfFalcon.hidden : !vcfFalcon.hidden && !vcfFalcon.parcel), JSON.stringify(vcfFalcon));
    await pA.emulateMedia({ reducedMotion: 'reduce' });
    const calmFalcon = await falconOf();   // the old toast falcon is gone (raven575 2026-11-11, SWAP) until Creative draws a new one
    ok('Airlock E2: under reduce motion no falcon glides', calmFalcon.gone || calmFalcon.anim === 'none', JSON.stringify(calmFalcon));
    await pA.emulateMedia({ reducedMotion: 'no-preference' });
    // Now the card has a logo: "Scanned logo" is offered and draws the card's own logo in the centre
    await pA.click('#exportQrBtn'); await pA.waitForSelector('#exportQrSheet', { state: 'visible' });
    await pA.waitForFunction(() => document.getElementById('exportQrPreview').width > 0);
    ok('with a logo on the card, "Scanned logo" is offered', !(await pA.isDisabled('input[name="qrLogo"][value="scanned"]')) && (await tA('exportQrLogoReason')) === '');
    const scannedPicked = await tapChoice('qrLogo', 'scanned'); await pA.waitForTimeout(400);
    const scannedColours = await coloursOf('exportQrPreview');
    ok('scanned logo in the centre, the code still decodes (level H)', scannedPicked && scannedColours.length > 2 && (await decodeCanvas('exportQrPreview')) === expected, JSON.stringify(scannedColours.length));
    await pA.click('#exportQrCancelBtn');
    ok('Cancel closes the pop-up', !(await pA.isVisible('#exportQrSheet')));
    // The toast's next message (written the way showToast writes it) sends the falcon away
    await pA.evaluate(() => { document.getElementById('toastMessage').textContent = 'Something else.'; }); await pA.waitForTimeout(50);
    ok('Airlock E2: the falcon leaves with the toast\'s next message', (await falconOf()).hidden);

    // A contact too big for level H: the logo options are greyed out with MOD07's reason; the code itself still fits
    await pA.click('#navFields'); await pA.waitForTimeout(400);
    await pA.fill('#notes', 'x'.repeat(1500)); await pA.waitForTimeout(500);
    await pA.click('#navShare'); await pA.waitForTimeout(400);
    await pA.click('#exportQrBtn'); await pA.waitForSelector('#exportQrSheet', { state: 'visible' }); await pA.waitForTimeout(300);
    const big = await pA.evaluate(() => ({ scanned: document.querySelector('input[name="qrLogo"][value="scanned"]').disabled, upload: document.querySelector('input[name="qrLogo"][value="upload"]').disabled, reason: document.getElementById('exportQrLogoReason').textContent, none: document.querySelector('input[name="qrLogo"][value="none"]').checked, w: document.getElementById('exportQrPreview').width, save: document.getElementById('exportQrSaveBtn').disabled }));
    ok('too much data for a logo: both logo options greyed out with the reason, Nothing chosen, the plain code still previews', big.scanned && big.upload && /Too much contact data for a QR code with a logo/.test(big.reason) && big.none && big.w > 0 && !big.save, JSON.stringify(big));
    await pA.keyboard.press('Escape');
    // Wipe: the uploaded logo, the preview and the print sheet are gone (the page reloads too)
    await pA.click('#navCard'); await pA.waitForTimeout(400);
    ok('Export: no page errors, nothing fetched from outside', errorsA.length === 0 && externalA.length === 0, errorsA.concat(externalA).join(' | '));
    await ctxA.close();
  }

  console.log(`\n${RUN}: ${pass} passed, ${fail} failed` + (notRun ? `, ${notRun} not run in this engine` : '')
    + (crashReruns ? `, ${crashReruns} block${crashReruns > 1 ? 's' : ''} run again after a WebKit page crash` : ''));
  await browser.close(); server.kill();
  process.exitCode = fail ? 1 : 0;
})().catch(e => { console.error(e); process.exit(1); });
