/**
 * vCard Generator Engine (vCGE)
 * Copyright (c) 2026 raven575, Herd of Helpers (claude) & gemini
 *
 * Repository: https://github.com/real-raven575/vCGE-Master
 * This source code is licensed under the MIT License found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * vCGE-MOD03: the card's straight edges (raven575, 16:59 UTC 2026-12-28: "go from almost working to absolutely working
 * all the time without jumping around ... look for right angles ... a business card shaped rectangle"). Pure pixel
 * maths, no library, no DOM.
 *
 * cardFinder.js finds the card as a patch of one shade or colour and picks hull points for its corners, so a corner can
 * sit a few pixels off and wander from one look to the next. Here:
 *  - refineToEdges() fits a straight line to each of the card's four edges (many points along each side, the strongest
 *    nearby step in colour, outliers dropped) and puts each corner where two edges cross. Corners land where the edges
 *    really meet, so they stay put while the card does.
 *  - findByLines() finds a card the patch method misses (a card whose middle is mostly print, or a shade close to the
 *    table's): it looks for four long straight edges, two roughly parallel pairs meeting at roughly square corners,
 *    each one backed by a real edge along its whole length.
 *  - findByPrint() guesses where a card is from its printing alone (a white card on a white table has no edges to see).
 *    It is only an estimate: shown amber, never taken by itself.
 *  - cardRatio() undoes the perspective of a tilted card (the camera's own geometry, from the four corners) to get the
 *    card's true width over height, and cardOutputSize() straightens it to that shape, snapped to a standard card size
 *    when it is close to one. A tilted card no longer comes out stretched.
 */

import { findCardQuad, convexHull, orderCorners, polygonArea, MIN_AREA } from './cardFinder.js';

// Business card sizes, long side over short side: 3.5 x 2 in (US, Canada), 85 x 55 mm (ISO, most of Europe), 91 x 55 mm (Japan)
export const CARD_RATIOS = [3.5 / 2, 85 / 55, 91 / 55];
export const RATIO_SNAP = 0.07;             // a measured shape within 7% of a standard card (or a square) is taken as it
export const CARD_SHAPE_RANGE = [1.4, 2.05]; // long over short, perspective undone: a business card (auto shot allowed)
export const SQUARE_MAX = 1.15;             // up to this is a square card (found, outlined, never shot by itself)
export const EDGE_STEP = 24;                // a colour step (sum of R, G and B changes across 2 px) this big is an edge
export const MAX_OUTPUT_SIDE = 2400;        // as perspective.js

const rgbAt = (data, width, height, x, y, out) => {
    // bilinear sample, clamped to the picture
    const fx = Math.max(0, Math.min(width - 1.001, x - 0.5)), fy = Math.max(0, Math.min(height - 1.001, y - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
    const o00 = (y0 * width + x0) * 4, o10 = o00 + 4, o01 = o00 + width * 4, o11 = o01 + 4;
    for (let k = 0; k < 3; k++) {
        out[k] = (data[o00 + k] * (1 - ax) + data[o10 + k] * ax) * (1 - ay) + (data[o01 + k] * (1 - ax) + data[o11 + k] * ax) * ay;
    }
    return out;
};

/**
 * A straight line through points that most of them agree on: every pair a third of the way apart proposes a line, the
 * one with the most points within a pixel of it wins, and a least-squares line is fitted through those. A card edge
 * found at most samples beats a logo's or a shadow's edge found at a few. Null when too few points agree.
 */
export function fitLine(points, wanted) {
    const need = Math.max(5, Math.ceil(0.4 * wanted));
    if (points.length < need) return null;
    const near = (l, p, tol) => Math.abs((p.x - l.x) * -l.dy + (p.y - l.y) * l.dx) <= tol;
    const tls = (use) => {
        let mx = 0, my = 0;
        for (const p of use) { mx += p.x; my += p.y; }
        mx /= use.length; my /= use.length;
        let sxx = 0, sxy = 0, syy = 0;
        for (const p of use) { const dx = p.x - mx, dy = p.y - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
        const a = 0.5 * Math.atan2(2 * sxy, sxx - syy);
        return { x: mx, y: my, dx: Math.cos(a), dy: Math.sin(a) };
    };
    const n = points.length, tol = 1.0;
    let best = null, bestCount = 0;
    for (const gap of [Math.floor(n / 3), Math.floor(n / 2), Math.floor(2 * n / 3)]) {
        if (gap < 1) continue;
        for (let i = 0; i + gap < n; i++) {
            const a = points[i], b = points[i + gap], len = Math.hypot(b.x - a.x, b.y - a.y);
            if (len < 1e-6) continue;
            const l = { x: a.x, y: a.y, dx: (b.x - a.x) / len, dy: (b.y - a.y) / len };
            let count = 0;
            for (const p of points) if (near(l, p, tol)) count++;
            if (count > bestCount) { bestCount = count; best = l; }
        }
    }
    if (!best || bestCount < need) return null;
    let line = tls(points.filter(p => near(best, p, tol)));
    const keep = points.filter(p => near(line, p, tol * 1.5));
    if (keep.length < need) return null;
    line = tls(keep);
    return line;
}

/** Where two lines ({x, y, dx, dy}) cross, or null when they are (nearly) parallel. */
export function crossLines(a, b) {
    const det = a.dx * b.dy - a.dy * b.dx;
    if (Math.abs(det) < 1e-6) return null;
    const t = ((b.x - a.x) * b.dy - (b.y - a.y) * b.dx) / det;
    return { x: a.x + a.dx * t, y: a.y + a.dy * t };
}

/** True when the four corners (in order) make a convex shape going one way round. */
export function isConvex(quad) {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
        const a = quad[i], b = quad[(i + 1) % 4], c = quad[(i + 2) % 4];
        const z = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
        if (!(Math.abs(z) > 1e-9)) return false;
        if (sign === 0) sign = Math.sign(z); else if (Math.sign(z) !== sign) return false;
    }
    return true;
}

/**
 * Snaps a found quad (top-left, top-right, bottom-right, bottom-left, in `image`'s pixels) onto the card's straight edges.
 * Each side is searched across a narrow band for the strongest colour step nearest the side; a line is fitted through
 * those points and the corners are put where neighbouring lines cross. A side with no clear edge keeps its old line; a
 * corner that would move further than the band (or a shape that would stop being convex) keeps the old quad.
 * Returns { quad, sides } (sides = how many edges were fitted).
 */
export function refineToEdges(image, quad) {
    // twice: the second pass starts from straight edges, so a corner the patch put far off is pulled all the way in
    const first = refineOnce(image, quad, 0.05);
    if (!first.sides) return first;
    const second = refineOnce(image, first.quad, 0.025);
    return second.sides >= first.sides ? second : first;
}

function refineOnce(image, quad, band) {
    const { data, width, height } = image;
    if (!quad || quad.length !== 4 || !data) return { quad, sides: 0 };
    const diag = Math.hypot(width, height);
    const c0 = [0, 0, 0], c1 = [0, 0, 0];
    // The card's own paper: the median colour over a grid inside the quad (print covers well under half a card)
    const cols = [];
    for (let i = 1; i < 16; i++) for (let j = 1; j < 10; j++) {
        const u = i / 16, v = j / 10;
        const top = { x: quad[0].x + (quad[1].x - quad[0].x) * u, y: quad[0].y + (quad[1].y - quad[0].y) * u };
        const bot = { x: quad[3].x + (quad[2].x - quad[3].x) * u, y: quad[3].y + (quad[2].y - quad[3].y) * u };
        cols.push(rgbAt(data, width, height, top.x + (bot.x - top.x) * v, top.y + (bot.y - top.y) * v, [0, 0, 0]));
    }
    const median3 = (list) => [0, 1, 2].map(c => { const v = list.map(x => x[c]).sort((p, q) => p - q); return v[v.length >> 1]; });
    const paper = median3(cols);
    const lines = [];
    let sides = 0;
    for (let s = 0; s < 4; s++) {
        const a = quad[s], b = quad[(s + 1) % 4];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        const own = { x: a.x, y: a.y, dx: (b.x - a.x) / (len || 1), dy: (b.y - a.y) / (len || 1) };
        if (!(len >= 8)) { lines.push(own); continue; }
        const nx = own.dy, ny = -own.dx;                          // outward: corners run clockwise on screen
        const reach = Math.max(3, Math.min(band * diag, 0.15 * len));
        const n = Math.min(48, Math.max(12, Math.round(len / 3)));
        // Each sample's profile across the side: the colour step at every half pixel, with the colours just in and out
        const profiles = [];
        for (let k = 0; k < n; k++) {
            const t = 0.08 + 0.84 * k / (n - 1);
            const px = a.x + (b.x - a.x) * t, py = a.y + (b.y - a.y) * t;
            const prof = [];
            for (let d = -reach; d <= reach + 1e-9; d += 0.5) {
                rgbAt(data, width, height, px + nx * (d - 1), py + ny * (d - 1), c0);
                rgbAt(data, width, height, px + nx * (d + 1), py + ny * (d + 1), c1);
                const v = Math.abs(c1[0] - c0[0]) + Math.abs(c1[1] - c0[1]) + Math.abs(c1[2] - c0[2]);
                // the colours either side, clear of the edge's own soft blend (a lens spreads an edge over a pixel or two)
                const inner = rgbAt(data, width, height, px + nx * (d - 2.5), py + ny * (d - 2.5), [0, 0, 0]);
                const outer = rgbAt(data, width, height, px + nx * (d + 2.5), py + ny * (d + 2.5), [0, 0, 0]);
                prof.push({ d, v, inner, outer });
            }
            profiles.push({ px, py, prof });
        }
        // The table's colour along this side (the median at the band's outer end)
        const table = median3(profiles.map(p => p.prof[p.prof.length - 1].outer));
        const near = (c, ref, tol) => Math.abs(c[0] - ref[0]) + Math.abs(c[1] - ref[1]) + Math.abs(c[2] - ref[2]) <= tol;
        const tol = Math.max(EDGE_STEP, 0.4 * (Math.abs(paper[0] - table[0]) + Math.abs(paper[1] - table[1]) + Math.abs(paper[2] - table[2])));
        const pts = [];
        for (const { px, py, prof } of profiles) {
            let peak = 0;
            for (const s of prof) if (s.v > peak) peak = s.v;
            if (peak < EDGE_STEP) continue;
            const steps = [];
            for (let i = 1; i < prof.length - 1; i++) {
                const v = prof[i].v;
                if (v < EDGE_STEP || v < prof[i - 1].v || v < prof[i + 1].v) continue;
                const l = prof[i - 1].v, r = prof[i + 1].v, den = l - 2 * v + r;
                steps.push({ d: prof[i].d + (den < 0 ? 0.25 * (l - r) / den : 0), s: prof[i] });   // parabola through the peak
            }
            if (!steps.length) continue;
            // The card's edge is the outermost step from its paper to something else: a shadow beside the card is a second
            // step further out (shadow to table), and print or a logo inside it is not paper on its inner side
            const edgeLike = steps.filter(st => near(st.s.inner, paper, tol) && !near(st.s.outer, paper, tol));
            const top = edgeLike.reduce((m, st) => Math.max(m, st.s.v), 0);
            let best = null;
            for (const st of edgeLike) if (st.s.v >= 0.2 * top && (!best || st.d > best.d)) best = st;
            // Otherwise the clear step (a fifth of the strongest or more) nearest the side
            if (!best) for (const st of steps) if (st.s.v >= 0.2 * peak && (!best || Math.abs(st.d) < Math.abs(best.d))) best = st;
            if (!best) continue;
            pts.push({ x: px + nx * best.d, y: py + ny * best.d });
        }
        const fit = fitLine(pts, n);
        if (fit) { sides++; lines.push(fit); } else lines.push(own);
    }
    const out = [];
    const room = Math.max(3, 1.6 * band * diag);
    for (let i = 0; i < 4; i++) {
        const p = crossLines(lines[(i + 3) % 4], lines[i]);
        if (!p || Math.hypot(p.x - quad[i].x, p.y - quad[i].y) > room) return { quad, sides: 0 };
        out.push({ x: Math.max(0, Math.min(width, p.x)), y: Math.max(0, Math.min(height, p.y)) });
    }
    return isConvex(out) ? { quad: out, sides } : { quad, sides: 0 };
}

/**
 * The card's true width over height (top side over left side, so a card held upright is below 1), with the perspective
 * of a tilted shot undone. Uses the camera's geometry from the four corners alone (Zhang and He's whiteboard method:
 * the picture's centre as the lens's centre, the focal length solved from the corners). When the corners are too
 * close to a flat-on view to solve it, or the answer is not a real camera's, the mean of opposite sides is used.
 */
export function cardRatio(quad, width, height) {
    const side = (i) => Math.hypot(quad[(i + 1) % 4].x - quad[i].x, quad[(i + 1) % 4].y - quad[i].y);
    const plain = (side(0) + side(2)) / Math.max(1e-9, side(1) + side(3));
    const u0 = width / 2, v0 = height / 2;
    const [m1, m2, m4, m3] = quad.map(p => [p.x - u0, p.y - v0, 1]);   // tl, tr, br, bl
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const k2 = dot(cross(m1, m4), m3) / dot(cross(m2, m4), m3);
    const k3 = dot(cross(m1, m4), m2) / dot(cross(m3, m4), m2);
    if (!Number.isFinite(k2) || !Number.isFinite(k3)) return plain;
    const n2 = m2.map((v, i) => k2 * v - m1[i]), n3 = m3.map((v, i) => k3 * v - m1[i]);
    const long = Math.max(width, height);
    if (Math.abs(n2[2]) * long < 1e-3 * Math.hypot(n2[0], n2[1]) || Math.abs(n3[2]) * long < 1e-3 * Math.hypot(n3[0], n3[1])) {
        return Math.sqrt((n2[0] ** 2 + n2[1] ** 2) / (n3[0] ** 2 + n3[1] ** 2));   // flat on: an affine view
    }
    const f2 = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]);
    if (!(f2 > (0.4 * long) ** 2 && f2 < (8 * long) ** 2)) return plain;
    const r = Math.sqrt((n2[0] ** 2 + n2[1] ** 2 + f2 * n2[2] ** 2) / (n3[0] ** 2 + n3[1] ** 2 + f2 * n3[2] ** 2));
    return Number.isFinite(r) && r > 0 ? r : plain;
}

/** A width-over-height ratio moved onto a standard card's (or a square's) when within RATIO_SNAP of it. */
export function snapRatio(r) {
    if (!(r > 0)) return r;
    const flip = r < 1, long = flip ? 1 / r : r;
    let best = long, gap = RATIO_SNAP;
    for (const t of [...CARD_RATIOS, 1]) { const d = Math.abs(long / t - 1); if (d <= gap) { gap = d; best = t; } }
    return flip ? 1 / best : best;
}

/** 'card' (a business card's shape), 'square', or 'other', from a width-over-height ratio. */
export function shapeOf(r) {
    if (!(r > 0)) return 'other';
    const long = r < 1 ? 1 / r : r;
    if (long >= CARD_SHAPE_RANGE[0] && long <= CARD_SHAPE_RANGE[1]) return 'card';
    return long <= SQUARE_MAX ? 'square' : 'other';
}

/**
 * The straightened card's size for corners `quad` in a `width` x `height` photo: the card's own shape (cardRatio,
 * snapped to a standard size when close), as many pixels as its longer measured edges give, at most MAX_OUTPUT_SIDE.
 */
export function cardOutputSize(quad, width, height) {
    const d = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
    const across = Math.max(d(quad[0], quad[1]), d(quad[3], quad[2])), down = Math.max(d(quad[0], quad[3]), d(quad[1], quad[2]));
    const r = snapRatio(cardRatio(quad, width, height));
    let w = Math.max(across, down * r), h = w / r;
    const k = Math.min(1, MAX_OUTPUT_SIDE / Math.max(w, h, 1));
    return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

// ---- Four straight edges (when the patch method finds nothing) ------------------------------------------------------

const LINE_SIDE = 200;                   // read at this many pixels along the longer side
const THETA_BINS = 90;                   // 2 degrees each

/** A small copy's colour gradient: for each pixel the strongest channel's Sobel step (gx, gy) and its size. */
function gradients(image, side) {
    const { data, width, height } = image;
    const step = Math.max(1, Math.ceil(Math.max(width, height) / side));
    const w = Math.floor(width / step), h = Math.floor(height / step);
    const rgb = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        // box average of the step x step block (smooths sensor noise and print)
        let r = 0, g = 0, b = 0, n = 0;
        for (let yy = y * step; yy < (y + 1) * step; yy++) for (let xx = x * step; xx < (x + 1) * step; xx++) {
            const o = (yy * width + xx) * 4; r += data[o]; g += data[o + 1]; b += data[o + 2]; n++;
        }
        const i = (y * w + x) * 3; rgb[i] = r / n; rgb[i + 1] = g / n; rgb[i + 2] = b / n;
    }
    const gx = new Float32Array(w * h), gy = new Float32Array(w * h), mag = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        let best = -1, bx = 0, by = 0;
        for (let k = 0; k < 3; k++) {
            const at = (dx, dy) => rgb[((y + dy) * w + x + dx) * 3 + k];
            const sx = (at(1, -1) + 2 * at(1, 0) + at(1, 1)) - (at(-1, -1) + 2 * at(-1, 0) + at(-1, 1));
            const sy = (at(-1, 1) + 2 * at(0, 1) + at(1, 1)) - (at(-1, -1) + 2 * at(0, -1) + at(1, -1));
            const m = sx * sx + sy * sy;
            if (m > best) { best = m; bx = sx; by = sy; }
        }
        const i = y * w + x; gx[i] = bx / 4; gy[i] = by / 4; mag[i] = Math.sqrt(best) / 4;
    }
    return { w, h, step, gx, gy, mag };
}

/** The small copy's gradients plus the size that counts as an edge (the top 15% of the picture's, at least EDGE_STEP / 2). */
export function edgeMap(image) {
    if (!image || !(image.width > 16) || !(image.height > 16)) return null;
    const G = gradients(image, LINE_SIDE);
    const sorted = Array.from(G.mag).sort((a, b) => a - b);
    G.limit = Math.max(EDGE_STEP / 2, sorted[Math.floor(sorted.length * 0.85)]);
    return G;
}

/**
 * How well a quad (in the full picture's pixels) is backed by real edges: { mean, weakest } of its four sides' support
 * (the share of points along each side with an edge across it there).
 */
export function edgeSupport(G, quad) {
    if (!G || !quad) return { mean: 0, weakest: 0 };
    const q = quad.map(p => ({ x: p.x / G.step, y: p.y / G.step }));
    let mean = 0, weakest = 1;
    for (let s = 0; s < 4; s++) { const v = sideSupport(G, q[s], q[(s + 1) % 4], G.limit); mean += v / 4; weakest = Math.min(weakest, v); }
    return { mean, weakest };
}

/** The fraction of points along a side (10% to 90%) with an edge across it there (strong, and facing across the side). */
function sideSupport(G, a, b, limit) {
    const { w, h, gx, gy, mag } = G;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (!(len > 4)) return 0;
    const nx = (b.y - a.y) / len, ny = -(b.x - a.x) / len;
    const n = 32;
    let hits = 0;
    for (let k = 0; k < n; k++) {
        const t = 0.1 + 0.8 * k / (n - 1);
        const px = a.x + (b.x - a.x) * t, py = a.y + (b.y - a.y) * t;
        for (const d of [0, -1, 1, -2, 2]) {
            const x = Math.round(px + nx * d - 0.5), y = Math.round(py + ny * d - 0.5);
            if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue;
            const i = y * w + x;
            if (mag[i] < limit) continue;
            if (Math.abs(gx[i] * nx + gy[i] * ny) >= 0.9 * mag[i]) { hits++; break; }   // within about 25 degrees
        }
    }
    return hits / n;
}

export const MAX_INSIDE_EDGES = 0.8;   // printed cards run to about 0.75 at most; a QR code or a woven pattern is all edges

/** The share of a quad's inside (small-copy pixels, a grid of samples) that is edge. */
export function edgeDensity(G, quad) {
    let n = 0, hit = 0;
    for (let i = 1; i < 12; i++) for (let j = 1; j < 8; j++) {
        const u = i / 12, v = j / 8;
        const top = { x: quad[0].x + (quad[1].x - quad[0].x) * u, y: quad[0].y + (quad[1].y - quad[0].y) * u };
        const bot = { x: quad[3].x + (quad[2].x - quad[3].x) * u, y: quad[3].y + (quad[2].y - quad[3].y) * u };
        const x = Math.round(top.x + (bot.x - top.x) * v), y = Math.round(top.y + (bot.y - top.y) * v);
        if (x < 0 || y < 0 || x >= G.w || y >= G.h) continue;
        n++;
        if (G.mag[y * G.w + x] >= G.limit) hit++;
    }
    return n ? hit / n : 1;
}

/**
 * A card found by its four straight edges: long lines (a Hough vote by edge direction), two pairs of roughly parallel
 * lines meeting at roughly square corners, every side backed by an edge along most of its length, a business card's
 * shape, and mostly plain inside. The best such shape (around the middle of the picture before off to a side) in
 * `image`'s pixels, or null.
 */
export function findByLines(image, G = edgeMap(image)) {
    const { width, height } = image;
    if (!G) return null;
    const { w, h, gx, gy, mag, limit } = G;
    const R = Math.ceil(Math.hypot(w, h));
    const votes = new Float32Array(THETA_BINS * (2 * R + 1));
    const cos = [], sin = [];
    for (let t = 0; t < THETA_BINS; t++) { cos.push(Math.cos(t * Math.PI / THETA_BINS)); sin.push(Math.sin(t * Math.PI / THETA_BINS)); }
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (mag[i] < limit) continue;
        let a = Math.atan2(gy[i], gx[i]); if (a < 0) a += Math.PI;
        const t0 = Math.round(a / Math.PI * THETA_BINS);
        for (let dt = -1; dt <= 1; dt++) {
            const t = ((t0 + dt) % THETA_BINS + THETA_BINS) % THETA_BINS;
            const rho = Math.round((x + 0.5) * cos[t] + (y + 0.5) * sin[t]);
            votes[t * (2 * R + 1) + rho + R] += 1;
        }
    }
    // The strongest lines, each a clear peak (nothing stronger within 6 degrees and 5 pixels)
    const minVotes = 0.12 * Math.min(w, h);
    const peaks = [];
    for (let t = 0; t < THETA_BINS; t++) for (let r = 0; r <= 2 * R; r++) {
        const v = votes[t * (2 * R + 1) + r];
        if (v < minVotes) continue;
        let top = true;
        for (let dt = -3; dt <= 3 && top; dt++) for (let dr = -5; dr <= 5; dr++) {
            let tt = t + dt, rr = r + dr;
            if (tt < 0) { tt += THETA_BINS; rr = 2 * R - rr; } else if (tt >= THETA_BINS) { tt -= THETA_BINS; rr = 2 * R - rr; }
            if (rr < 0 || rr > 2 * R || (dt === 0 && dr === 0)) continue;
            const u = votes[tt * (2 * R + 1) + rr];
            if (u > v || (u === v && (dt < 0 || (dt === 0 && dr < 0)))) { top = false; break; }
        }
        if (top) peaks.push({ t, rho: r - R, v });
    }
    peaks.sort((a, b) => b.v - a.v);
    const lines = peaks.slice(0, 16).map(p => {
        const a = p.t * Math.PI / THETA_BINS, c = Math.cos(a), s = Math.sin(a);
        return { a, x: c * p.rho, y: s * p.rho, dx: -s, dy: c };
    });
    // Pairs of roughly parallel lines far enough apart to be a card's opposite edges
    const angle = (p, q) => { const d = Math.abs(p.a - q.a) % Math.PI; return Math.min(d, Math.PI - d); };
    const gap = (p, q) => Math.abs((q.x - p.x) * -p.dy + (q.y - p.y) * p.dx);
    const pairs = [];
    for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
        if (angle(lines[i], lines[j]) <= 14 * Math.PI / 180 && gap(lines[i], lines[j]) >= 0.1 * Math.min(w, h)) pairs.push([lines[i], lines[j]]);
    }
    let best = null;
    const cx = w / 2, cy = h / 2;
    for (let i = 0; i < pairs.length; i++) for (let j = i + 1; j < pairs.length; j++) {
        const [p1, p2] = pairs[i], [q1, q2] = pairs[j];
        if (angle(p1, q1) < 50 * Math.PI / 180) continue;
        const pts = [crossLines(p1, q1), crossLines(p1, q2), crossLines(p2, q2), crossLines(p2, q1)];
        if (pts.some(p => !p)) continue;
        if (pts.some(p => p.x < -0.03 * w || p.y < -0.03 * h || p.x > 1.03 * w || p.y > 1.03 * h)) continue;
        const quad = orderCorners(pts);
        if (!isConvex(quad)) continue;
        const area = polygonArea(quad);
        if (area < MIN_AREA * w * h || area > 0.92 * w * h) continue;
        let support = 0, weakest = 1;
        for (let s = 0; s < 4; s++) { const v = sideSupport(G, quad[s], quad[(s + 1) % 4], limit); support += v / 4; weakest = Math.min(weakest, v); }
        // (edgeSupport() is the same measure for a quad in the full picture's pixels)
        if (weakest < 0.55) continue;
        const shape = shapeOf(cardRatio(quad, w, h));
        // Four straight edges alone count only in a business card's shape, and only around something that is not a
        // pattern: a QR code or a logo box printed on a card that fills the photo has straight edges too
        if (shape !== 'card' || edgeDensity(G, quad) > MAX_INSIDE_EDGES) continue;
        const inMiddle = Math.abs(quad.reduce((s, p) => s + p.x, 0) / 4 - cx) < w * 0.3 && Math.abs(quad.reduce((s, p) => s + p.y, 0) / 4 - cy) < h * 0.3;
        const score = support * (inMiddle ? 1 : 0.7) * (1 + 0.15 * Math.sqrt(area / (w * h)));
        if (!best || score > best.score) best = { score, quad };
    }
    if (!best) return null;
    const k = G.step;
    return best.quad.map(p => ({ x: Math.max(0, Math.min(width, p.x * k)), y: Math.max(0, Math.min(height, p.y * k)) }));
}

// ---- A guess from the printing (white card on a white table) --------------------------------------------------------

const PRINT_SIDE = 200;
const INK_CONTRAST = 28;                 // a pixel this much darker or lighter than its neighbourhood is print
const CELL = 5;                          // print is gathered in cells of this many small-copy pixels
export const MIN_PRINT_FILL = 0.3;      // print cells must fill this share of the rectangle around them

/**
 * Where the card probably is, from its printing alone: the block of print nearest the middle, grown to a business card's
 * shape around it (print covers about four fifths of a card's width and two thirds of its height). Corners in `image`'s
 * pixels, or null. Only an estimate: the camera shows it amber and never takes it by itself.
 */
export function findByPrint(image) {
    const { data, width, height } = image;
    if (!(width > 16) || !(height > 16)) return null;
    const step = Math.max(1, Math.ceil(Math.max(width, height) / PRINT_SIDE));
    const w = Math.floor(width / step), h = Math.floor(height / step);
    const gray = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const o = ((y * step) * width + x * step) * 4;
        gray[y * w + x] = (data[o] * 299 + data[o + 1] * 587 + data[o + 2] * 114) / 1000;
    }
    // neighbourhood mean (9 x 9 box) from a summed-area table
    const S = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += gray[y * w + x]; S[(y + 1) * (w + 1) + x + 1] = S[y * (w + 1) + x + 1] + row; } }
    const box = (x0, y0, x1, y1) => S[y1 * (w + 1) + x1] - S[y0 * (w + 1) + x1] - S[y1 * (w + 1) + x0] + S[y0 * (w + 1) + x0];
    const ring = Math.max(2, Math.round(Math.min(w, h) * 0.04));
    const cw = Math.ceil(w / CELL), ch = Math.ceil(h / CELL);
    const cells = new Uint16Array(cw * ch);
    for (let y = ring; y < h - ring; y++) for (let x = ring; x < w - ring; x++) {
        const x0 = Math.max(0, x - 4), y0 = Math.max(0, y - 4), x1 = Math.min(w, x + 5), y1 = Math.min(h, y + 5);
        const mean = box(x0, y0, x1, y1) / ((x1 - x0) * (y1 - y0));
        if (Math.abs(gray[y * w + x] - mean) >= INK_CONTRAST) cells[Math.floor(y / CELL) * cw + Math.floor(x / CELL)]++;
    }
    const inked = (i) => cells[i] >= 3;
    // groups of print cells, joined across a one-cell gap (the space between words and lines)
    const group = new Int32Array(cw * ch).fill(-1);
    let bestGroup = null;
    for (let s = 0; s < cw * ch; s++) {
        if (!inked(s) || group[s] >= 0) continue;
        const members = [s];
        group[s] = s;
        for (let k = 0; k < members.length; k++) {
            const i = members[k], x = i % cw, y = (i - x) / cw;
            for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
                const xx = x + dx, yy = y + dy;
                if (xx < 0 || yy < 0 || xx >= cw || yy >= ch) continue;
                const j = yy * cw + xx;
                if (group[j] < 0 && inked(j)) { group[j] = s; members.push(j); }
            }
        }
        if (members.length < 6) continue;
        let mx = 0, my = 0;
        for (const i of members) { mx += i % cw; my += Math.floor(i / cw); }
        mx = (mx / members.length + 0.5) * CELL; my = (my / members.length + 0.5) * CELL;
        const off = Math.hypot(mx - w / 2, my - h / 2) / Math.hypot(w, h);
        const score = members.length / (1 + 6 * off);
        if (!bestGroup || score > bestGroup.score) bestGroup = { score, members };
    }
    if (!bestGroup) return null;
    // The block's own axes: the smallest rectangle around its print cells (one side along an edge of their hull: rows
    // of print are straight, so that edge runs along them)
    const hull = convexHull(bestGroup.members.flatMap(i => { const x = i % cw, y = (i - x) / cw; return [[x * CELL, y * CELL], [(x + 1) * CELL, y * CELL], [(x + 1) * CELL, (y + 1) * CELL], [x * CELL, (y + 1) * CELL]]; }));
    if (hull.length < 3) return null;
    let rect = null;
    for (let i = 0; i < hull.length; i++) {
        const a = hull[i], b = hull[(i + 1) % hull.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 1e-6) continue;
        const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
        let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
        for (const [x, y] of hull) { const u = x * ux + y * uy, v = -x * uy + y * ux; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
        const area = (u1 - u0) * (v1 - v0);
        if (!rect || area < rect.area) rect = { area, ux, uy, u0, u1, v0, v1 };
    }
    if (!rect) return null;
    const { ux, uy, u0, u1, v0, v1 } = rect, vx = -uy, vy = ux;
    const bw = u1 - u0, bh = v1 - v0;
    // Print fills its block row after row; a line where two colours meet (a table's edge, a picture's border) is
    // thin and fills almost none of the rectangle around it
    if (Math.min(bw, bh) < 3 * CELL || bestGroup.members.length * CELL * CELL < MIN_PRINT_FILL * bw * bh) return null;
    const mid = { x: ux * (u0 + u1) / 2 + vx * (v0 + v1) / 2, y: uy * (u0 + u1) / 2 + vy * (v0 + v1) / 2 };
    // Print covers about five sixths of a card each way; the card's longer side runs along the block's longer one
    const wide = bw >= bh;
    const along = wide ? bw : bh, across = wide ? bh : bw;
    const cardLong = Math.max(along / 0.85, CARD_RATIOS[0] * across / 0.85), cardShort = cardLong / CARD_RATIOS[0];
    const [hw, hh] = wide ? [cardLong / 2, cardShort / 2] : [cardShort / 2, cardLong / 2];
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => ({
        x: (mid.x + a * ux * hw + b * vx * hh) * step,
        y: (mid.y + a * uy * hw + b * vy * hh) * step,
    }));
    const quad = orderCorners(corners);
    if (polygonArea(quad) < MIN_AREA * width * height) return null;
    return quad.map(p => ({ x: Math.max(0, Math.min(width, p.x)), y: Math.max(0, Math.min(height, p.y)) }));
}

// ---- All together --------------------------------------------------------------------------------------------------

export const SURE_SUPPORT = 0.7;   // every side backed by an edge along at least 70% of its length: the shot may go by itself

/**
 * The card in `image` ({ data, width, height }): { quad, how, ratio, shape, support, sure } or null.
 * `how` is 'patch' (cardFinder's patch, snapped to its straight edges), 'lines' (four straight edges) or 'print' (a
 * guess from the printing, only with { estimate: true }). `ratio` is the card's true width over height, `shape` 'card',
 * 'square' or 'other', `support` how well its weakest side is backed by a real edge, and `sure` true when every side is
 * (SURE_SUPPORT). Both finders run and the shape with the better-backed edges wins (a card shape before any other), so
 * a patch that ran into a hand or a busy table loses to four clear straight edges.
 */
export function findCard(image, { estimate = false } = {}) {
    const { width, height } = image || {};
    if (!image || !image.data || !(width > 2) || !(height > 2)) return null;
    const G = edgeMap(image);
    const result = (quad, how) => {
        const ratio = cardRatio(quad, width, height), shape = shapeOf(ratio);
        const { mean, weakest } = edgeSupport(G, quad);
        const score = (0.5 * mean + 0.5 * weakest) * (shape === 'card' ? 1 : shape === 'square' ? 0.85 : 0.6);
        return { quad, how, ratio, shape, support: weakest, sure: how !== 'print' && weakest >= SURE_SUPPORT, score };
    };
    const found = [];
    const patch = findCardQuad(image);
    if (patch) found.push(result(refineToEdges(image, patch).quad, 'patch'));
    // A patch that is a card's shape with all four edges clearly seen needs no second opinion (a look every 250 ms on a phone)
    const lined = found[0] && found[0].sure && found[0].shape === 'card' ? null : findByLines(image, G);
    if (lined) found.push(result(refineToEdges(image, lined).quad, 'lines'));
    found.sort((a, b) => b.score - a.score);
    if (found.length) { const { score, ...best } = found[0]; return best; }
    if (estimate) {
        const guess = findByPrint(image);
        if (guess) { const { score, ...best } = result(guess, 'print'); return best; }
    }
    return null;
}
