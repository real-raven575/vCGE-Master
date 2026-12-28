/**
 * vCard Generator Engine (vCGE)
 * Copyright (c) 2026 raven575, Herd of Helpers (claude) & gemini
 *
 * Repository: https://github.com/real-raven575/vCGE-Master
 * This source code is licensed under the MIT License found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * The card-edge bench: `node scripts/card-bench.mjs [scenes]` scores the old finder (cardFinder.js's patch, raw corners,
 * output sized by its longest sides) against the new one (cardEdges.js findCard, steady corners, the card's true shape)
 * on made-up card photos (scripts/cardBenchScenes.mjs). Prints, per table and overall:
 *   found    - share of photos where a card was found
 *   good     - share where every corner is within 2% of the picture's diagonal (the edge bench's "good")
 *   wobble   - mean move of the outline from one look to the next, card held still (% of diagonal)
 *   stretch  - mean error of the straightened card's shape against the true 3.5 : 2 (%)
 *   auto     - share where the camera would take the shot by itself (old: any card found; new: sure and card-shaped)
 *   bad auto - share where it would take it by itself with a corner more than 2% off
 */

import { makeScene, renderScene, cornerError, BACKGROUNDS } from './cardBenchScenes.mjs';
import { findCardQuad } from '../src/modules/mod03-camera/cardFinder.js';
import { findCard, cardOutputSize } from '../src/modules/mod03-camera/cardEdges.js';
import { smoothQuad } from '../src/modules/mod03-camera/viewfinder.js';
import { quadOutputSize } from '../src/modules/mod03-camera/perspective.js';

const N = Number(process.argv[2]) || 120;
const LOOKS = 6;

const stat = () => ({ n: 0, found: 0, good: 0, auto: 0, badAuto: 0, wobble: 0, wobbleN: 0, stretch: 0, stretchN: 0 });
const rows = { old: {}, new: {} };
const add = (side, bg, key, v) => { for (const k of [bg, 'all']) { rows[side][k] = rows[side][k] || stat(); rows[side][k][key] += v; } };

const move = (a, b, diag) => a && b ? a.reduce((s, p, i) => s + Math.hypot(p.x - b[i].x, p.y - b[i].y), 0) / 4 / diag : null;

for (let s = 1; s <= N; s++) {
    const sc = makeScene(s);
    const diag = Math.hypot(sc.width, sc.height);
    let oldPrev = null, newState = null, newPrev = null, oldFirst = null, newFirst = null, newRes = null;
    for (let f = 0; f < LOOKS; f++) {
        const img = renderScene(sc, f);
        const o = findCardQuad(img);
        const res = findCard(img);
        const nq = res ? res.quad : null;
        newState = smoothQuad(newState, nq, sc.width, sc.height);
        if (f === 0) { oldFirst = o; newFirst = nq; newRes = res; }
        const mo = move(o, oldPrev, diag), mn = move(newState.shown, newPrev, diag);
        if (mo != null) { add('old', sc.background, 'wobble', mo); add('old', sc.background, 'wobbleN', 1); }
        if (mn != null) { add('new', sc.background, 'wobble', mn); add('new', sc.background, 'wobbleN', 1); }
        oldPrev = o; newPrev = newState.shown;
    }
    for (const [side, q, size] of [['old', oldFirst, (x) => quadOutputSize(x)], ['new', newFirst, (x) => cardOutputSize(x, sc.width, sc.height)]]) {
        add(side, sc.background, 'n', 1);
        if (!q) continue;
        add(side, sc.background, 'found', 1);
        const right = cornerError(q, sc) <= 0.02;
        if (right) add(side, sc.background, 'good', 1);
        const auto = side === 'old' ? true : newRes.sure && newRes.shape === 'card';
        if (auto) { add(side, sc.background, 'auto', 1); if (!right) add(side, sc.background, 'badAuto', 1); }
        const out = size(q);
        const want = sc.ratio;
        // ratio error against the truth, whichever way round the card sits on screen
        const got = out.width / out.height, err = Math.min(Math.abs(got / want - 1), Math.abs(got * want - 1));
        add(side, sc.background, 'stretch', err); add(side, sc.background, 'stretchN', 1);
    }
}

const pct = (a, b) => (b ? (100 * a / b).toFixed(0) + '%' : '-');
const fx = (a, b, d = 2) => (b ? (100 * a / b).toFixed(d) + '%' : '-');
console.log(`card-edge bench: ${N} made-up photos, ${LOOKS} looks each`);
console.log('table   | found old/new | good old/new | wobble old/new  | stretch old/new | auto old/new | bad auto old/new');
for (const bg of [...BACKGROUNDS, 'all']) {
    const a = rows.old[bg], b = rows.new[bg];
    if (!a) continue;
    console.log(`${bg.padEnd(7)} | ${pct(a.found, a.n).padStart(4)} / ${pct(b.found, b.n).padStart(4)} | ${pct(a.good, a.n).padStart(4)} / ${pct(b.good, b.n).padStart(4)}  | ${fx(a.wobble, a.wobbleN).padStart(6)} / ${fx(b.wobble, b.wobbleN).padStart(6)} | ${fx(a.stretch, a.stretchN, 1).padStart(6)} / ${fx(b.stretch, b.stretchN, 1).padStart(6)} | ${pct(a.auto, a.n).padStart(4)} / ${pct(b.auto, b.n).padStart(4)} | ${pct(a.badAuto, a.n).padStart(4)} / ${pct(b.badAuto, b.n).padStart(4)}`);
}
