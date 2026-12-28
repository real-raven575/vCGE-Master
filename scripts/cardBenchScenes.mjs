/**
 * vCard Generator Engine (vCGE)
 * Copyright (c) 2026 raven575, Herd of Helpers (claude) & gemini
 *
 * Repository: https://github.com/real-raven575/vCGE-Master
 * This source code is licensed under the MIT License found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * Made-up card photos for the card-edge bench (scripts/card-bench.mjs) and the unit tests: a 3.5 x 2 card seen by a
 * pinhole camera at a tilt, on one of several tables, with print, a logo, a band, a shadow or glare, and sensor noise.
 * No real card, name or photo: every pixel is drawn here from a seed. Pure JS, no DOM.
 */

export const BACKGROUNDS = ['grey', 'wood', 'white', 'dark', 'beige', 'busy'];
export const CARDS = ['white', 'dark', 'band', 'logo', 'glare'];

/** A small seeded random source (mulberry32). */
export function rng(seed) {
    let a = seed >>> 0;
    return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const mat3 = (a, b) => { const o = new Array(9).fill(0); for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) o[r * 3 + c] += a[r * 3 + k] * b[k * 3 + c]; return o; };
const inv3 = (m) => {
    const [a, b, c, d, e, f, g, h, i] = m;
    const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C;
    return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
};

/**
 * A scene: { width, height, H (card inches -> pixels, 3x3), corners (truth, tl tr br bl), background, card, tilt }.
 * `opts` may fix background, card, tilt (degrees), size (card's share of the picture's width), width and height.
 */
export function makeScene(seed, opts = {}) {
    const r = rng(seed * 7919 + 13);
    const width = opts.width || 400, height = opts.height || 300;
    const background = opts.background || BACKGROUNDS[Math.floor(r() * BACKGROUNDS.length)];
    const card = opts.card || CARDS[Math.floor(r() * CARDS.length)];
    const tilt = opts.tilt != null ? opts.tilt : r() * 35;
    const dir = r() * Math.PI * 2;
    const roll = opts.roll != null ? opts.roll * Math.PI / 180 : (r() - 0.5) * 0.9;
    const upright = opts.upright != null ? opts.upright : r() < 0.25;
    const f = Math.max(width, height) * (0.9 + r() * 0.3);
    const share = opts.size || 0.45 + r() * 0.3;
    // rotation: roll about the view axis, then a tilt about an axis in the card's plane
    const ax = Math.cos(dir), ay = Math.sin(dir), t = tilt * Math.PI / 180, ct = Math.cos(t), st = Math.sin(t);
    const Rt = [ct + ax * ax * (1 - ct), ax * ay * (1 - ct), ay * st, ax * ay * (1 - ct), ct + ay * ay * (1 - ct), -ax * st, -ay * st, ax * st, ct];
    const rr = roll + (upright ? Math.PI / 2 : 0);
    const Rz = [Math.cos(rr), -Math.sin(rr), 0, Math.sin(rr), Math.cos(rr), 0, 0, 0, 1];
    const R = mat3(Rt, Rz);
    const Z = f * 3.5 / (share * width);
    const ox = (r() - 0.5) * 0.12 * width / f * Z, oy = (r() - 0.5) * 0.12 * height / f * Z;
    // H = K [r1 r2 t], card centred on its own origin (x -1.75..1.75, y -1..1)
    const K = [f, 0, width / 2, 0, f, height / 2, 0, 0, 1];
    const M = [R[0], R[1], ox, R[3], R[4], oy, R[6], R[7], Z];
    const H0 = mat3(K, M);
    const H = mat3(H0, [1, 0, -1.75, 0, 1, -1, 0, 0, 1]);      // card inches (0..3.5, 0..2) -> pixels
    const project = (u, v) => { const w = H[6] * u + H[7] * v + H[8]; return { x: (H[0] * u + H[1] * v + H[2]) / w, y: (H[3] * u + H[4] * v + H[5]) / w }; };
    const raw = [project(0, 0), project(3.5, 0), project(3.5, 2), project(0, 2)];
    // the corners in screen order (top-left first, clockwise), and the card inches each one is
    const cx = raw.reduce((s, p) => s + p.x, 0) / 4, cy = raw.reduce((s, p) => s + p.y, 0) / 4;
    const idx = [0, 1, 2, 3].sort((a, b) => Math.atan2(raw[a].y - cy, raw[a].x - cx) - Math.atan2(raw[b].y - cy, raw[b].x - cx));
    let start = 0;
    idx.forEach((k, i) => { if (raw[k].x + raw[k].y < raw[idx[start]].x + raw[idx[start]].y) start = i; });
    const order = idx.slice(start).concat(idx.slice(0, start));
    const corners = order.map(k => raw[k]);
    return { seed, width, height, H, Hinv: inv3(H), corners, background, card, tilt, upright, f, ratio: upright ? 2 / 3.5 : 3.5 / 2, noiseSeed: seed };
}

function backgroundAt(kind, x, y, w, h, r) {
    const light = 1.05 - 0.25 * (y / h) + 0.08 * (x / w);
    switch (kind) {
        case 'wood': { const s = Math.sin((y + 6 * Math.sin(x / 37)) / 5) * 12 + Math.sin(x / 90) * 8; return [118 * light + s, 84 * light + s * 0.7, 58 * light + s * 0.5]; }
        case 'white': return [226 * light, 225 * light, 222 * light];
        case 'dark': return [34 * light, 32 * light, 36 * light];
        case 'beige': { const sp = ((x * 7 + y * 13) % 11 - 5); return [184 * light + sp, 175 * light + sp, 150 * light + sp]; }
        case 'busy': {
            const cell = (((Math.floor(x / 23) * 31 + Math.floor(y / 17) * 17) % 7) + 7) % 7;
            const base = [[90, 110, 140], [150, 140, 120], [60, 70, 60], [200, 190, 170], [120, 60, 50], [100, 100, 100], [170, 175, 185]][cell];
            return base.map(v => v * light);
        }
        default: return [112 * light, 112 * light, 112 * light];
    }
}

function cardAt(kind, u, v) {
    // u 0..3.5, v 0..2 inches
    const text = (ink, paper) => {
        const inBlock = u > 0.25 && u < 2.9 && v > 0.55 && v < 1.75;
        const row = Math.floor((v - 0.55) / 0.17) % 2 === 0, word = Math.floor(u / 0.09) % 4 !== 3;
        if (inBlock && row && word) return ink;
        if (u > 0.25 && u < 2.2 && v > 0.2 && v < 0.42) return ink;      // the name line, bolder
        return paper;
    };
    switch (kind) {
        case 'dark': return text([235, 230, 220], [38, 40, 46]);
        case 'band': return v < 0.5 ? (u > 0.25 && u < 2.4 && v > 0.15 && v < 0.35 && Math.floor(u / 0.09) % 4 !== 3 ? [250, 250, 250] : [31, 95, 168]) : text([30, 34, 40], [250, 248, 240]);
        case 'logo': return u > 0.15 && u < 1.0 && v > 0.12 && v < 0.95 ? [20, 60, 120] : text([30, 34, 40], [246, 246, 244]);
        default: return text([28, 30, 34], [247, 246, 242]);
    }
}

/**
 * The scene's pixels as { data, width, height } (RGBA). `frame` changes the sensor noise and a tiny hand shake, so the
 * same scene drawn as frame 0, 1, 2 ... is a steady card watched over several looks.
 */
export function renderScene(sc, frame = 0) {
    const { width: w, height: h } = sc;
    const r = rng(sc.noiseSeed * 1000 + frame * 17 + 1);
    const shake = frame ? { x: (r() - 0.5) * 0.6, y: (r() - 0.5) * 0.6 } : { x: 0, y: 0 };
    const data = new Uint8ClampedArray(w * h * 4);
    const Hi = sc.Hinv;
    const glare = sc.card === 'glare' ? { u: 2.4, v: 0.7 } : null;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        // 2 x 2 supersampling softens the card's edges as a lens does
        let acc = [0, 0, 0];
        for (const [sx, sy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
            const px = x + sx - shake.x, py = y + sy - shake.y;
            const d = Hi[6] * px + Hi[7] * py + Hi[8];
            const u = (Hi[0] * px + Hi[1] * py + Hi[2]) / d, v = (Hi[3] * px + Hi[4] * py + Hi[5]) / d;
            let c;
            if (u >= 0 && u < 3.5 && v >= 0 && v < 2) {
                c = cardAt(sc.card === 'glare' ? 'white' : sc.card, u, v);
                if (glare) { const g = Math.max(0, 1 - Math.hypot(u - glare.u, v - glare.v) / 0.6); c = c.map(k => k + (255 - k) * g * 0.9); }
            } else {
                c = backgroundAt(sc.background, px, py, w, h, r);
                // a soft shadow below and right of the card
                const su = u - 0.06, sv = v - 0.08;
                if (su >= 0 && su < 3.56 && sv >= 0 && sv < 2.1) c = c.map(k => k * 0.72);
            }
            acc[0] += c[0] / 4; acc[1] += c[1] / 4; acc[2] += c[2] / 4;
        }
        const o = (y * w + x) * 4, n = (r() + r() + r() - 1.5) * 8;
        data[o] = acc[0] + n; data[o + 1] = acc[1] + n; data[o + 2] = acc[2] + n; data[o + 3] = 255;
    }
    return { data, width: w, height: h };
}

/** The largest distance of found corners from the truth, as a share of the picture's diagonal (Infinity for none). */
export function cornerError(quad, sc) {
    if (!quad || quad.length !== 4) return Infinity;
    const diag = Math.hypot(sc.width, sc.height);
    return Math.max(...quad.map((p, i) => Math.hypot(p.x - sc.corners[i].x, p.y - sc.corners[i].y))) / diag;
}
