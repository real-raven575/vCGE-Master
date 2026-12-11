/**
 * vCard Generator Engine (vCGE)
 * Copyright (c) 2026 raven575, Herd of Helpers (claude) & gemini
 *
 * Repository: https://github.com/real-raven575/vCGE-Master
 * This source code is licensed under the MIT License found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * vCGE-MOD03 Photo meter (HQ-0479 m1 dpi meter + m2 stage timer, raven575's pick 14:27 UTC 2026-12-10, 🐈 Iris with 🦉 Glyph).
 *
 * How sharp the card was for the reader, in numbers only, for the read report the person chooses to send: the card's
 * long side in pixels and the dots per inch that gives (a card is 3.5 in long; the reader is at ease from about 300),
 * how the photo was made (camera or upload, frames looked at and blended, how long the burst took) and how long the read
 * took. Vault's rules (HQ-0481): no picture, no camera name or device id, only how many lenses the phone offered; held in
 * memory only and sent only by the person's own Send read report.
 */

import { quadLongSide, CARD_INCHES, DPI_TARGET } from './viewfinder.js';

const int = (n) => (Number.isFinite(n) && n >= 0 ? Math.round(n) : null);

/**
 * The meter for one read: `shot` is the camera's note of how the photo was made (camera.js shot, or null), `corners`
 * and `touched` the crop editor's corners and whether they are on the card, `width`/`height` the photo's size.
 * Untouched corners mean the whole photo is read, so the photo's long side is taken as the card's.
 */
export function photoMeter({ shot = null, corners = null, touched = false, width = 0, height = 0 } = {}) {
    const cardPx = int(touched && corners ? quadLongSide(corners) : Math.max(width || 0, height || 0));
    const dpi = cardPx ? Math.round(cardPx / CARD_INCHES) : null;
    const s = shot || {};
    return cleanMeter({
        source: s.source, frames: s.frames, blended: s.blended, burstMs: s.burstMs, watchDpi: s.watchDpi, lenses: s.lenses,
        cardPx, dpi, under300: dpi != null ? dpi < DPI_TARGET : null, onCard: !!touched
    });
}

const SOURCES = ['camera', 'upload'];
const NUMBERS = ['frames', 'blended', 'burstMs', 'watchDpi', 'lenses', 'cardPx', 'dpi', 'readMs'];

/** Only the known keys, as whole numbers, true/false or one of the known words: nothing else can ride along. */
export function cleanMeter(m) {
    if (!m || typeof m !== 'object') return null;
    const out = {};
    if (SOURCES.includes(m.source)) out.source = m.source;
    for (const k of NUMBERS) { const v = int(m[k]); if (v != null) out[k] = v; }
    for (const k of ['under300', 'onCard']) if (typeof m[k] === 'boolean') out[k] = m[k];
    return out;
}
