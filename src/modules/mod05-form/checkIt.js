/**
 * vCGE-MOD05: Check it (raven575, 2026-12-01: "list everything that it found ... is this correct, is it not correct ...
 * all on one page so somebody could look through it real quick").
 *
 * Easy mode and Quick Scan land here after the read: every field found, one row each, with ✓ (right) and ✗ (fix it).
 * ✗ opens that row to type in, in place; an emptied row is left off the contact. Rows the reader was unsure about say
 * "Please check". Save to my phone hands the contact to MOD08 (the one hatch); Scan again starts over. The contact lives
 * only in memory, in the card view, as everywhere else; this module keeps nothing of its own and sends nothing on the bus.
 */

const LIST_LABEL = {
    phones: { work: 'Work phone', cell: 'Mobile', mobile: 'Mobile', home: 'Home phone', fax: 'Fax', main: 'Main phone', other: 'Phone' },
    emails: { work: 'Email', home: 'Home email', other: 'Email' },
    websites: { work: 'Website', other: 'Website' }
};
const ONE = [
    ['organization', 'Company'], ['jobTitle', 'Job title'],
    ['street', 'Street'], ['unitNumber', 'Suite or unit'], ['city', 'Town or city'], ['state', 'State'], ['zip', 'ZIP code'], ['notes', 'Notes']
];
const NAME_PARTS = ['namePrefix', 'firstName', 'middleName', 'lastName', 'nameSuffix'];

const clean = (v) => String(v || '').trim();
const squash = (v) => clean(v).toLowerCase().replace(/[^a-z0-9@]/g, '');

/** The full name as people read it. */
export function fullName(c) {
    return NAME_PARTS.map(k => clean(c[k])).filter(Boolean).join(' ');
}

/** "Ana María Ruiz" -> first "Ana María", last "Ruiz": a name typed on Check it, as the phone will show it. */
export function splitName(text) {
    const words = clean(text).split(/\s+/).filter(Boolean);
    if (words.length < 2) return { firstName: words[0] || '', lastName: '' };
    return { firstName: words.slice(0, -1).join(' '), lastName: words[words.length - 1] };
}

/** True when a read line the reader was unsure about holds this value (same letters and digits, any punctuation). */
export function unsureOf(value, lines = []) {
    const v = squash(value);
    if (v.length < 2) return false;
    return lines.some(l => l && (l.unsure || l.low || l.check) && squash(l.text).includes(v));
}

/**
 * The rows Check it shows, in the order people read a card: name, company, title, phones, emails, websites, address.
 * Only fields that hold something. Each row: { key, label, value, unsure } where key names the field ('name',
 * 'organization', 'phones.0', ...).
 */
export function checkRows(contact = {}, lines = []) {
    const c = contact || {};
    const rows = [];
    const add = (key, label, value) => { if (clean(value)) rows.push({ key, label, value: clean(value), unsure: unsureOf(value, lines) }); };
    add('name', 'Name', fullName(c));
    ONE.slice(0, 2).forEach(([k, label]) => add(k, label, c[k]));
    ['phones', 'emails', 'websites'].forEach(list => (Array.isArray(c[list]) ? c[list] : []).forEach((e, i) => {
        if (e) add(`${list}.${i}`, LIST_LABEL[list][clean(e.type).toLowerCase()] || LIST_LABEL[list].other, e.value);
    }));
    ONE.slice(2).forEach(([k, label]) => add(k, label, c[k]));
    return rows;
}

/** The contact with one row changed (an empty value takes that field off). Returns a new contact. */
export function applyRow(contact, key, value) {
    const c = { ...contact };
    const v = clean(value);
    if (key === 'name') {
        NAME_PARTS.forEach(k => { c[k] = ''; });
        Object.assign(c, splitName(v));
        return c;
    }
    const [list, at] = key.split('.');
    if (at !== undefined) {
        const items = (Array.isArray(c[list]) ? c[list] : []).map(e => ({ ...e }));
        const i = Number(at);
        if (items[i]) { if (v) items[i].value = v; else items.splice(i, 1); }
        c[list] = items;
        return c;
    }
    c[key] = v;
    return c;
}

// ---- The page --------------------------------------------------------------------------------------------------

let ui = null;

/**
 * Wires the Check it sheet (index.html #checkItSheet).
 * @param {{ getContact: () => object, setContact: (c: object) => void, onSave: () => void, onAgain: () => void, onClose: () => void }} hooks
 */
export function initCheckIt(hooks) {
    const $ = (id) => document.getElementById(id);
    ui = { hooks, lines: [], sheet: $('checkItSheet'), list: $('checkItList') };
    $('checkItSaveBtn')?.addEventListener('click', () => { commitOpenEdits(); closeCheckIt(); hooks.onSave(); });
    $('checkItAgainBtn')?.addEventListener('click', () => { closeCheckIt(); hooks.onAgain(); });
    $('checkItCloseBtn')?.addEventListener('click', () => { commitOpenEdits(); closeCheckIt(); hooks.onClose(); });
}

/** True while Check it is open. */
export function checkItOpen() {
    return !!ui && !!ui.sheet && !ui.sheet.classList.contains('hidden');
}

/** Opens Check it with the contact in the card view; lines = the read lines (for "Please check"). */
export function openCheckIt(lines = []) {
    if (!ui) return;
    ui.lines = lines;
    render();
    ui.sheet.classList.remove('hidden');
    // The page opens at its top (the title and the first rows), with Save ready for the keyboard
    const panel = ui.sheet.querySelector('.vcge-sheet-panel');
    if (panel) panel.scrollTop = 0;
    document.getElementById('checkItSaveBtn')?.focus({ preventScroll: true });
}

export function closeCheckIt() {
    if (ui && ui.sheet) ui.sheet.classList.add('hidden');
}

function commitOpenEdits() {
    ui?.list?.querySelectorAll('input[data-key]').forEach(input => save(input.dataset.key, input.value, false));
}

function save(key, value, redraw = true) {
    ui.hooks.setContact(applyRow(ui.hooks.getContact(), key, value));
    if (redraw) render();
}

function el(tag, props = {}, ...kids) {
    const n = Object.assign(document.createElement(tag), props);
    kids.flat().forEach(k => n.append(k));
    return n;
}

function render() {
    const rows = checkRows(ui.hooks.getContact(), ui.lines);
    ui.list.replaceChildren(...rows.map(row => {
        const li = el('li', { className: 'check-it-row' + (row.unsure ? ' is-unsure' : '') });
        li.dataset.key = row.key;
        const text = el('div', { className: 'check-it-text' },
            el('small', { className: 'check-it-label' }, row.label, row.unsure ? el('span', { className: 'check-it-flag' }, 'Please check') : ''),
            el('span', { className: 'check-it-value' }, row.value));
        const ok = el('button', { type: 'button', className: 'check-it-ok', textContent: '✓' });
        ok.setAttribute('aria-label', `${row.label} is right`);
        ok.setAttribute('aria-pressed', 'false');
        ok.addEventListener('click', () => { li.classList.add('is-ok'); ok.setAttribute('aria-pressed', 'true'); });
        const fix = el('button', { type: 'button', className: 'check-it-fix', textContent: '✗' });
        fix.setAttribute('aria-label', `Fix ${row.label}`);
        fix.addEventListener('click', () => editRow(li, row));
        li.append(text, el('div', { className: 'check-it-buttons' }, ok, fix));
        return li;
    }));
    if (!rows.length) ui.list.append(el('li', { className: 'check-it-empty' }, 'Nothing was read. Tap Scan again.'));
}

function editRow(li, row) {
    const input = el('input', { type: row.key.startsWith('emails') ? 'email' : row.key.startsWith('phones') ? 'tel' : 'text', value: row.value, className: 'check-it-input' });
    input.dataset.key = row.key;
    input.setAttribute('aria-label', row.label);
    const done = el('button', { type: 'button', className: 'vcge-btn vcge-btn-primary check-it-done', textContent: 'Done' });
    const finish = () => save(row.key, input.value);
    done.addEventListener('click', finish);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finish(); } });
    li.classList.add('is-editing');
    li.replaceChildren(el('label', { className: 'check-it-label' }, row.label), el('div', { className: 'check-it-editrow' }, input, done));
    input.focus();
    input.select?.();
}
