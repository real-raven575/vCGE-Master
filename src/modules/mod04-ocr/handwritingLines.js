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
// A box lower than this share of the usual line (the median of the wide ones) is a piece (a line drawn under the writing, a stray mark), not a line.
export const MIN_LINE_SHARE = 0.35;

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

// Ink is judged against the paper around it (a window this fraction of the picture's shorter side), so a dark frame
// round the page, an iPad's bezel or a patch of glare is not taken for writing (raven575's phone tests, 2026-12-04).
export const LOCAL_WINDOW = 1 / 8;
export const MIN_INK_STEP = 14;
// A page edge more than this many pixels in from the photo's edge lies inside the photo (cleanPage, dropEdgeInk).
export const PAGE_INSET = 4;
// A straight stroke at least this fraction of the paper long is a ruled line, a margin line or a page edge, not writing.
export const RULED_LINE_FRACTION = 0.3;
// Rows inside a band holding under this share of the ink of the busiest rows (90th percentile) are a gap between lines.
export const ROW_SHARE = 0;
// A band at least this many usual line heights tall may be two lines run together: it is cut at its faintest row when
// that row holds at most VALLEY_SHARE of the band's busiest row (findHandwritingLines).
export const TALL_BAND = 1.3;
export const VALLEY_SHARE = 0.4;

/** Sums of `gray` over every rectangle from (0, 0), one row and column larger than the picture. */
function integral(gray, w, h) {
    const sum = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) {
        let row = 0;
        for (let x = 0; x < w; x++) { row += gray[y * w + x]; sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + row; }
    }
    return sum;
}

/** The mean of the picture in a square of half-size `r` round every pixel. */
export function localMean(gray, w, h, r) {
    const sum = integral(gray, w, h), mean = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
        const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
        for (let x = 0; x < w; x++) {
            const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
            const total = sum[y1 * (w + 1) + x1] - sum[y0 * (w + 1) + x1] - sum[y1 * (w + 1) + x0] + sum[y0 * (w + 1) + x0];
            mean[y * w + x] = total / ((y1 - y0) * (x1 - x0));
        }
    }
    return mean;
}

/**
 * Ink as 1/0 per pixel, judged against the paper round it: darker than the local mean by a clear step (or lighter, for
 * light writing on a dark page, `dark` false). Plain areas, dark or bright, have no ink however dark they are.
 */
export function localInk(gray, w, h, mean, dark = true) {
    const ink = new Uint8Array(w * h);
    for (let i = 0; i < ink.length; i++) {
        const m = mean[i], paper = dark ? m : 255 - m, g = dark ? gray[i] : 255 - gray[i];
        if (g < paper - Math.max(MIN_INK_STEP, 0.12 * paper)) ink[i] = 1;
    }
    return ink;
}

/**
 * The page in the picture: the largest bright area (Otsu on a small copy), as a box, when it covers at least 15% of
 * the picture; otherwise the whole picture. Writing is only looked for inside it, so a table, a lap or a dark frame
 * round the page adds no lines.
 */
export function findPage(gray, w, h, dark = true) {
    const whole = { x0: 0, y0: 0, x1: w, y1: h };
    const step = Math.max(1, Math.round(Math.max(w, h) / 200));
    const sw = Math.floor(w / step), sh = Math.floor(h / step);
    if (sw < 8 || sh < 8) return whole;
    const small = new Uint8Array(sw * sh);
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) small[y * sw + x] = gray[(y * step) * w + x * step];
    const t = otsuThreshold(small);
    const bright = (i) => (dark ? small[i] > t : small[i] <= t);
    const seen = new Uint8Array(sw * sh);
    let best = null, bestSize = 0;
    for (let i = 0; i < small.length; i++) {
        if (seen[i] || !bright(i)) continue;
        const stack = [i]; seen[i] = 1;
        let size = 0, x0 = sw, y0 = sh, x1 = 0, y1 = 0;
        while (stack.length) {
            const j = stack.pop(), x = j % sw, y = (j - x) / sw;
            size++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
            for (const k of [x > 0 ? j - 1 : -1, x < sw - 1 ? j + 1 : -1, y > 0 ? j - sw : -1, y < sh - 1 ? j + sw : -1]) {
                if (k >= 0 && !seen[k] && bright(k)) { seen[k] = 1; stack.push(k); }
            }
        }
        if (size > bestSize) { bestSize = size; best = { x0, y0, x1, y1 }; }
    }
    if (!best || (best.x1 - best.x0 + 1) * (best.y1 - best.y0 + 1) < 0.15 * sw * sh) return whole;
    return { x0: best.x0 * step, y0: best.y0 * step, x1: Math.min(w, (best.x1 + 1) * step), y1: Math.min(h, (best.y1 + 1) * step), found: true };
}

/**
 * Ruled lines, margin lines and page edges: ink that can be followed in a near-straight line at least
 * RULED_LINE_FRACTION of the page's longer side long, across or down. The tracer steps one pixel at a time and may move one pixel
 * sideways per step, so a tilted photo's lines are still followed, and it jumps small breaks in a faint line. What it
 * follows is marked with the line's full thickness, when it is thin (a long stroke of a big letter is not). Returns 1/0 per pixel.
 */
export function findRuledLines(ink, w, h, page) {
    const lines = new Uint8Array(w * h);
    // Long against the page's longer side, either way: on a strip with one line of writing a letter's stem is not.
    const longest = Math.max(page.x1 - page.x0, page.y1 - page.y0);
    const trace = (across) => {
        // along = the direction the line runs, side = across it
        const [a0, a1, s0, s1] = across ? [page.x0, page.x1, page.y0, page.y1] : [page.y0, page.y1, page.x0, page.x1];
        const minLength = Math.max(40, Math.round(RULED_LINE_FRACTION * longest));
        const maxGap = Math.max(3, Math.round((a1 - a0) / 150));
        const maxHalf = Math.max(2, Math.round((s1 - s0) / 250));
        const idx = across ? (a, s) => s * w + a : (a, s) => a * w + s;
        const on = (a, s) => s >= s0 && s < s1 && ink[idx(a, s)] === 1;
        const tried = new Uint8Array(w * h);
        for (let s = s0; s < s1; s++) {
            for (let a = a0; a < a1; a++) {
                if (!on(a, s) || tried[idx(a, s)] || (a > a0 && on(a - 1, s))) continue;
                const path = [];
                let side = s, last = a, gap = 0;
                for (let t = a; t < a1 && gap <= maxGap; t++) {
                    const next = on(t, side) ? side : on(t, side - 1) ? side - 1 : on(t, side + 1) ? side + 1 : -1;
                    if (next < 0) { gap++; continue; }
                    side = next; last = t; gap = 0;
                    path.push(t, side);
                    tried[idx(t, side)] = 1;
                }
                if (last - a < minLength) continue;
                // A ruled line is thin; a letter's long stroke (the stem of a big I or F) is not, and stays.
                let thick = 0;
                for (let k = 0; k < path.length; k += 2) {
                    const t = path[k], c = path[k + 1];
                    let n = 1;
                    for (let d = 1; d <= 3 * maxHalf && on(t, c - d); d++) n++;
                    for (let d = 1; d <= 3 * maxHalf && on(t, c + d); d++) n++;
                    thick += n;
                }
                if (thick / (path.length / 2) > 2 * maxHalf + 1) continue;
                for (let k = 0; k < path.length; k += 2) {
                    const t = path[k], c = path[k + 1];
                    lines[idx(t, c)] = 1;
                    for (let d = 1; d <= maxHalf && on(t, c - d); d++) lines[idx(t, c - d)] = 1;
                    for (let d = 1; d <= maxHalf && on(t, c + d); d++) lines[idx(t, c + d)] = 1;
                }
            }
        }
    };
    trace(true);
    trace(false);
    return lines;
}

/**
 * Takes out of `ink` every patch of ink that touches an edge of the page lying inside the photo: the dark frame round a
 * tilted page (its box takes in corners of the frame), a screen's bezel, a pad's printed header. Writing sits inside the
 * page. A page edge at the photo's own edge is skipped: the paper goes on past it and writing may run off it.
 */
export function dropEdgeInk(ink, w, page) {
    const h = ink.length / w, margin = PAGE_INSET;
    const stack = [];
    const seed = (x, y) => { const i = y * w + x; if (ink[i]) { ink[i] = 0; stack.push(i); } };
    // seeded from a thin band along each edge: the frame's own inside edge may not count as ink
    const band = Math.max(3, Math.round(0.01 * Math.min(w, h)));
    for (let d = 0; d < band; d++) {
        if (page.y0 > margin) for (let x = page.x0; x < page.x1; x++) seed(x, page.y0 + d);
        if (page.y1 < h - margin) for (let x = page.x0; x < page.x1; x++) seed(x, page.y1 - 1 - d);
        if (page.x0 > margin) for (let y = page.y0; y < page.y1; y++) seed(page.x0 + d, y);
        if (page.x1 < w - margin) for (let y = page.y0; y < page.y1; y++) seed(page.x1 - 1 - d, y);
    }
    while (stack.length) {
        const i = stack.pop(), x = i % w, y = (i - x) / w;
        if (x > page.x0) seed(x - 1, y);
        if (x < page.x1 - 1) seed(x + 1, y);
        if (y > page.y0) seed(x, y - 1);
        if (y < page.y1 - 1) seed(x, y + 1);
    }
}

/**
 * The picture made ready for finding and reading handwriting: the page found, ink judged locally, and ruled lines,
 * margin lines and page edges painted over with the paper round them, in `gray` (a copy) and taken out of `ink`.
 * Light writing on a dark page is read the other way round.
 */
export function cleanPage(gray, w, h) {
    const mean = localMean(gray, w, h, Math.max(6, Math.round(Math.min(w, h) * LOCAL_WINDOW)));
    // Dark writing on a light page, unless no light page is found and the picture is mostly dark (light writing on a
    // dark page or screen).
    let below = 0;
    for (let i = 0; i < gray.length; i++) if (gray[i] < 128) below++;
    const dark = findPage(gray, w, h, true).found || below <= gray.length / 2;
    const page = findPage(gray, w, h, dark);
    // A page lying inside the photo, inset on two sides or more (on a dark desk, in a screen's frame) is often lit unevenly: ink is judged against
    // the paper round it. Otherwise (a page or a strip of writing filling the photo) one threshold for the whole picture
    // holds faint pencil better and leaves the paper's grain alone (real handwriting lines, 2026-12-05).
    const margin = PAGE_INSET;
    const inside = [page.y0 > margin, page.x0 > margin, page.y1 < h - margin, page.x1 < w - margin].filter(Boolean).length >= 2;
    let ink;
    if (inside) ink = localInk(gray, w, h, mean, dark);
    else {
        let lo = 255, hi = 0;
        for (let i = 0; i < gray.length; i++) { if (gray[i] < lo) lo = gray[i]; if (gray[i] > hi) hi = gray[i]; }
        const t = otsuThreshold(gray);
        ink = new Uint8Array(gray.length);
        if (hi - lo >= MIN_INK_CONTRAST) for (let i = 0; i < gray.length; i++) ink[i] = (dark ? gray[i] <= t : gray[i] > t) ? 1 : 0;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (x < page.x0 || x >= page.x1 || y < page.y0 || y >= page.y1) ink[y * w + x] = 0;
    }
    const lines = findRuledLines(ink, w, h, page);
    const clean = Uint8Array.from(gray);
    for (let i = 0; i < ink.length; i++) {
        if (!lines[i]) continue;
        ink[i] = 0;
        clean[i] = Math.round(mean[i]);
        // the ruled line's soft edge, one pixel either side across it
        if (i >= w && !ink[i - w]) clean[i - w] = Math.round(mean[i - w]);
        if (i + w < ink.length && !ink[i + w]) clean[i + w] = Math.round(mean[i + w]);
    }
    dropEdgeInk(ink, w, page);
    let count = 0;
    for (let i = 0; i < ink.length; i++) count += ink[i];
    return { gray: clean, ink, page, count };
}

/**
 * The lines of writing in a picture, as boxes { x0, y0, x1, y1 } (x1/y1 not included) in reading order, top to bottom
 * and left to right, found on `ink` (1/0 per pixel, from cleanPage). Rows with ink make bands; a band that is only a
 * dot or a stroke (an i's dot, a low tail) joins the nearest band; a band is split where a gap wider than 1.5 line
 * heights runs down it (two columns, or a gap between a name and a phone number), and pieces with almost no ink
 * (specks) are dropped. Empty when nothing is written. With no `ink`, it is found from `gray` (cleanPage).
 */
export function findHandwritingLines(gray, w, h, ink = null) {
    if (!gray || w < 8 || h < 8) return [];
    if (!ink) ink = cleanPage(gray, w, h).ink;
    const rowInk = new Uint32Array(h);
    for (let y = 0; y < h; y++) { let n = 0; for (let x = 0, i = y * w; x < w; x++, i++) n += ink[i]; rowInk[y] = n; }
    const minRow = Math.max(2, Math.round(w * 0.003));
    let bands = runs(h, y => rowInk[y] >= minRow, 1).filter(([a, b]) => b - a >= 3);
    if (!bands.length) return [];
    // Inside a band, rows holding only a little ink between busy rows are the gap between two lines that a tail or loop
    // (a g, a y) dips into: the band is cut there. Faint rows at a band's top or bottom (dots, tails) stay with it.
    const inked = Array.from(rowInk).filter(n => n > 0).sort((a, b) => a - b);
    const faint = ROW_SHARE * inked[Math.floor(0.9 * (inked.length - 1))];
    bands = bands.flatMap(([a, b]) => {
        const out = [];
        let start = a, y = a;
        while (y < b && rowInk[y] < faint) y++;
        while (y < b) {
            if (rowInk[y] >= faint) { y++; continue; }
            let end = y;
            while (end < b && rowInk[end] < faint) end++;
            if (end < b) { out.push([start, y]); start = end; }
            y = end;
        }
        out.push([start, b]);
        return out.filter(([s0, s1]) => s1 - s0 >= 3);
    });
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
    // A band taller than the usual line may be lines whose tails touch: it is cut at its faintest row, again and again,
    // never closer than half a usual line to either end.
    // The usual line height from the lower quarter of the bands: when many bands are two lines run together, the middle
    // one may be such a pair.
    const heights = bands.map(([a, b]) => b - a).sort((a, b) => a - b);
    const lineHeight = heights[Math.floor(0.25 * (heights.length - 1))] || 0;
    const cut = (a, b) => {
        if (bands.length < 2 || b - a < TALL_BAND * lineHeight) return [[a, b]];
        const edge = Math.round(0.5 * lineHeight);
        let at = -1, most = 0;
        for (let y = a; y < b; y++) most = Math.max(most, rowInk[y]);
        for (let y = a + edge; y < b - edge; y++) if (at < 0 || rowInk[y] < rowInk[at]) at = y;
        // Only a real gap: inside one line of writing every row is busy.
        return at < 0 || rowInk[at] > VALLEY_SHARE * most ? [[a, b]] : [...cut(a, at), ...cut(at, b)];
    };
    bands = bands.flatMap(([a, b]) => cut(a, b));
    const boxes = [], inkOf = [];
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
            if (bottom > top) { boxes.push({ x0, y0: top, x1, y1: bottom }); inkOf.push(inked); }
        }
    }
    // Pieces much lower than the usual line (a line drawn under the writing, a stray mark), and lines cut off by the photo's top or bottom
    // edge (the next line up or down, caught in a close crop), are not lines to read. The piece with the most ink is
    // always kept: it is the writing the photo is of, even when a tall letter or a mark reaches the edge.
    const widest = Math.max(0, ...boxes.map(b => b.x1 - b.x0));
    const usualBox = median(boxes.filter(b => b.x1 - b.x0 >= 0.5 * widest).map(b => b.y1 - b.y0));
    const most = inkOf.indexOf(Math.max(...inkOf));
    const near = Math.max(1, Math.round(0.02 * h));
    const cutOff = (b) => b.y0 <= near || b.y1 >= h - near;
    const found = boxes.filter((b, i) => i === most || (b.y1 - b.y0 >= MIN_LINE_SHARE * usualBox && !cutOff(b)));
    // Reading order is the order found: band by band from the top, left to right within a band (a piece of a line that
    // sits a little higher must not jump ahead of the words before it).
    if (found.length <= MAX_LINES) return found;
    const largest = new Set([...found].sort((a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0)).slice(0, MAX_LINES));
    return found.filter(b => largest.has(b));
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
