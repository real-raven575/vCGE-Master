/**
 * vCard Generator Engine (vCGE)
 * Copyright (c) 2026 raven575, Herd of Helpers (claude) & gemini
 *
 * Repository: https://github.com/real-raven575/vCGE-Master
 * This source code is licensed under the MIT License found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * vCGE-MOD05: does the card's reading make sense as a whole? (pure functions, unit-tested in Node)
 *
 * raven575's phone run, 2026-12-07 ("if it doesn't get the information or it doesn't make sense, then it needs to go
 * back and reread"): a clear staffing-agency card read almost word for word, yet a bullet of its "services" list became
 * the name and another the company, the phone number became a web address, the logo's first letter was lost, the town
 * stayed on the street line and a ZIP digit slipped. Each line was judged on its own. These helpers judge the lines
 * together: a list is a list, the logo is spelled like the web address, the town is split off the street, a ZIP one
 * digit off is put back by the town it belongs to, and the whole reading gets a score the app uses to read again.
 */

// Bullets the reader keeps in front of a list item ("• Light Industrial", "- Direct Hire").
const BULLET = /^\s*[•·●○◦▪■□►▸»*–-]\s*/;
// A list item: one to four words of letters (plus - & / ' .), nothing a contact line has.
const LIST_ITEM = /^[A-Za-z][A-Za-z'&/.-]*(?:\s+[A-Za-z&][A-Za-z'&/.-]*){0,3}$/;
// A list's heading ("SERVICES INCLUDE:", "Specialties:").
const LIST_HEADING = /^[A-Za-z][A-Za-z &'-]{2,40}:$/;
// A column is a list when it has this many items and they make up this share of its lines.
export const LIST_MIN_ITEMS = 3;
export const LIST_SHARE = 0.6;

/** The line without a bullet in front. */
export function stripBullet(text) {
    return String(text || '').replace(BULLET, '').trim();
}

/** Shaped like an item of a printed list: a few words, no digits, no @, no web address. */
export function isListItem(text) {
    const t = stripBullet(text);
    return t.length >= 3 && t.length <= 32 && LIST_ITEM.test(t) && !/\.(?:com|net|org|io|co|us|biz|info|app)\b/i.test(t);
}

/**
 * Indexes of the lines that are a printed list (services, specialties) rather than contact details: a column
 * (MOD04 readingOrder.js `column`) made mostly of list items, or three or more lines with a bullet in front. A list's
 * heading ("SERVICES INCLUDE:") counts with it. `lines` are { text, column? } in card order.
 */
export function findListLines(lines) {
    const out = new Set();
    const items = (group) => group.filter(({ line }) => isListItem(line.text));
    const byColumn = new Map();
    (lines || []).forEach((line, i) => {
        if (line && line.column !== undefined && line.column !== null) {
            if (!byColumn.has(line.column)) byColumn.set(line.column, []);
            byColumn.get(line.column).push({ line, i });
        }
    });
    for (const group of byColumn.values()) {
        const found = items(group);
        if (found.length >= LIST_MIN_ITEMS && found.length >= LIST_SHARE * group.length) {
            found.forEach(({ i }) => out.add(i));
            group.forEach(({ line, i }) => { if (LIST_HEADING.test(String(line.text || '').trim())) out.add(i); });
        }
    }
    const bulleted = (lines || []).map((line, i) => ({ line, i })).filter(({ line }) => line && BULLET.test(String(line.text || '')) && isListItem(line.text));
    if (bulleted.length >= LIST_MIN_ITEMS) bulleted.forEach(({ i }) => out.add(i));
    return out;
}

// Words often set in capitals beside a logo; the reader drops the first letter of a line next to the art.
export const COMPANY_WORDS = Object.freeze([
    'employment', 'professionals', 'professional', 'staffing', 'partners', 'solutions', 'services', 'group', 'consulting',
    'associates', 'technologies', 'technology', 'systems', 'management', 'resources', 'international', 'industries',
    'enterprises', 'realty', 'insurance', 'financial', 'marketing', 'construction', 'logistics', 'agency', 'company',
    'corporation', 'incorporated', 'healthcare', 'dental', 'medical', 'legal', 'properties', 'design', 'studio', 'media'
]);
const COMPANY_WORD_SET = new Set(COMPANY_WORDS);

function sameCase(model, word) {
    if (model === model.toUpperCase()) return word.toUpperCase();
    if (model[0] === model[0].toUpperCase()) return word[0].toUpperCase() + word.slice(1).toLowerCase();
    return word.toLowerCase();
}

/** A company word the reader lost its first letter of ("MPLOYMENT" -> "EMPLOYMENT"), in the line's own case; else as read. */
export function repairCompanyWord(word) {
    const w = String(word || '');
    const lower = w.toLowerCase();
    if (lower.length < 5 || !/^[a-z]+$/.test(lower) || COMPANY_WORD_SET.has(lower)) return w;
    const hit = COMPANY_WORDS.find(c => c.length === lower.length + 1 && c.slice(1) === lower);
    return hit ? sameCase(w, hit) : w;
}

/** Is every word of the line a company word (after repairCompanyWord)? "EMPLOYMENT PROFESSIONALS", "Staffing Partners". */
export function isCompanyWordsLine(text) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    return words.length > 0 && words.length <= 4 && words.every(w => COMPANY_WORD_SET.has(repairCompanyWord(w).toLowerCase()));
}

/**
 * A logo word whose first letters were art the reader could not read, put back from the web or email domain:
 * "Press" on a card at expresspros.com is "Express" (up to three letters in front, only at the domain's start).
 */
export function growFromDomain(word, domain) {
    const w = String(word || ''), dom = String(domain || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const lower = w.toLowerCase();
    if (lower.length < 4 || !/^[a-z]+$/.test(lower) || !dom) return w;
    const at = dom.indexOf(lower);
    if (at < 1 || at > 3 || !/^[a-z]+$/.test(dom.slice(0, at))) return w;
    return sameCase(w, dom.slice(0, at) + lower);
}

/** The line with its logo word grown from the domain and its company words repaired ("Press" -> "Express"). */
export function repairLogoLine(text, domain) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    return words.map((w, i) => repairCompanyWord(i === 0 ? growFromDomain(w, domain) : w)).join(' ');
}

/** Capitals only for an all-capitals line joined to a name in mixed case ("STAFFING PARTNERS" -> "Staffing Partners"). */
export function titleCaseCaps(text) {
    const t = String(text || '');
    return t === t.toUpperCase() ? t.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()) : t;
}

// The street ends at its street word ("Drive") or at its unit ("Suite D"); what follows is the town.
const STREET_END = /^(?:st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|ct|court|way|pl|place|pkwy|parkway|hwy|highway|cir|circle|ter|terrace|trl|trail|sq|square|pike|plaza)\.?,?$/i;
const UNIT_WORD = /^(?:suite|ste|unit|apt|apartment|floor|fl|bldg|building|room|rm)\.?$/i;

/**
 * A street line that also holds the town ("3321 Stadium Drive Suite D Springfield", with "MI 49008" on the next line):
 * { street, city }, or null when no town follows the street. The town is one to three capitalised words.
 */
export function splitTownOffStreet(text) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    if (words.length < 3 || !/^\d/.test(words[0])) return null;
    let end = -1;
    for (let i = 1; i < words.length; i++) {
        if (UNIT_WORD.test(words[i]) && i + 1 < words.length) end = i + 2;
        else if (words[i] === '#' && i + 1 < words.length) end = i + 2;
        else if (/^#\w+$/.test(words[i])) end = i + 1;
        else if (STREET_END.test(words[i]) && end < i + 1) end = i + 1;
    }
    if (end < 2 || end >= words.length) return null;
    const town = words.slice(end);
    if (town.length > 3 || !town.every(w => /^[A-Z][A-Za-z.'-]*$/.test(w))) return null;
    return { street: words.slice(0, end).join(' ').replace(/,$/, ''), city: town.join(' ') };
}

// Digits the reader takes for one another in a ZIP code.
const DIGIT_SLIPS = { 0: '869', 1: '74', 2: '7', 3: '895', 4: '91', 5: '638', 6: '508', 7: '12', 8: '3609', 9: '3480' };

/** Every ZIP code one digit slip away from `zip` (5 digits). */
export function zipSlips(zip) {
    const z = String(zip || '').slice(0, 5);
    if (!/^\d{5}$/.test(z)) return [];
    const out = [];
    for (let i = 0; i < 5; i++) for (const d of DIGIT_SLIPS[z[i]] || '') out.push(z.slice(0, i) + d + z.slice(i + 1));
    return out;
}

/**
 * A ZIP code the card's state does not use, put back when exactly one ZIP a digit slip away belongs to that state and
 * to the town on the card (zipTowns.js table). { zip, fixed }.
 */
export function fixZipByTown(table, { city, state, zip }) {
    const read = String(zip || '');
    if (table == null || !city || !state || !/^\d{5}/.test(read)) return { zip: read, fixed: false };
    const town = String(city).toLowerCase().replace(/[^a-z]/g, '');
    const hits = zipSlips(read).filter(z => {
        const hit = table.lookup(z);
        return hit && hit.state === state && hit.town.toLowerCase().replace(/[^a-z]/g, '') === town;
    });
    return hits.length === 1 ? { zip: hits[0] + read.slice(5), fixed: true } : { zip: read, fixed: false };
}

const PHONE_ROLES = new Set(['phone', 'phoneWork', 'phoneMobile', 'phoneHome', 'phoneFax']);
const WHOLE_PHONE = /(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/;
// Points taken off for each kind of nonsense (out of 100).
export const SENSE_COST = Object.freeze({ noReach: 40, phoneElsewhere: 25, noWho: 20, wordsIgnored: 20, halfAddress: 10 });
// Under this score the app reads the photo again (turned, or snapped to the card) and keeps the reading that makes more sense.
export const SENSE_REREAD_BELOW = 60;

/**
 * How much sense a classified reading ({ text, role }[] from classifyLines) makes as a contact: { score, problems }.
 * score 100 = nothing odd. Problems: noReach (no phone and no email), phoneElsewhere (a whole phone number filed as
 * something else), noWho (no name, no company, no web address or email to name the company), wordsIgnored (most lines
 * of real words left on Ignore), halfAddress (a street with no town line, or the reverse).
 */
export function readingSense(lines) {
    const ls = (lines || []).filter(l => l && String(l.text || '').trim());
    const has = (pred) => ls.some(pred);
    const problems = [];
    if (!has(l => PHONE_ROLES.has(l.role) || l.role === 'email')) problems.push('noReach');
    if (has(l => !PHONE_ROLES.has(l.role) && l.role !== 'address' && l.role !== 'cityStateZip' && WHOLE_PHONE.test(l.text) && !/[A-Za-z]{3,}/.test(l.text.replace(/\b(?:tel|phone|fax|cell|mobile|main|office|direct)\b/ig, '')))) problems.push('phoneElsewhere');
    if (!has(l => l.role === 'name' || l.role === 'organization' || l.role === 'website' || l.role === 'email')) problems.push('noWho');
    const wordy = ls.filter(l => (String(l.text).match(/[A-Za-z]{3,}/g) || []).length >= 2);
    if (wordy.length >= 4 && wordy.filter(l => l.role === 'ignore' || !l.role).length > 0.5 * wordy.length) problems.push('wordsIgnored');
    const street = has(l => l.role === 'street'), town = has(l => l.role === 'cityStateZip');
    if (street !== town && !has(l => l.role === 'address')) problems.push('halfAddress');
    const score = Math.max(0, 100 - problems.reduce((sum, p) => sum + SENSE_COST[p], 0));
    return { score, problems };
}

/** Whether a reading makes too little sense to keep without reading the photo again. */
export function needsReread(lines) {
    return readingSense(lines).score < SENSE_REREAD_BELOW;
}
