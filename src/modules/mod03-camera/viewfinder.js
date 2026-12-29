/**
 * vCard Generator Engine (vCGE)
 * Copyright (c) 2026 raven575, Herd of Helpers (claude) & gemini
 *
 * Repository: https://github.com/real-raven575/vCGE-Master
 * This source code is licensed under the MIT License found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * vCGE-MOD03: viewfinder geometry and the small stepped tween (redesign step 5). Pure functions, no DOM.
 *
 * The live video covers the viewfinder (CSS object-fit: cover) and a CSS zoom scales it about its centre, so the part of
 * the sensor frame a person sees is a centred window of it. The shot is taken from exactly that window, never the
 * whole frame (the Android finding of 2026-10-16). The card frame is a business-card shaped guide (3.5 : 2) that fills
 * most of the viewfinder and turns with the phone: landscape in a wide viewfinder, upright in a tall one.
 */

export const CARD_ASPECT = 3.5 / 2;      // a business card, long side over short side
export const FRAME_FILL = 0.88;          // how much of the viewfinder the card frame spans along its tighter side
export const STEP_FPS = 26;              // motion is stepped at 24 to 30 fps so it is not too crisp (shared rule)
export const OVERSHOOT = 0.05;           // the small snap past the target before settling (4 to 6 percent)
export const FOUND_RUN = 2;              // looks in a row that must agree before the corners turn green, or back
export const CHIP_NEAR = 0.05;           // a zoom this close to a chip's counts as that chip's

/**
 * The window of the video that a `viewW` x `viewH` viewfinder shows with the video covering it, scaled by `zoom`
 * about its centre. In the video's own pixels, rounded to whole pixels and kept inside the frame.
 */
export function visibleSourceRect(viewW, viewH, videoW, videoH, zoom = 1) {
    if (!(viewW > 0) || !(viewH > 0) || !(videoW > 0) || !(videoH > 0)) return { x: 0, y: 0, width: videoW || 0, height: videoH || 0 };
    const z = Math.max(1, Number(zoom) || 1);
    const cover = Math.max(viewW / videoW, viewH / videoH);         // object-fit: cover
    const width = Math.min(videoW, Math.round(viewW / (cover * z)));
    const height = Math.min(videoH, Math.round(viewH / (cover * z)));
    const x = Math.max(0, Math.round((videoW - width) / 2));
    const y = Math.max(0, Math.round((videoH - height) / 2));
    return { x, y, width, height };
}

/**
 * Where the card frame sits in a `viewW` x `viewH` viewfinder: a 3.5 : 2 rectangle, landscape when the viewfinder is
 * wider than it is tall and upright otherwise, centred, spanning FRAME_FILL of the viewfinder along the side that
 * limits it. Returned in viewfinder pixels plus the orientation.
 */
export function cardFrameRect(viewW, viewH, turn = null) {
    if (!(viewW > 0) || !(viewH > 0)) return { x: 0, y: 0, width: 0, height: 0, orientation: 'landscape' };
    // `turn` ('landscape' or 'portrait') is the way a card the watch sees is held (Android run 11-16: the upright frame
    // told people to hold the card sideways); without one the frame follows the viewfinder's shape
    const orientation = turn === 'landscape' || turn === 'portrait' ? turn : (viewW >= viewH ? 'landscape' : 'portrait');
    const aspect = orientation === 'landscape' ? CARD_ASPECT : 1 / CARD_ASPECT;   // width over height
    let width = viewW * FRAME_FILL, height = width / aspect;
    if (height > viewH * FRAME_FILL) { height = viewH * FRAME_FILL; width = height * aspect; }
    return { x: (viewW - width) / 2, y: (viewH - height) / 2, width, height, orientation };
}

/**
 * The live card watch's memory: `state` is { found, run }. A look that agrees with `found` clears the run; FOUND_RUN looks
 * in a row that disagree flip it. So one odd frame never turns the corners green, or back (no flicker).
 */
export function nextSeen(state, hit) {
    const found = !!(state && state.found), seen = !!hit;
    if (seen === found) return { found, run: 0 };
    const run = ((state && state.run) || 0) + 1;
    return run >= FOUND_RUN ? { found: seen, run: 0 } : { found, run };
}

// Quick Scan (raven575, 17:38 UTC 11-24: one press, the camera takes the best shot itself). The shutter goes off once the
// card has sat still in view for STEADY_LOOKS looks in a row (about a second at WATCH_MS 250): no corner may move more
// than STEADY_MOVE of the picture's longer side from one look to the next.
export const STEADY_LOOKS = 4;
export const STEADY_MOVE = 0.04;

/** The next steadiness state after a look: `quad` is the card's corners ({x, y}, cardFinder.js) or null, `w` x `h` the picture. */
export function steadyRun(state, quad, w, h) {
    if (!quad || quad.length !== 4) return { quad: null, run: 0 };
    const prev = state && state.quad;
    const limit = STEADY_MOVE * Math.max(w, h);
    const still = !!prev && quad.every((p, i) => Math.hypot(p.x - prev[i].x, p.y - prev[i].y) <= limit);
    return { quad: quad.map(p => ({ x: p.x, y: p.y })), run: still ? state.run + 1 : 0 };
}

// Steady corners (raven575, 16:59 UTC 2026-12-28: "without jumping around"). Each look's corners wobble by a pixel or two
// (sensor noise, a hand's tremor), and redrawing the outline from every raw look made it hop. The outline now shows the
// per-corner median of the last SMOOTH_LOOKS looks (one odd look is outvoted), eased towards it, and a corner that would
// move less than HOLD_STILL of the picture's diagonal stays where it is. A real move (past JUMP) is followed at once.
export const SMOOTH_LOOKS = 3;
export const HOLD_STILL = 0.008;
export const EASE = 0.5;
export const JUMP = 0.08;

/** The next outline after a look: `state` is { recent, shown } (or null), `quad` the look's corners (or null: a miss keeps the outline). */
export function smoothQuad(state, quad, w, h) {
    const recent = (state && state.recent) || [], shown = (state && state.shown) || null;
    if (!quad || quad.length !== 4) return { recent, shown };
    const diag = Math.hypot(w, h);
    const far = shown && quad.some((p, i) => Math.hypot(p.x - shown[i].x, p.y - shown[i].y) > JUMP * diag);
    // A big jump starts afresh only once a second look agrees; a single wild look is ignored
    if (far) {
        const last = recent[recent.length - 1];
        const agrees = last && quad.every((p, i) => Math.hypot(p.x - last[i].x, p.y - last[i].y) <= JUMP * diag * 0.5);
        const copy = quad.map(p => ({ x: p.x, y: p.y }));
        return agrees ? { recent: [last, copy], shown: copy } : { recent: [...recent.slice(-(SMOOTH_LOOKS - 1)), copy], shown };
    }
    const next = [...recent.slice(-(SMOOTH_LOOKS - 1)), quad.map(p => ({ x: p.x, y: p.y }))];
    const median = (vals) => { const v = vals.slice().sort((a, b) => a - b); return v.length % 2 ? v[v.length >> 1] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2; };
    const target = [0, 1, 2, 3].map(i => ({ x: median(next.map(q => q[i].x)), y: median(next.map(q => q[i].y)) }));
    if (!shown) return { recent: next, shown: target };
    const still = HOLD_STILL * diag;
    const moved = shown.map((p, i) => {
        const dx = target[i].x - p.x, dy = target[i].y - p.y;
        return Math.hypot(dx, dy) < still ? p : { x: p.x + dx * EASE, y: p.y + dy * EASE };
    });
    return { recent: next, shown: moved };
}

/** The index of the zoom chip whose value is `zoom` (within CHIP_NEAR), or -1 for a zoom between them. */
export function chipFor(zoom, values) {
    const z = Number(zoom);
    if (!Number.isFinite(z)) return -1;
    return values.findIndex(v => Math.abs(v - z) < CHIP_NEAR);
}

// The "back" constant that makes the second half overshoot by exactly OVERSHOOT (its peak is 2c^3 / (27 (c + 1)^2)).
const BACK = (() => { let lo = 0, hi = 4; for (let i = 0; i < 40; i++) { const c = (lo + hi) / 2; if (2 * c * c * c / (27 * (c + 1) * (c + 1)) < OVERSHOOT) lo = c; else hi = c; } return (lo + hi) / 2; })();

/** Ease in, then out with a small snap past the target: 0 -> 1, peaking at 1 + OVERSHOOT about four fifths of the way, settling at 1. */
export function easeSnap(t) {
    const p = Math.max(0, Math.min(1, t));
    if (p < 0.5) return 2 * p * p;                                   // ease in
    const q = (p - 0.5) / 0.5 - 1;                                   // -1 -> 0 over the second half
    return 0.5 + 0.5 * (1 + (BACK + 1) * q * q * q + BACK * q * q);   // back-out: overshoots, then settles
}

/**
 * Moves a value from `from` to `to` over `ms`, calling `apply(value)` at STEP_FPS and `apply(to)` at the end.
 * Returns a cancel function. With `instant` (reduce motion) it applies the end value at once.
 */
export function tween(from, to, ms, apply, { instant = false, now = () => Date.now(), schedule = setTimeout, cancel = clearTimeout } = {}) {
    if (instant || !(ms > 0) || from === to) { apply(to); return () => {}; }
    const t0 = now();
    let timer = null;
    const step = () => {
        const p = (now() - t0) / ms;
        if (p >= 1) { apply(to); timer = null; return; }
        apply(from + (to - from) * easeSnap(p));
        timer = schedule(step, 1000 / STEP_FPS);
    };
    timer = schedule(step, 1000 / STEP_FPS);
    return () => { if (timer !== null) { cancel(timer); timer = null; } };
}

// ---- Scan mode (raven575, 23:50 UTC 11-16: a live outline of the card's edges, like a phone's own scanner) ----------

/** A card's corners found on a small copy of the visible window (srcW x srcH), in the viewfinder's own pixels. */
export function quadToView(quad, srcW, srcH, viewW, viewH) {
    if (!quad || !(srcW > 0) || !(srcH > 0)) return null;
    return quad.map(p => ({ x: (p.x * viewW) / srcW, y: (p.y * viewH) / srcH }));
}

/** 'landscape' when a card's corners run wider than tall (the mean of its top and bottom sides against its left and right). */
export function quadOrientation(quad) {
    const d = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
    const across = (d(quad[0], quad[1]) + d(quad[3], quad[2])) / 2, down = (d(quad[0], quad[3]) + d(quad[1], quad[2])) / 2;
    return across >= down ? 'landscape' : 'portrait';
}

/** An SVG polygon's points for the outline, to a tenth of a pixel. */
export function outlinePoints(quad) {
    return quad ? quad.map(p => `${Math.round(p.x * 10) / 10},${Math.round(p.y * 10) / 10}`).join(' ') : '';
}

// Close enough to read (HQ-0479 p2/p3, raven575's pick 14:27 UTC 2026-12-10): small print on a card is about 7 to 9
// points, and the reader is happiest at about 300 dots per inch across the card (Tesseract's guide: accuracy drops below
// 10 pt at 300 dpi). The card counts as close enough at DPI_TARGET, or once it fills CLOSE_FILL of the corners, so a
// phone whose camera can never reach 300 dpi is not told to come closer for ever. Leaving needs a 10% drop (no flicker).
export const DPI_TARGET = 300;
export const CLOSE_FILL = 0.8;
export const CARD_INCHES = 3.5;           // a business card's long side
const LEAVE = 0.9;

/** Length of a quad's longest side, in its own units. */
export function quadLongSide(quad) {
    if (!quad || quad.length !== 4) return 0;
    let best = 0;
    for (let i = 0; i < 4; i++) best = Math.max(best, Math.hypot(quad[(i + 1) % 4].x - quad[i].x, quad[(i + 1) % 4].y - quad[i].y));
    return best;
}

/**
 * How close the card is: `quad` is its corners on a `w`-wide look at a window `srcW` video pixels wide; `fill` is the
 * card's long side over the corners frame's long side (both on screen). Returns { dpi, fill, close }; `wasClose` is the
 * last answer, so leaving the close state needs a clear step back.
 */
export function cardReach(quad, w, srcW, fill, wasClose = false) {
    const long = quadLongSide(quad);
    if (!long || !(w > 0) || !(srcW > 0)) return { dpi: 0, fill: 0, close: false };
    const dpi = Math.round(long * (srcW / w) / CARD_INCHES);
    const k = wasClose ? LEAVE : 1;
    return { dpi, fill, close: dpi >= DPI_TARGET * k || fill >= CLOSE_FILL * k };
}
