/**
 * vCGE-MOD01: Welcome card, "Take a Tour" and the Thank You page
 * Created by raven575, Herd of Helpers (claude) & gemini
 *
 * The first card of the deck, every time vCGE opens (0.8 redo R2, Creative's CRTV-0020 mock-up; the markup is in
 * index.html): Shutout waving, "Scan a card. Keep the contact.", the privacy line, the tagline and "Made by". The primary
 * button, "Scan a card", is the dock's. Quiet buttons under the privacy line: Take a Tour, Set Up PIN/BIO Lock Now, Play
 * with sample fields and CANCEL. It greets every new session. On the very first start (raven575, 2026-11-11) the tour opens by
 * itself once the splash is gone, if the person is still on this card and has not moved on; finishing or skipping it saves tour=1 in vcge_settings,
 * so it never opens by itself again (Take a Tour still replays it). It touches no contact data and sends nothing on the bus. CANCEL wipes the session (through the
 * deck's cancel hook, which main.js points at the Vault's wipe) and shows the Thank You page.
 * The tour spotlights one card at a time and moves the deck as it goes; a sideways swipe anywhere goes to the next or the
 * previous step. It stays under the lock screen and every pop-up, and leaves their keys alone. No sound, no flashing;
 * the fade is off under reduced motion.
 */
import { isPlain } from './edition.js';
import { go, current, openSheet, closeSheet, sheetOpen, cardEl, requestCancel, requestStartOver, SWIPE_PX } from './deck.js';
import { tourSeen, rememberTourSeen, setEasyMode } from './settings.js';
import { tourArtEl } from './tourArt.js';
import { HAND_DRAWN } from './handDrawnArt.js';

// A step lights its card, or one part of it (spot) when that part is in view: on Capture, the viewfinder and the shutter row.
export const TOUR_STEPS = [
    { card: 'capture', spot: '#capCamera', pilot: 'iris', title: 'Scan a business card',
        body: 'Point the camera at a card and tap the shutter, or tap Photo to choose one. vCGE reads it right here on this device. The photo never leaves.' },
    { card: 'fields', pilot: 'pidge', title: 'Check the details',
        body: 'Check each line vCGE read and say what it is: name, phone, email. You can type or fix anything.' },
    { card: 'card', pilot: 'flipside', title: 'Your 3D card',
        body: 'Make it look nice: colours and a font. Flip it over for a QR code that any phone camera can scan.' },
    { card: 'share', pilot: 'airlock', title: 'Share when you choose',
        body: 'Save a .vcf file, show the QR, email, text or print. Nothing leaves vCGE until you press one of these.' },
    { sheet: 'vaultPage', pilot: 'ghost', title: 'Your card stays private',
        body: 'vCGE saves nothing. If you walk away, the card locks, then erases itself. A 4-digit PIN unlocks it. "Wipe and start over" erases it right now.' },
    { header: true, pilot: 'cornerstone', title: 'You’re ready',
        body: 'Tap a step at the bottom to jump there. The lock at the top shows how long until the card locks. The gear opens Settings.' }
];

// Easy mode's own tour (raven575, 2026-12-01): three steps, the ones an Easy start uses.
export const EASY_TOUR_STEPS = [
    { card: 'welcome', spot: '#welcomeGoBtn', pilot: 'shutout', title: 'Press GO',
        body: 'GO opens the camera. Hold a business card in view. The photo takes itself and vCGE reads the card right here on this device.' },
    { card: 'welcome', spot: '#easyPhotoBtn', pilot: 'iris', title: 'Or use a photo',
        body: 'Already have a photo or a screenshot of a card? Tap here and pick it.' },
    { header: true, pilot: 'pidge', title: 'Check it, then save',
        body: 'You see everything vCGE read on one page. Tap ✓ if a line is right, or ✗ to fix it. Then tap Save to my phone. vCGE keeps nothing.' }
];
/** The tour for the mode in use. */
export const tourStepsFor = (easy) => (easy ? EASY_TOUR_STEPS : TOUR_STEPS);

const GAP = 16;
const BESIDE_MIN_PX = 352;
let layer = null, stepIndex = -1, onViewportChange = null;
let steps = TOUR_STEPS, firstRun = false;   // the tour in use; firstRun: opened from the first-start page (no Skip)

function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    Object.entries(props).forEach(([k, v]) => (k === 'className' || k === 'id' || k === 'type' || k === 'textContent') ? (node[k] = v) : node.setAttribute(k, v));
    node.append(...children);
    return node;
}

// What a tour step points at: its part of the card when that is in view, else the card; the Vault page's panel; the header.
function targetOf(step) {
    if (step.header) return document.querySelector('header');
    if (step.sheet) return document.getElementById(step.sheet).querySelector('.vcge-sheet-panel');
    const part = step.spot ? document.querySelector(step.spot) : null;
    if (part && part.getClientRects().length) return part;
    return cardEl(step.card);
}

// ---- Welcome card ----------------------------------------------------------------------------------------------

// The opening splash (index.html, ui.css) fades out by CSS alone; the first tap, click or key ends it sooner.
export function endSplashOnInput(doc = document) {
    const splash = doc.getElementById('vcgeSplash');
    if (!splash) return;
    const end = () => { splash.classList.add('vcge-splash-off'); for (const t of ['pointerdown', 'keydown']) doc.removeEventListener(t, end, true); };
    for (const t of ['pointerdown', 'keydown']) doc.addEventListener(t, end, true);
}

/** raven575's hand-drawn Shutout, waving (CRTV-0150, 2027-01-01), in place of the vector one on the welcome card: the
 *  soft disc stays and the drawing goes inside the same inline SVG as a picture. Returns true once he is in. */
export function drawShutout(svg, doc = document) {
    if (!svg || svg.dataset.drawn === 'on') return false;
    const ns = 'http://www.w3.org/2000/svg';
    const disc = doc.createElementNS(ns, 'circle');
    for (const [k, v] of [['cx', '80'], ['cy', '82'], ['r', '72'], ['fill', 'var(--color-soft,#f3ece0)']]) disc.setAttribute(k, v);
    const img = doc.createElementNS(ns, 'image');
    img.setAttribute('href', HAND_DRAWN.shutout_wave);
    for (const [k, v] of [['x', '0'], ['y', '0'], ['width', '160'], ['height', '160']]) img.setAttribute(k, v);
    svg.replaceChildren(disc, img);
    svg.dataset.drawn = 'on';
    return true;
}

export function renderWelcomeCard() {
    endSplashOnInput();
    const host = document.getElementById('welcomeBody');
    if (!host) return;
    // Shutout's art and the tagline are the branded edition's (screens-r2.css also hides them in plain before this runs)
    if (isPlain()) ['welcomeArt', 'welcomeTagline'].forEach(id => { const n = document.getElementById(id); if (n) n.remove(); });
    else drawShutout(document.getElementById('welcomeArt'));
    const on = (id, fn) => { const b = document.getElementById(id); if (b) b.addEventListener('click', fn); };
    on('welcomePinBtn', () => openSheet('vaultPage'));
    on('welcomeTourBtn', () => startTour());
    on('welcomeCancelBtn', cancelSession);
    on('welcomeSampleBtn', () => go('fields'));
    host.dataset.wired = '1';    // the buttons answer from here on
    scheduleFirstRunTour();
    const thanks = document.getElementById('thankYouPage');
    if (thanks) {
        document.getElementById('thankYouStartOverBtn').addEventListener('click', () => requestStartOver());
        const closeBtn = document.getElementById('thankYouCloseBtn');
        closeBtn.textContent = isDesktopApp() ? 'EXIT PROGRAM' : 'CLOSE WINDOW';
        closeBtn.addEventListener('click', closeWindow);
    }
}

const isDesktopApp = () => !!(window.__TAURI__ && window.__TAURI__.core);

// CANCEL: the session is wiped (nothing is kept anyway) and the Thank You page takes the screen.
function cancelSession() {
    requestCancel();
    const page = document.getElementById('thankYouPage');
    if (!page) return;
    document.getElementById('thankYouNote').textContent = '';
    page.classList.remove('hidden');
    document.getElementById('thankYouStartOverBtn').focus();
}

// Browsers only let a page close a tab it opened itself; if the tab stays, say so. The desktop app really exits.
async function closeWindow() {
    const note = document.getElementById('thankYouNote');
    if (isDesktopApp()) {
        try {
            await window.__TAURI__.window.getCurrentWindow().close();
            return;
        } catch (e) {
            console.warn('[vCGE-MOD01] The window could not be closed:', e);
        }
    } else {
        window.close();
    }
    setTimeout(() => { if (!document.hidden) note.textContent = 'You can close this tab now.'; }, 300);
}

// ---- Tour ----------------------------------------------------------------------------------------------------------

export function tourOpen() { return !!layer; }

// The opening splash's length (ui.css: it fades from 1.8 s for 0.42 s; 0.7 s under reduced motion), so the first-run tour
// opens as it goes, never under it.
export const SPLASH_END_MS = 2250, SPLASH_END_REDUCED_MS = 750, NO_SPLASH_MS = 300;
export function firstRunDelay(splashOff, reducedMotion) {
    return splashOff ? NO_SPLASH_MS : reducedMotion ? SPLASH_END_REDUCED_MS : SPLASH_END_MS;
}
/** True when the opening splash no longer shows: switched off, ended by a tap, or its fade has finished. */
export function splashGone(splash) {
    if (splash.classList.contains('vcge-splash-off') || document.documentElement.dataset.splash === 'off') return true;
    const cs = getComputedStyle(splash);
    return cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0;
}
/** True when the first-start page should show: vCGE never set up on this device, and nothing open over the deck. */
export function shouldFirstRun({ seen, busy }) { return !seen && !busy && !!document.getElementById('firstRunPage'); }

// ---- First-start page (raven575, 2026-12-01) -------------------------------------------------------------------------
// Easy / Expert at the top, Easy picked first; "Show me how to use vCGE" runs the tour for that mode with no Skip, and
// "I've used vCGE before" goes straight in. Either saves the mode and tour=1, so the page never shows again.
let firstRunEasy = true;
export function showFirstRunPage() {
    const page = document.getElementById('firstRunPage');
    if (!page) return;
    const easyBtn = document.getElementById('firstRunEasy'), expertBtn = document.getElementById('firstRunExpert');
    const note = document.getElementById('firstRunModeNote');
    const pick = (easy) => {
        firstRunEasy = easy;
        easyBtn.setAttribute('aria-checked', String(easy));
        expertBtn.setAttribute('aria-checked', String(!easy));
        note.textContent = easy ? 'Easy: one button. Take a photo, check what was read, save it to your phone.'
            : 'Expert: every step and choice. Straighten the photo, pick what each line is, design a 3D card and QR code.';
    };
    if (!page.dataset.wired) {
        page.dataset.wired = '1';
        easyBtn.addEventListener('click', () => pick(true));
        expertBtn.addEventListener('click', () => pick(false));
        const done = (tour) => {
            setEasyMode(firstRunEasy);
            rememberTourSeen();
            page.classList.add('hidden');
            if (tour) startTour({ first: true }); else go('welcome');
        };
        document.getElementById('firstRunShowBtn').addEventListener('click', () => done(true));
        document.getElementById('firstRunUsedBtn').addEventListener('click', () => done(false));
    }
    pick(true);
    page.classList.remove('hidden');
    document.getElementById('firstRunShowBtn').focus();
}
export function firstRunOpen() {
    const page = document.getElementById('firstRunPage');
    return !!page && !page.classList.contains('hidden');
}

/** True when the tour should open by itself: never seen, still on the Welcome card, nothing else open over it. */
export function shouldAutoTour({ seen, card, busy }) { return !seen && card === 'welcome' && !busy; }

function scheduleFirstRunTour() {
    if (tourSeen()) return;
    const root = document.documentElement;
    const reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    // Someone who moves on before the splash is gone (Scan a card, a swipe) is not stopped: the tour waits for the next start
    let moved = false;
    const watch = new MutationObserver(() => { if (root.dataset.card && root.dataset.card !== 'welcome') moved = true; });
    watch.observe(root, { attributes: true, attributeFilter: ['data-card'] });
    const decide = () => {
        watch.disconnect();
        // The first-start page (raven575, 2026-12-01). Someone already scanning (moved on before the splash went, Quick
        // Scan's camera, a pop-up open) is not stopped: the page waits for the next start, as the tour did.
        const busy = moved || !!document.querySelector('.vcge-sheet:not(.hidden), .vcge-modal:not(.hidden), #thankYouPage:not(.hidden)') || !!layer || root.dataset.quick === 'on';
        if (shouldFirstRun({ seen: tourSeen(), busy })) showFirstRunPage();
        else if (!document.getElementById('firstRunPage') && shouldAutoTour({ seen: tourSeen(), card: current(), busy })) startTour();
    };
    setTimeout(() => {
        // A slow phone can start the splash's CSS fade later than this timer: then wait for the fade's own end (at most 1 s
        // more), so the tour never opens under a splash that is still showing
        const splash = document.getElementById('vcgeSplash');
        if (!splash || splashGone(splash)) { decide(); return; }
        let done = false;
        const once = () => { if (done) return; done = true; splash.removeEventListener('animationend', onEnd); decide(); };
        const onEnd = (e) => { if (e.target === splash) once(); };
        splash.addEventListener('animationend', onEnd);
        setTimeout(once, 1000);
    }, firstRunDelay(root.dataset.splash === 'off', reduced));
}

// Ends the tour (Esc, its close button, and Back in main.js) and goes to Capture.
export function closeTour() { close(); }

function close() {
    if (!layer) return;
    if (onViewportChange) {
        window.removeEventListener('resize', onViewportChange);
        window.removeEventListener('scroll', onViewportChange, true);
        document.removeEventListener('transitionend', onViewportChange, true);
        document.removeEventListener('animationend', onViewportChange, true);
        onViewportChange = null;
    }
    document.removeEventListener('keydown', onKey, true);
    layer.remove();
    layer = null;
    stepIndex = -1;
    if (!tourSeen()) rememberTourSeen();    // finished or skipped: it will not open by itself again
    if (sheetOpen('vaultPage')) closeSheet('vaultPage');
    firstRun = false;
    go(document.documentElement.dataset.easymode === 'on' ? 'welcome' : 'capture');   // Easy starts from GO
}

function onKey(e) {
    if (!layer) return;
    // Keys typed into something over the tour (the lock screen's PIN, a pop-up) are theirs, not the tour's.
    if (e.target && e.target !== document.body && !layer.contains(e.target)) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (stepIndex >= 0 && e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); goTo(stepIndex + 1); }
    else if (stepIndex > 0 && e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); goTo(stepIndex - 1); }
}

export function startTour({ first = false } = {}) {
    if (layer) return;
    steps = tourStepsFor(document.documentElement.dataset.easymode === 'on');
    firstRun = first;
    layer = el('div', { id: 'welcomeLayer', className: 'vcge-welcome' });
    document.body.append(layer);
    // A sideways swipe over the tour: right to left for the next step, left to right for the one before.
    let start = null;
    layer.addEventListener('pointerdown', (e) => { start = e.target.closest('button') ? null : { x: e.clientX, y: e.clientY }; });
    layer.addEventListener('pointerup', (e) => {
        if (!start || stepIndex < 0) return;
        const dx = e.clientX - start.x, dy = e.clientY - start.y;
        start = null;
        if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return;
        if (dx < 0) goTo(stepIndex + 1); else if (stepIndex > 0) goTo(stepIndex - 1);
    });
    document.addEventListener('keydown', onKey, true);
    goTo(0);
}

function goTo(i) {
    if (i >= steps.length) return close();
    stepIndex = i;
    const step = steps[i], last = i === steps.length - 1;
    const next = el('button', { type: 'button', id: 'tourNextBtn', className: 'vcge-tour-next' }, last ? 'START NOW' : 'Next');
    next.addEventListener('click', () => goTo(i + 1));
    const nav = el('div', { className: 'vcge-tour-nav' });
    if (!last && !firstRun) {
        const skip = el('button', { type: 'button', id: 'tourSkipBtn', className: 'vcge-tour-skip' }, 'Skip tour');
        skip.addEventListener('click', close);
        nav.append(skip);
    }
    // The first-start tour has no Skip (raven575, 2026-12-01): a small close X in the corner, so nobody is ever stuck
    const x = firstRun ? el('button', { type: 'button', id: 'tourCloseBtn', className: 'vcge-tour-close', 'aria-label': 'Close the tour' }, '×') : null;
    if (x) x.addEventListener('click', close);
    if (i > 0) {
        const back = el('button', { type: 'button', id: 'tourBackBtn', className: 'vcge-tour-back' }, 'Back');
        back.addEventListener('click', () => goTo(i - 1));
        nav.append(back);
    }
    nav.append(next);
    const dots = el('div', { className: 'vcge-tour-dots', 'aria-hidden': 'true' },
        ...steps.map((_, k) => el('i', { className: k === i ? 'on' : '' })));
    const tip = el('div', { id: 'tourTip', className: 'vcge-tour-tip', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'tourTitle', 'aria-describedby': 'tourBody' },
        ...[x, tourArtEl(step.pilot, document, isPlain())].filter(Boolean),
        dots,
        el('p', { id: 'tourStep', className: 'vcge-tour-step' }, `Step ${i + 1} of ${steps.length}`),
        el('h3', { id: 'tourTitle' }, step.title),
        el('p', { id: 'tourBody', className: 'vcge-tour-body' }, step.body),
        nav);
    const spot = el('div', { id: 'tourSpot', className: 'vcge-tour-spot' });
    const blocker = el('div', { className: 'vcge-tour-blocker' });
    layer.replaceChildren(blocker, spot, tip);

    // Bring the step's card into view (the Vault page opens for its step and closes after it).
    if (step.sheet) openSheet(step.sheet);
    else if (sheetOpen('vaultPage')) closeSheet('vaultPage');
    if (step.card) go(step.card, { silent: true });

    if (!onViewportChange) {
        let queued = false;
        onViewportChange = () => {
            if (queued) return;
            queued = true;
            requestAnimationFrame(() => { queued = false; placeStep(); });
        };
        window.addEventListener('resize', onViewportChange);
        window.addEventListener('scroll', onViewportChange, true);
        document.addEventListener('transitionend', onViewportChange, true);
        document.addEventListener('animationend', onViewportChange, true);    // a screen slides in, the Vault sheet slides up
    }
    placeStep();
    next.focus();
}

// Positions the spotlight on the step's area and the card beside it (wide screens) or above/below it (phones).
export function placeTip(r, tipW, tipH, vw, vh) {
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
    if (vw >= 900) {
        const top = clamp(r.top, GAP, vh - tipH - GAP);
        if (r.right + GAP + tipW <= vw - GAP) return { left: r.right + GAP, top, side: 'right' };
        if (r.left - GAP - tipW >= GAP) return { left: r.left - GAP - tipW, top, side: 'left' };
    }
    const left = clamp(r.left, GAP, Math.max(GAP, vw - tipW - GAP));
    if (r.bottom + GAP + tipH <= vh - GAP) return { left, top: r.bottom + GAP, side: 'below' };
    if (r.top - GAP - tipH >= GAP) return { left, top: r.top - GAP - tipH, side: 'above' };
    return { left, top: Math.max(GAP, vh - tipH - GAP), side: 'over' };
}

function placeStep() {
    if (!layer || stepIndex < 0) return;
    const r = targetOf(steps[stepIndex]).getBoundingClientRect();
    const vw = document.documentElement.clientWidth, vh = window.innerHeight;
    // The outline sits just outside the area, kept on screen when the area touches the edge (the header).
    const pad = 6;
    const left = Math.max(4, r.left - pad), top = Math.max(4, r.top - pad);
    const right = Math.min(vw - 4, r.right + pad), bottom = Math.min(vh - 4, r.bottom + pad);
    const spot = layer.querySelector('#tourSpot'), tip = layer.querySelector('#tourTip');
    Object.assign(spot.style, { left: `${left}px`, top: `${top}px`, width: `${Math.max(0, right - left)}px`, height: `${Math.max(0, bottom - top)}px` });
    // On a wide screen a small area (the Vault page) keeps the tour card beside it: the card narrows to the room
    // there, down to BESIDE_MIN_PX, rather than covering what it talks about.
    tip.style.width = '';
    const room = Math.max(left, vw - right) - 2 * GAP;
    if (vw >= 900 && room < tip.offsetWidth && room >= BESIDE_MIN_PX) tip.style.width = `${room}px`;
    const pos = placeTip({ left, top, right, bottom }, tip.offsetWidth, tip.offsetHeight, vw, vh);
    Object.assign(tip.style, { left: `${pos.left}px`, top: `${pos.top}px` });
    tip.dataset.side = pos.side;
}
