/**
 * vCard Generator Engine (vCGE)
 * Copyright (c) 2026 raven575, Herd of Helpers (claude) & gemini
 *
 * Repository: https://github.com/real-raven575/vCGE-Master
 * This source code is licensed under the MIT License found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * vCGE-MOD04: the handwriting reader's picture work, with no browser APIs (the page and the reader's worker both use it,
 * and the unit tests run it in Node). Handwritten mode (raven575 picked AccuScan, 2026-12-03 21:17 UTC, after the
 * bake-off: 54.9% of characters right on 2,381 real GNHK lines, against 36.6% for our trained Tesseract model and 28.2%
 * for the app's): the photo is cut into lines of writing here, each line is shaped the way the AccuScan model was
 * trained, and its answer is turned back into text.
 *
 * `gray` is one value 0-255 per pixel (dark ink on light paper, or the other way round), `w` x `h`.
 */

// The AccuScan model (MIT, src/vendor/accuscan) reads one line 64 px high and up to 1024 px wide, the width a multiple
// of 4. It answers one column of guesses for every 4 px: index 0 is "nothing here" (the CTC blank) and 1-95 are the
// printable ASCII characters from the space (32) to the tilde (126).
export const LINE_HEIGHT = 64;
export const LINE_MAX_WIDTH = 1024;
export const LINE_WIDTH_STEP = 4;
export const CTC_BLANK = 0;
export const FIRST_CHAR_CODE = 32;
// A photo with less than this between its paper and its ink has nothing to read (AccuScan's own cut-off).
export const MIN_INK_CONTRAST = 24;
// At most this many lines are read from one photo, the largest first, so a busy photo still ends in reasonable time.
export const MAX_LINES = 30;

/** Otsu's threshold for a 0-255 picture: the grey level that best splits it into two groups (paper and ink). */
export function otsuThreshold(gray) {
    const hist = new Float64Array(256);
    for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
    const total = gray.length;
    let sum = 0;
    for (let v = 0; v < 256; v++) sum += v * hist[v];
    let below = 0, belowSum = 0, best = 0, bestT = 127;
    for (let t = 0; t < 256; t++) {
        below += hist[t];
        if (!below) continue;
        const above = total - below;
        if (!above) break;
        belowSum += t * hist[t];
        const m0 = belowSum / below, m1 = (sum - belowSum) / above;
        const between = below * above * (m0 - m1) * (m0 - m1);
        if (between > best) { best = between; bestT = t; }
    }
    return bestT;
}

/** The ink of a picture as 1/0 per pixel: the darker group, or the lighter one when that is the smaller (light on dark). */
export function inkMask(gray) {
    const t = otsuThreshold(gray);
    let dark = 0;
    for (let i = 0; i < gray.length; i++) if (gray[i] <= t) dark++;
    const lightInk = dark > gray.length / 2;
    const ink = new Uint8Array(gray.length);
    for (let i = 0; i < gray.length; i++) ink[i] = lightInk ? (gray[i] > t ? 1 : 0) : (gray[i] <= t ? 1 : 0);
    return ink;
}

function median(values) {
    if (!values.length) return 0;
    const s = [...values].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
}

/** Runs of indexes where `on(i)` holds, as [start, end) pairs, joining runs split by gaps of at most `gap`. */
function runs(n, on, gap = 0) {
    const out = [];
    let start = -1, last = -1;
    for (let i = 0; i < n; i++) {
        if (!on(i)) continue;
        if (start < 0) start = i;
        else if (i - last - 1 > gap) { out.push([start, last + 1]); start = i; }
        last = i;
    }
    if (start >= 0) out.push([start, last + 1]);
    return out;
}

/**
 * The lines of writing in a picture, as boxes { x0, y0, x1, y1 } (x1/y1 not included) in reading order, top to bottom
 * and left to right. Rows with ink make bands; a band that is only a dot or a stroke (an i's dot, a low tail) joins the
 * nearest band; a band is split where a gap wider than 1.5 line heights runs down it (two columns, or a gap between a
 * name and a phone number), and pieces with almost no ink (specks, a card's edge) are dropped. Empty when nothing is written.
 */
export function findHandwritingLines(gray, w, h) {
    if (!gray || w < 8 || h < 8) return [];
    const ink = inkMask(gray);
    const rowInk = new Uint32Array(h);
    for (let y = 0; y < h; y++) { let n = 0; for (let x = 0, i = y * w; x < w; x++, i++) n += ink[i]; rowInk[y] = n; }
    const minRow = Math.max(2, Math.round(w * 0.003));
    let bands = runs(h, y => rowInk[y] >= minRow, 1).filter(([a, b]) => b - a >= 3);
    if (!bands.length) return [];
    // Small bands (dots, tails, a crossbar) join the nearest band when they sit close to it; far from any, they go.
    const usual = median(bands.map(([a, b]) => b - a));
    const small = (band) => band[1] - band[0] < 0.45 * usual;
    for (let changed = true; changed && bands.length > 1;) {
        changed = false;
        for (let i = 0; i < bands.length; i++) {
            if (!small(bands[i])) continue;
            const up = i > 0 ? bands[i][0] - bands[i - 1][1] : Infinity, down = i < bands.length - 1 ? bands[i + 1][0] - bands[i][1] : Infinity;
            const j = up <= down ? i - 1 : i + 1, gap = Math.min(up, down);
            if (gap > 0.6 * usual) continue;
            bands[j] = [Math.min(bands[i][0], bands[j][0]), Math.max(bands[i][1], bands[j][1])];
            bands.splice(i, 1);
            changed = true;
            break;
        }
    }
    bands = bands.filter(band => !small(band) || bands.length === 1);
    const boxes = [];
    for (const [y0, y1] of bands) {
        const bh = y1 - y0;
        const colInk = new Uint32Array(w);
        for (let y = y0; y < y1; y++) for (let x = 0, i = y * w; x < w; x++, i++) colInk[x] += ink[i];
        for (const [x0, x1] of runs(w, x => colInk[x] > 0, Math.round(1.5 * bh))) {
            let inked = 0;
            for (let x = x0; x < x1; x++) inked += colInk[x];
            if (x1 - x0 < 0.3 * bh || inked < 0.03 * (x1 - x0) * bh) continue;
            // The box hugs the ink of this piece only, so a tall band from a neighbouring column does not stretch it.
            let top = y1, bottom = y0;
            for (let y = y0; y < y1; y++) {
                for (let x = x0, i = y * w + x0; x < x1; x++, i++) if (ink[i]) { if (y < top) top = y; bottom = y + 1; break; }
            }
            if (bottom > top) boxes.push({ x0, y0: top, x1, y1: bottom });
        }
    }
    const kept = boxes.length > MAX_LINES
        ? [...boxes].sort((a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0)).slice(0, MAX_LINES)
        : boxes;
    return kept.sort((a, b) => (a.y0 - b.y0) || (a.x0 - b.x0));
}

/** The box grown by `pad` line heights on every side, kept inside the picture. */
export function padBox(box, w, h, pad = 0.25) {
    const m = Math.round((box.y1 - box.y0) * pad);
    return { x0: Math.max(0, box.x0 - m), y0: Math.max(0, box.y0 - m), x1: Math.min(w, box.x1 + m), y1: Math.min(h, box.y1 + m) };
}

/**
 * One direction of a resize with a triangle filter that widens when shrinking (as Pillow's BILINEAR does, which is what
 * the AccuScan model saw in training): `src` is rows x `from` values, the result rows x `to`.
 */
function resizeRows(src, rows, from, to) {
    const out = new Float32Array(rows * to);
    const scale = from / to, support = Math.max(1, scale);
    for (let o = 0; o < to; o++) {
        const centre = (o + 0.5) * scale;
        const lo = Math.max(0, Math.floor(centre - support)), hi = Math.min(from, Math.ceil(centre + support));
        let total = 0;
        const weights = [];
        for (let i = lo; i < hi; i++) { const wt = Math.max(0, 1 - Math.abs((i + 0.5 - centre) / support)); weights.push(wt); total += wt; }
        if (!total) continue;
        for (let r = 0; r < rows; r++) {
            let v = 0;
            for (let i = lo; i < hi; i++) v += src[r * from + i] * weights[i - lo];
            out[r * to + o] = v / total;
        }
    }
    return out;
}

function transpose(src, rows, cols) {
    const out = new Float32Array(rows * cols);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out[c * rows + r] = src[r * cols + c];
    return out;
}

/** A `rows` x `cols` picture resized to `toRows` x `toCols` (two passes of resizeRows). */
export function resizePicture(src, rows, cols, toRows, toCols) {
    const across = resizeRows(src, rows, cols, toCols);
    return transpose(resizeRows(transpose(across, rows, toCols), toCols, rows, toRows), toCols, toRows);
}

/**
 * One line of the picture (`box`) shaped for the AccuScan model, as it was in training: paper and ink found from the
 * line's own greys (the middle grey is the paper), light-on-dark turned round, cropped to the ink with 4 px of paper,
 * scaled to 64 px high (at most 1024 px wide), padded with paper to a multiple of 4, and written as -1 for paper and
 * +1 for ink. Returns { data: Float32Array (64 x width), width }, or null for a line with no readable contrast.
 */
export function prepareLine(gray, w, h, box) {
    const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
    if (bw < 1 || bh < 1) return null;
    const g = new Float32Array(bw * bh);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) g[y * bw + x] = gray[(box.y0 + y) * w + box.x0 + x];
    let lo = 255, hi = 0;
    for (const v of g) { if (v < lo) lo = v; if (v > hi) hi = v; }
    let mid = median(Array.from(g));
    if (mid - lo < hi - mid) { for (let i = 0; i < g.length; i++) g[i] = 255 - g[i]; [mid, lo] = [255 - mid, 255 - hi]; }
    if (mid - lo < MIN_INK_CONTRAST) return null;
    // 0 = ink, 1 = paper
    const n = g.map(v => Math.min(1, Math.max(0, (v - lo) / (mid - lo))));
    let top = bh, bottom = -1, left = bw, right = -1;
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
        if (n[y * bw + x] < 0.5) { if (y < top) top = y; if (y > bottom) bottom = y; if (x < left) left = x; if (x > right) right = x; }
    }
    if (bottom < 0) return null;
    const ch = bottom - top + 9, cw = right - left + 9;
    const crop = new Float32Array(ch * cw).fill(1);
    for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) crop[(y - top + 4) * cw + (x - left + 4)] = Math.floor(n[y * bw + x] * 255) / 255;
    const nw = Math.min(LINE_MAX_WIDTH, Math.max(1, Math.round(cw * LINE_HEIGHT / ch)));
    const scaled = resizePicture(crop, ch, cw, LINE_HEIGHT, nw);
    const width = Math.max(LINE_WIDTH_STEP, Math.ceil(nw / LINE_WIDTH_STEP) * LINE_WIDTH_STEP);
    const data = new Float32Array(LINE_HEIGHT * width).fill(-1);
    for (let y = 0; y < LINE_HEIGHT; y++) for (let x = 0; x < nw; x++) {
        const v = Math.round(scaled[y * nw + x] * 255) / 255;
        data[y * width + x] = 1 - 2 * v;
    }
    return { data, width };
}

/**
 * The model's answer for one line turned into text (greedy CTC): the likeliest guess in each of `frames` columns of
 * `classes` log-probabilities, repeats merged and blanks dropped. `confidence` (0-100) is the mean likelihood of the
 * characters kept, 0 when there are none.
 */
export function ctcDecode(logProbs, frames, classes) {
    let text = '', prev = CTC_BLANK, sure = 0, kept = 0;
    for (let t = 0; t < frames; t++) {
        let best = 0, bestP = -Infinity;
        for (let c = 0; c < classes; c++) { const p = logProbs[t * classes + c]; if (p > bestP) { bestP = p; best = c; } }
        if (best !== prev && best !== CTC_BLANK) { text += String.fromCharCode(FIRST_CHAR_CODE + best - 1); sure += Math.exp(bestP); kept++; }
        prev = best;
    }
    return { text: text.trim(), confidence: kept ? Math.round((100 * sure) / kept) : 0 };
}

/** Whether a line the model read is worth showing: at least two characters, at least one of them a letter or digit. */
export function isReadableLine(text) {
    const t = String(text || '').trim();
    return t.length >= 2 && /[A-Za-z0-9]/.test(t);
}
