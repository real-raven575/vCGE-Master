/**
 * vCard Generator Engine (vCGE)
 * Copyright (c) 2026 raven575, Herd of Helpers (claude) & gemini
 *
 * Repository: https://github.com/real-raven575/vCGE-Master
 * This source code is licensed under the MIT License found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * vCGE-MOD03: the live guides drawn from Creative's camera drafts (HQ-0481, 🐼 Team vCGE: Creative, 2026-12-10; built on
 * raven575's "Yes, build all 8", 19:10 UTC 2026-12-28). Pure functions, no DOM; camera.js shows what they say.
 *  - g4 one-word hint chips (Closer, Flat, Hold, Less shine), each with its own picture, and edge arrows: a gold disc with
 *    a dark chevron on each side of the picture the card runs off, pointing the way to move it back in.
 *  - g5 the sharpness ring round the shutter (Blurry, Almost, Sharp: orange, gold, teal, and a wave or a check so it is
 *    not colour alone), the burst's hold ring, and the 3-dot count-in before Quick Scan's shot takes itself.
 * Calm and steady: no blinking or flashing; every state changes shape as well as colour.
 */

export const CHIPS = {
    closer: 'Closer',
    flat: 'Flat',
    hold: 'Hold',
    shine: 'Less shine',
};
export const SHINE_CHIP = 0.02;        // a share of blown-out card this big asks for less shine (smartBurst GLARE_TILT)
export const FLAT_SIDES = 0.78;        // opposite sides this unequal: the card is tilted well off flat
export const EDGE_NEAR = 0.02;         // a corner this close to a side of the picture (share of that side) runs off it
export const SHARP_LOOKS = 8;          // the sharpness ring compares each look with the best of the last few
export const SHARP_OK = 0.85, SHARP_ALMOST = 0.6;

/** How unequal a quad's opposite sides are: the smaller pair's ratio, 1 for a card seen flat on. */
export function sideBalance(quad) {
    const d = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
    const r = (a, b) => (Math.max(a, b) > 0 ? Math.min(a, b) / Math.max(a, b) : 1);
    return Math.min(r(d(quad[0], quad[1]), d(quad[3], quad[2])), r(d(quad[0], quad[3]), d(quad[1], quad[2])));
}

/**
 * The one chip to show, or null: `look` is { found, close, shape, quad, glare, steady } from the live watch. Shine first
 * (it spoils a read most), then a tilted card (Flat), then a card too far (Closer), then a card that is moving (Hold).
 */
export function hintChip(look) {
    if (!look || !look.found) return null;
    if (look.glare >= SHINE_CHIP) return 'shine';
    if (look.shape === 'other' || (look.quad && sideBalance(look.quad) < FLAT_SIDES)) return 'flat';
    if (!look.close) return 'closer';
    if (!(look.steady > 0)) return 'hold';
    return null;
}

/**
 * The sides of the picture (`w` x `h`) a card runs off: any corner within EDGE_NEAR of a side. Each arrow points back
 * into the picture: 'left' means the card is cut at the left, so move it right (or the phone left).
 */
export function edgeArrows(quad, w, h) {
    if (!quad || quad.length !== 4 || !(w > 0) || !(h > 0)) return [];
    const out = [];
    if (quad.some(p => p.x <= w * EDGE_NEAR)) out.push('left');
    if (quad.some(p => p.x >= w * (1 - EDGE_NEAR))) out.push('right');
    if (quad.some(p => p.y <= h * EDGE_NEAR)) out.push('top');
    if (quad.some(p => p.y >= h * (1 - EDGE_NEAR))) out.push('bottom');
    return out;
}

/**
 * The sharpness ring's state after a look: `state` is { recent: [...] }, `value` the look's sharpness (smartBurst's
 * sharpness on the card's box) or null for no card. Each look is judged against the best of the last SHARP_LOOKS, so the
 * ring needs no tuning per phone: 'sharp', 'almost' or 'blurry', or null with no card.
 */
export function sharpRing(state, value) {
    if (!(value > 0)) return { recent: [], level: null };
    const recent = [...((state && state.recent) || []).slice(-(SHARP_LOOKS - 1)), value];
    const best = Math.max(...recent);
    const share = value / best;
    return { recent, level: recent.length < 2 ? 'almost' : share >= SHARP_OK ? 'sharp' : share >= SHARP_ALMOST ? 'almost' : 'blurry' };
}

/** How many of the three count-in dots are filled: the looks the card has held still, out of the STEADY_LOOKS it needs. */
export function countInDots(steadyRun, steadyLooks) {
    if (!(steadyRun > 0) || !(steadyLooks > 1)) return 0;
    return Math.max(0, Math.min(3, Math.round(3 * steadyRun / (steadyLooks - 1))));
}
