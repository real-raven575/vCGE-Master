/**
 * MOD04 OCR (🦉 Glyph): the read report (raven575, 22:10 UTC 2026-12-08: "scan with the app, provide the correct details
 * and export the data directly to you"). After a scan is filled and fixed, it compares what the reader and the mapper
 * made of the card (the first review lines) with the lines as the user left them, field by field. Pure: no storage, no
 * network. It leaves the device only through MOD08's share button, when the user presses Send read report.
 *
 * By default it holds no words from the card: each miss is written as its shape (letters A/a, digits 9, marks kept),
 * so "Dana Whitlock" vs "Dana Whitiock" is "Aaaa Aaaaaaaa" vs the same shape, plus how many characters differ. The
 * card's own words go in only when the user ticks "Include the card's words". With `capture` it also carries the photo
 * meter (HQ-0479 m1/m2): the card's size in pixels and dpi, how the photo was made and how long the read took.
 */

// The fields the lab scores (vcge-lab bench/www/setrun.js FIELDS), by MOD05 line role.
export const REPORT_FIELDS = Object.freeze({
    name: ['name'],
    title: ['jobTitle'],
    company: ['organization'],
    phone: ['phone', 'phoneWork', 'phoneMobile', 'phoneHome'],
    fax: ['phoneFax'],
    email: ['email'],
    web: ['website'],
    address: ['street', 'unit', 'cityStateZip', 'address'],
    pronouns: ['pronouns']
});
const FIELD_OF = Object.fromEntries(Object.entries(REPORT_FIELDS).flatMap(([field, roles]) => roles.map(r => [r, field])));

/** The shape of a text with none of its content: letters A/a, digits 9, spaces and marks kept. */
export function shape(text) {
    return String(text || '').replace(/\p{Lu}/gu, 'A').replace(/\p{Ll}/gu, 'a').replace(/\p{Nd}/gu, '9');
}

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
/** Same value the way the lab scores it: phones by digits, email and web without capitals, the rest letter for letter. */
function same(field, a, b) {
    a = norm(a); b = norm(b);
    if (field === 'phone' || field === 'fax') return !!b && a.replace(/\D/g, '') === b.replace(/\D/g, '');
    if (field === 'email' || field === 'web') return a.toLowerCase() === b.toLowerCase();
    return a === b;
}

/** Characters that differ between two texts (edit distance). */
export function charsOff(a, b) {
    a = String(a || ''); b = String(b || '');
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
        const cur = [i];
        for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = cur;
    }
    return prev[b.length];
}

/**
 * The report: for each field the user kept, right (the first reading had it, same value), wrong box (the value was
 * read but put in another field or Ignore), off (right field, N characters off) or missing (not read at all). Also the
 * fields the first reading filled that the user cleared. words: include the card's words (the user's choice).
 */
export function readReport(firstRead, fixed, { words = false, at = new Date().toISOString(), app = '', capture = null } = {}) {
    const first = (firstRead || []).filter(l => norm(l.text)).map(l => ({ text: norm(l.text), field: FIELD_OF[l.role] || 'other', role: l.role || 'ignore' }));
    const kept = (fixed || []).filter(l => norm(l.text) && FIELD_OF[l.role]).map(l => ({ text: norm(l.text), field: FIELD_OF[l.role] }));
    const used = new Set();
    const fields = [];
    for (const k of kept) {
        const pick = (test) => { const i = first.findIndex((l, n) => !used.has(n) && test(l)); if (i >= 0) used.add(i); return i >= 0 ? first[i] : null; };
        let hit = pick(l => l.field === k.field && same(k.field, l.text, k.text));
        let result = 'right';
        if (!hit && (hit = pick(l => same(k.field, l.text, k.text)))) result = 'wrongBox';
        if (!hit) {
            // The closest line in the right field, then anywhere, within half the length: a misread, not a different line.
            const near = (l) => charsOff(l.text.toLowerCase(), k.text.toLowerCase()) <= Math.max(2, Math.floor(k.text.length / 2));
            hit = pick(l => l.field === k.field && near(l));
            result = hit ? 'off' : 'missing';
            if (!hit && (hit = pick(near))) result = 'wrongBoxOff';
        }
        const row = { field: k.field, result };
        if (hit && result !== 'right') {
            row.readAs = hit.role;
            if (result !== 'wrongBox') row.charsOff = charsOff(hit.text, k.text);
            row.shapeRead = shape(hit.text);
        }
        if (result !== 'right') row.shapeFixed = shape(k.text);
        if (words) { row.fixed = k.text; if (hit) row.read = hit.text; }
        fields.push(row);
    }
    const cleared = first.filter((l, n) => !used.has(n) && l.field !== 'other')
        .map(l => ({ field: l.field, shapeRead: shape(l.text), ...(words ? { read: l.text } : {}) }));
    const right = fields.filter(f => f.result === 'right').length;
    return {
        kind: 'vcge-read-report', version: 1, at, app, words: !!words,
        summary: { fields: fields.length, right, allRight: fields.length > 0 && right === fields.length && cleared.length === 0, cleared: cleared.length },
        fields, cleared,
        // How sharp the photo was and how long it took (HQ-0479 m1/m2, MOD03 photoMeter.js): numbers only, no words
        ...(capture && typeof capture === 'object' ? { capture } : {})
    };
}

/** The file name for a report: no name or other words from the card. */
export function reportFileName(at = new Date().toISOString()) {
    return `vcge-read-report-${String(at).slice(0, 19).replace(/[:T]/g, '-')}.json`;
}
