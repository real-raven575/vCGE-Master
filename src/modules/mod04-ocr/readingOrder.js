/**
 * vCard Generator Engine (vCGE)
 * Copyright (c) 2026 raven575, Herd of Helpers (claude) & gemini
 *
 * Repository: https://github.com/real-raven575/vCGE-Master
 * This source code is licensed under the MIT License found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * vCGE-MOD04: which way the card's text runs, and the order its lines are read in (pure functions, unit-tested in Node).
 *
 * raven575's phone run, 2026-12-07: a clear staffing-agency card, shot sideways, had to be turned by hand, and its two
 * columns (the contact lines on the left, a bulleted "services" list on the right) came out interleaved row by row,
 * so a list item sat between the logo and the phone number and became the name. The reader now:
 * - sees text running up or down the photo (words taller than they are wide) and reads the photo turned, and
 * - reads a card with two columns one column at a time, left first, marking each line with its column.
 */

// A word counts toward the text's direction when it has at least this many letters or digits (an "I" or "8" is as tall
// as it is wide whichever way it runs).
export const DIRECTION_MIN_CHARS = 3;
// Text runs sideways when at least this share of those words is taller than it is wide.
export const SIDEWAYS_SHARE = 0.5;
// Two columns are side by side when the gap between them is at least this many usual line heights wide...
export const COLUMN_GAP_LINES = 1;
// ...each holds at least this many lines, and they share at least this share of the shorter one's height.
export const COLUMN_MIN_LINES = 2;
export const COLUMN_OVERLAP = 0.5;
// A line wider than this share of the text's whole width spans the columns (a footer address, a banner) and is read in
// its own place, above or below them.
export const SPAN_SHARE = 0.6;

/** Share (0 to 1) of a reading's longer words whose box is taller than it is wide: near 1 when the card lies sideways. */
export function sidewaysShare(data) {
    const words = ((data && data.words) || []).filter(w => w && w.bbox && (String(w.text || '').match(/[A-Za-z0-9]/g) || []).length >= DIRECTION_MIN_CHARS);
    if (!words.length) return 0;
    const tall = words.filter(w => (w.bbox.y1 - w.bbox.y0) > (w.bbox.x1 - w.bbox.x0)).length;
    return tall / words.length;
}

/** Text running up or down the photo: most longer words are taller than wide. */
export function isSideways(data) {
    return sidewaysShare(data) >= SIDEWAYS_SHARE;
}

function median(values) {
    const v = values.filter(n => n > 0).sort((a, b) => a - b);
    return v.length ? v[Math.floor(v.length / 2)] : 0;
}

/**
 * Lines ({ bbox: { x0, y0, x1, y1 }, ... }) in the order people read the card, each with `column` (0 left, 1 right)
 * when the card has two columns side by side; otherwise the lines in the order given, unmarked. Lines that span both
 * columns keep their place above or below them. Lines without a box are kept, after the rest.
 */
export function columnOrder(lines) {
    const all = Array.isArray(lines) ? lines : [];
    const boxed = all.filter(l => l && l.bbox);
    if (boxed.length < COLUMN_MIN_LINES * 2) return all;
    const left = Math.min(...boxed.map(l => l.bbox.x0)), right = Math.max(...boxed.map(l => l.bbox.x1));
    const width = right - left;
    const lineH = median(boxed.map(l => l.bbox.y1 - l.bbox.y0));
    if (width <= 0 || lineH <= 0) return all;
    const spans = (l) => (l.bbox.x1 - l.bbox.x0) > SPAN_SHARE * width;
    const narrow = boxed.filter(l => !spans(l));

    // The widest empty strip across the narrow lines' x ranges is the gutter between the columns.
    const ranges = narrow.map(l => [l.bbox.x0, l.bbox.x1]).sort((a, b) => a[0] - b[0]);
    let reach = -Infinity, gutter = null;
    for (const [x0, x1] of ranges) {
        if (reach > -Infinity && x0 - reach >= COLUMN_GAP_LINES * lineH && (!gutter || x0 - reach > gutter.x1 - gutter.x0)) gutter = { x0: reach, x1: x0 };
        reach = Math.max(reach, x1);
    }
    if (!gutter) return all;
    const cols = [narrow.filter(l => l.bbox.x1 <= gutter.x0), narrow.filter(l => l.bbox.x0 >= gutter.x1)];
    if (cols.some(c => c.length < COLUMN_MIN_LINES)) return all;
    const top = (c) => Math.min(...c.map(l => l.bbox.y0)), bottom = (c) => Math.max(...c.map(l => l.bbox.y1));
    const shared = Math.min(bottom(cols[0]), bottom(cols[1])) - Math.max(top(cols[0]), top(cols[1]));
    const shorter = Math.min(bottom(cols[0]) - top(cols[0]), bottom(cols[1]) - top(cols[1]));
    if (shorter <= 0 || shared < COLUMN_OVERLAP * shorter) return all;

    const byY = (a, b) => a.bbox.y0 - b.bbox.y0;
    const colTop = Math.min(top(cols[0]), top(cols[1]));
    const spanning = boxed.filter(spans);
    const above = spanning.filter(l => l.bbox.y1 <= colTop + lineH / 2).sort(byY);
    const below = spanning.filter(l => !above.includes(l)).sort(byY);
    return [
        ...above,
        ...cols[0].sort(byY).map(l => ({ ...l, column: 0 })),
        ...cols[1].sort(byY).map(l => ({ ...l, column: 1 })),
        ...below,
        ...all.filter(l => !l || !l.bbox)
    ];
}

// Words on one row this many line heights apart belong to different blocks (a logo's word left of a contact line).
export const WIDE_GAP_LINES = 2.5;
// A label word in front of its value keeps its place however far the value sits ("Tel        555...").
const LABEL_WORD = /^(?:[a-z]|tel|telephone|phone|ph|mob|mobile|cell|fax|email|e-mail|mail|web|office|direct|home|work|main)[:.]?$/i;

/**
 * Lines ({ text, words, bbox }) with any row the reader ran across two blocks split at the wide gap: "HUMAN" (a logo
 * word) and "• dane.grams@example.org" printed on the same row came back as one line (raven575's phone run 2026-12-15).
 * Lines without word boxes, and a label word before its value, are kept whole.
 */
export function splitWideGaps(lines) {
    return (Array.isArray(lines) ? lines : []).flatMap(line => {
        const words = (line && line.words || []).filter(w => w && w.bbox && String(w.text || '').trim());
        if (words.length < 2 || !line.bbox) return [line];
        const h = median(words.map(w => w.bbox.y1 - w.bbox.y0)) || (line.bbox.y1 - line.bbox.y0);
        const parts = [[words[0]]];
        for (let i = 1; i < words.length; i++) {
            const gap = words[i].bbox.x0 - words[i - 1].bbox.x1, part = parts[parts.length - 1];
            const label = part.length === 1 && LABEL_WORD.test(String(part[0].text).trim());
            if (gap >= WIDE_GAP_LINES * h && !label) parts.push([words[i]]); else part.push(words[i]);
        }
        if (parts.length === 1) return [line];
        return parts.map(ws => ({
            ...line, words: ws, text: ws.map(w => w.text).join(' '),
            bbox: { x0: Math.min(...ws.map(w => w.bbox.x0)), y0: Math.min(...ws.map(w => w.bbox.y0)), x1: Math.max(...ws.map(w => w.bbox.x1)), y1: Math.max(...ws.map(w => w.bbox.y1)) }
        }));
    });
}
