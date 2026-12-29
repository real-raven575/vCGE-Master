/**
 * vCard Generator Engine (vCGE)
 * Copyright (c) 2026 raven575, Herd of Helpers (claude) & gemini
 *
 * Repository: https://github.com/real-raven575/vCGE-Master
 * This source code is licensed under the MIT License found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * vCGE-MOD05: Contact Form & Auto-Mapper
 * Scope: Regex heuristics, OCR text parsing, field mapping, and international phone formatting.
 */

import { NAME_PREFIXES, NAME_SUFFIXES, REGIONS, DEFAULT_COUNTRY, SOCIAL_HOSTS, splitStreetUnit, websiteTypeFor, socialProfileUrl } from '../../share/contactOptions.js';
import { wordSwaps, guessesFor } from '../mod04-ocr/guesses.js';
import { fixTown } from './zipTowns.js';
import { isCommonFirstName } from './firstNames.js';
import { findListLines, stripBullet, repairLogoLine, isCompanyWordsLine, repairCompanyWord, titleCaseCaps, splitTownOffStreet, fixZipByTown } from './cardSense.js';

export class ContactFormMapper {
    constructor() {
        this.zipTowns = null;   // the ZIP code -> town table (zipTowns.js parseZipTowns), once setZipTowns has it
        this.countryFormats = {
            'United States': 'US',
            'Canada': 'US',
            'United Kingdom': 'UK',
            'Germany': 'DE',
            'France': 'FR',
            'Japan': 'JP',
            'Australia': 'AU',
            'India': 'IN',
            'Brazil': 'BR',
            'Mexico': 'MX'
        };
        // How US and Canadian numbers are written (the Fields card's phone style; memory only, never saved).
        this.phoneStyle = { ...DEFAULT_PHONE_STYLE };
    }

    /**
     * Maps raw OCR text from a business card to contact fields (canonical names from share/cardSchema.js CONTACT_FIELDS).
     * Same as buildFields(classifyLines(rawText)).fields: the review screen uses those two steps directly.
     * @param {string} rawText - Raw text extracted from OCR.
     * @returns {Object} Mapped contact fields.
     */
    parseOCRText(rawText) {
        return this.buildFields(this.classifyLines(rawText)).fields;
    }

    /** Hands over the ZIP code -> town table (zipTowns.js parseZipTowns); until then towns are kept as read. */
    setZipTowns(table) {
        this.zipTowns = table || null;
    }

    /**
     * Step 1: decides what each OCR line is (one of LINE_ROLES) by context clues instead of "first rule that matches
     * wins": line labels (E, T, M, W, Fax...), email and web-address shapes that survive common OCR slips, street words,
     * City/State/ZIP, job-title vocabulary, company suffixes, and cross-checks between lines (name vs. email username,
     * company vs. email/web domain).
     * An icon found in front of a line (MOD04 iconDetector) is one more clue: a phone, mobile, fax or home icon acts as
     * that label, an envelope or globe marks the email or web line, a pin or building the address, a social logo the
     * profile (even a bare "@handle"). A label written in the text wins over the icon, and so does the text's own shape.
     * The OCR's close second guesses for a letter (MOD04 `alts`) settle what the photo alone can't, such as a capital I
     * and a lowercase l drawn as the same bar (see applySecondGuesses).
     * @param {string|{ text: string, icon?: string, alts?: { at: number, chars: string[] }[] }[]} input - Raw OCR text,
     *        or OCR lines with their icons and second guesses.
     * @returns {{ text: string, role: string, icon: string|null }[]} One entry per non-empty line, in card order.
     */
    classifyLines(input) {
        const raw = rejoinSplitLines(Array.isArray(input) ? input : String(input || '').split('\n').map(text => ({ text, icon: null })));
        const lines = raw
            .map(l => {
                const read = applySecondGuesses(String(l.text || ''), l.alts);
                // (the words the reader nearly read otherwise, for the review's guess buttons: MOD04 guesses.js)
                return { text: read.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim(), icon: l.icon || null, unsure: Array.isArray(l.unsure) && l.unsure.length > 0, low: l.lowConfidence === true, swaps: wordSwaps(read, l.alts), size: typeof l.size === 'number' ? l.size : null, column: typeof l.column === 'number' ? l.column : undefined };
            })
            .filter(l => l.text.length > 0)
            .map(({ text, icon, unsure, low, swaps, size, column }) => {
                const parsed = splitLabel(text);
                return { text, icon, unsure, low, swaps, size, column, ...parsed, label: parsed.label || ICON_LABEL[icon] || null, role: null };
            });
        const free = (line) => line.role === null;

        // Pronouns ("he/him/his", "Pronouns: she/her", "Dana Lee (they/them)": raven575's phone run 2026-12-15): a line
        // of only pronouns is Pronouns; pronouns in brackets at the end of a line are split off onto a line of their own.
        for (let i = 0; i < lines.length; i++) {
            const tail = lines[i].text.match(PRONOUNS_TAIL);
            if (tail && !PRONOUNS_LINE.test(lines[i].text)) {
                const rest = lines[i].text.slice(0, tail.index).trim();
                Object.assign(lines[i], { text: rest, ...splitLabel(rest) });
                lines.splice(i + 1, 0, { ...lines[i], text: tail[1], body: tail[1], label: null, icon: null, role: 'pronouns' });
                i++;
            } else if (PRONOUNS_LINE.test(lines[i].text)) Object.assign(lines[i], { role: 'pronouns', icon: null });
        }

        // A printed list ("SERVICES INCLUDE: • Light Industrial • Office Services ...") is kept in Notes, never taken for
        // the name or the company (raven575's phone run, 2026-12-07: "Light Industrial" was the name, "Office Services"
        // the company). Its bullets were read as icons, so its lines lose their icons too (cardSense.js findListLines).
        findListLines(lines).forEach(i => {
            const t = stripBullet(lines[i].text);
            Object.assign(lines[i], { role: 'notes', text: t, body: t, icon: null, label: null, listItem: true });
        });

        // Label words printed on a line of their own ("MAIN", "MOBILE", "EMAIL" over or beside the details: raven575's
        // Play 695 run, 2026-11-24, MAIN phone came out as Fax). The reader often reads the label column apart from the
        // values, so the phone labels go, in card order, to the phone lines that have no written label of their own,
        // and win over an icon. The label lines themselves are dropped.
        const loneLabels = lines.filter(l => LONE_LABEL.test(l.text));
        if (loneLabels.length) {
            const phoneLabels = loneLabels.map(l => loneLabelKind(l.text)).filter(k => PHONE_ROLE[k]);
            lines.forEach(l => {
                if (LONE_LABEL.test(l.text) || splitLabel(l.text).label || !findPhones(l.text).length) return;
                if (phoneLabels.length) l.label = phoneLabels.shift();
            });
            loneLabels.forEach(l => { l.role = 'ignore'; l.lone = true; });
        }

        // Emails (labels E/Email, or anything with an @ or an OCR look-alike of it); the first one feeds the name check
        let email = '';
        for (const line of lines) {
            const found = findEmail(line.label === 'email' ? line.body : line.text);
            if (found) { line.role = 'email'; email = email || found; }
        }

        // Web addresses (label W/Web, or a domain with a known ending; www/http not required); the first non-social one
        // feeds the company check
        let website = '';
        for (const line of lines) {
            if (!free(line)) continue;
            if (line.label === 'web') line.body = joinWebPath(line.body);
            const found = findWebsite(line.body, line.label === 'web' || SOCIAL_HOSTS[line.icon] !== undefined, line.label === 'web');
            if (found) { line.role = 'website'; if (!website && !websiteTypeFor(found)) website = found; }
            // A bare handle next to a social logo ("@studiocraft", "in/janedoe") is that profile.
            else if (SOCIAL_HOSTS[line.icon] && socialProfileUrl(line.icon, line.body)) line.role = 'website';
            // A handle on its own line ("@studiocraft"), no logo beside it, is still the card's social profile.
            else if (BARE_HANDLE.test(line.text)) line.role = 'website';
            // The same handle with its @ misread ("©jane__doe", "(@jane__doe", "@ jane__doe": real cards 12-08).
            else if (/^(?:[©®]|\(@|@\s)/.test(line.text) && BARE_HANDLE.test(repairHandle(line.text))) { line.text = line.body = repairHandle(line.text); line.role = 'website'; }
        }
        // No email, but a "web address" that is the card's web address with a user name stuck on: its @ was read as a letter.
        if (!email) {
            const hosts = lines.filter(l => l.role === 'website').map(l => findWebsite(l.body, false).replace(/^www\./i, '').split('/')[0]).filter(Boolean);
            for (const line of lines) {
                if (line.role !== 'website') continue;
                const token = findWebsite(line.body, false);
                const ask = hosts.map(h => token !== h && runOnEmailAsk(token, h)).find(Boolean);
                if (!ask) continue;
                Object.assign(line, { role: 'email', text: ask.email, body: ask.email, label: null, atAsk: ask });
                email = ask.email;
                if (website === token) website = hosts.find(h => h !== token) || '';
                break;
            }
        }

        // Phones: one labelled number gets its type as the role (shown in the review picker); unlabelled numbers and
        // lines with several numbers stay 'phone' and buildFields sorts them (work first, then mobile).
        lines.forEach(line => {
            if (!free(line)) return;
            const phones = findPhones(line.body);
            if (!phones.length) return;
            const kind = phones.length === 1 ? phones[0].label || line.label : null;
            line.role = PHONE_ROLE[kind] || 'phone';
        });
        // A phone number with a digit too few or too many ("616-555-014") is kept as a phone and asked about, not lost
        // to Ignore: written after a phone label, or in the 3-3-n shape of one (Team 9to5's phone checker, HQ-0427).
        lines.forEach(line => {
            if (!free(line)) return;
            const ask = phoneDigitCountAsk(line.body, !!PHONE_ROLE[line.label]);
            if (!ask) return;
            line.role = PHONE_ROLE[line.label] || 'phoneWork';
            line.check = ask;
        });

        // Address: City, ST ZIP (comma optional, state as code or full name, OCR slips repaired); street above it
        for (let i = 0; i < lines.length; i++) {
            if (!free(lines[i])) continue;
            // "MI 49008" on its own, the town left at the end of the street line above ("3321 Stadium Drive Suite D
            // Springfield"): the town moves down to make "Springfield, MI 49008" (raven575's phone run, 2026-12-07).
            const bare = lines[i].text.match(/^([A-Za-z][A-Za-z\\|1!0]\.?)[,\s]+([\dOo]{5}(?:-\d{4})?)$/);
            if (bare && normaliseState(bare[1])) {
                for (let j = i - 1; j >= Math.max(0, i - 2); j--) {
                    if (!free(lines[j])) continue;
                    const split = splitTownOffStreet(lines[j].text);
                    if (!split) continue;
                    lines[j].text = lines[j].body = split.street;
                    lines[i].text = lines[i].body = `${split.city}, ${normaliseState(bare[1])} ${bare[2]}`;
                    break;
                }
            }
            const csz = findAddressLine(lines[i].text);
            if (!csz) continue;
            if (csz.street) { lines[i].role = 'address'; break; }
            lines[i].role = 'cityStateZip';
            // street is the nearest free line above that starts with a number (plus a "Suite ..." line between them)
            for (let j = i - 1; j >= Math.max(0, i - 2); j--) {
                if (!free(lines[j])) continue;
                if (isUnitLine(lines[j].text) && j - 1 >= 0 && free(lines[j - 1]) && isStreet(lines[j - 1], true)) {
                    lines[j].role = 'unit'; lines[j - 1].role = 'street'; break;
                }
                if (isStreet(lines[j], true)) { lines[j].role = 'street'; break; }
            }
            break;
        }
        if (!lines.some(l => l.role === 'street' || l.role === 'address')) {
            const street = lines.find(l => free(l) && isStreet(l, l.icon === 'address'));
            if (street) street.role = 'street';
        }
        if (!lines.some(l => l.role === 'cityStateZip' || l.role === 'address')) {
            const zipLine = lines.find(l => free(l) && /^\d{5}(?:-\d{4})?$/.test(l.text));
            if (zipLine) zipLine.role = 'cityStateZip';
        }

        // Name: 2-3 capitalised words; strongest clue is a match with the email username
        const local = (email.split('@')[0] || '').toLowerCase().replace(/[^a-z]/g, '');
        const domain = companyDomain(website, email).name;
        const candidates = [];
        lines.forEach((line, index) => {
            if (!free(line)) return;
            // OCR debris after a name ("Jane Doe;", "Jane Doe a Bc") hid it from the name check, and the company step
            // took the line (Card Inbox, 2026-11-19): the leading words are the name. A company line is kept out by its
            // suffix or title words (below), not by the domain: a personal domain ("janedoe.com") matches the name too.
            // Marks the reader picked up at a line's edges ("{ Jane Doe |", "! Jane Doe &": real cards 12-08, every angle
            // of one card lost its name to them) come off first.
            const edged = edgeMarks(line.text);
            const trimmed = isNameShaped(line.text) ? '' : edged !== line.text && isNameShaped(edged) ? edged : trimNameDebris(edged);
            if (!trimmed && !isNameShaped(line.text)) return;
            const core = splitNameAffixes(trimmed || line.text).core;
            const words = core.split(' ');
            // Lower on the card is a weaker clue, but never so weak that a name low on a busy card can't win (12-08: Trevone).
            let score = 1 - Math.min(index, 8) * 0.05;
            if (local) {
                const first = words[0].toLowerCase().replace(/[^a-z]/g, ''), last = words[words.length - 1].toLowerCase().replace(/[^a-z]/g, '');
                if ((last.length > 1 && local.includes(last)) || (first.length > 2 && local.includes(first))) score += 3;
                else if (local === (first[0] || '') + last || local === first + (last[0] || '')) score += 3;
            }
            if (titleLike(core) || TAGLINE_START.test(core) || COMPANY_SUFFIX.test(core)) score -= 3;
            // An all-capitals line is a name less often than a printed "Jane Doe" (company names and titles are set in capitals too).
            if (!/[a-z]/.test(core)) score -= 0.5;
            if (trimmed && (titleLike(line.text) || COMPANY_SUFFIX.test(line.text))) score -= 3;
            // Words dropped as debris make the line a weaker name; a trailing mark alone ("Jane Doe;") does not.
            if (trimmed && trimmed.split(' ').length < line.text.split(' ').length) score -= 0.5;
            // How big it is printed (HQ-0427, the Herd's ideas for Glyph): a name is usually set larger than the lines
            // around it. A clue, never a rule: the email username (+3) and the title and company words still decide.
            score += nameSizeBonus(line.size);
            // A common first name in front is one clue more (firstNames.js, HQ-0427); smaller than the email match.
            if (words.length > 1 && isCommonFirstName(words[0])) score += FIRST_NAME_BONUS;
            candidates.push({ line, index, score, trimmed, ofDomain: !!domain && domainMatches(line.text, domain) });
        });
        // A name-shaped line that spells the web or email domain ("Brightpath Tech", brightpathtech.com) is the company
        // when another line could be the name (Card Inbox, 2026-11-19: it beat "Jane Doe;" to the name). On its own it
        // may be a personal domain ("janedoe.com"), so it keeps its score then.
        if (candidates.some(c => !c.ofDomain)) candidates.forEach(c => { if (c.ofDomain) c.score -= 2; });
        // "Lucas Moreau Photo" over "Lucas Moreau": the line that is another candidate plus more words is the company.
        const core = (c) => (c.trimmed || c.line.text).toLowerCase();
        candidates.forEach(c => { if (candidates.some(o => o !== c && core(c).startsWith(core(o) + ' '))) c.score -= 2; });
        const best = candidates.reduce((a, c) => (!a || c.score > a.score ? c : a), null);
        if (best && best.score > 0) { best.line.role = 'name'; if (best.trimmed) best.line.text = best.trimmed; if (best.line.unsure || best.line.low) best.line.text = surnameFromEmail(best.line.text, local); }

        // Job title: title vocabulary, preferring the line next to the name; taglines ("Your ...") are not titles
        let title = null;
        lines.forEach((line, index) => {
            // A phrase in quotes is a slogan, whatever words it holds ("Your Technology Advisor").
            if (!free(line) || !titleLike(line.text) || /[@\d]/.test(line.text) || isQuoted(line.text)) return;
            let score = 2;
            if (best && best.score > 0 && Math.abs(index - best.index) === 1) score += 2;
            // A title sits under the name more often than over it: "Technician" under the name beats a slogan above it
            // whose "Your" the reader slipped on (raven575's first phone run of 0.8, 2026-11-03).
            if (best && best.score > 0 && index === best.index + 1) score += 1;
            if (TAGLINE_START.test(line.text)) score -= 3;
            // "Owner & General Manager" over a slogan's last word "Advisor" when the name was not found to choose by.
            score += 0.25 * Math.min(2, titleTermCount(fixTitleSpelling(line.text)) - 1);
            if (!title || score > title.score) title = { line, score };
        });
        if (title && title.score > 0) { title.line.role = 'jobTitle'; title.line.text = fixTitleSpelling(dropStrayLetter(title.line.text)); }

        // A company name stacked one word to a line beside the logo ("HUMAN" / "RIGHTS" / "CAMPAIGN" at hrc.org:
        // raven575's phone run 2026-12-15) is one line when its words, in order, spell the web or email domain.
        if (domain) joinStackedWords(lines, domain, free);

        // Company: suffixes (Inc, LLC...) or a match with the web/email domain. Without a convincing line, buildFields
        // derives the company from the domain; a weak line is used only when there is no domain either.
        let org = null;
        lines.forEach(line => {
            if (!free(line) || /[@]/.test(line.text) || isQuoted(line.text) || OCCASION.test(line.text)) return;
            // A logo word whose first letters were art ("Press" on a card at expresspros.com) is spelled as the domain has it.
            if (domain && isWordy(line.text) && !domainMatches(line.text, domain)) {
                const grown = repairLogoLine(line.text, domain);
                if (grown !== line.text && domainMatches(grown, domain)) line.text = line.body = grown;
            }
            // OCR marks in a logo-set name ("Acme\Works'", "Acme*") fail the word check; without them the line is
            // used when it matches the domain, or (no domain to check) when only one or two marks were dropped.
            let clean = '';
            if (!isWordy(line.text)) {
                clean = stripMarks(line.text);
                const marks = line.text.replace(/\s/g, '').length - clean.replace(/\s/g, '').length;
                if (!isWordy(clean) || !(domain ? domainMatches(clean, domain) : marks <= 2)) return;
            }
            // A slogan ("Your Technology Advisor") is not the company, whatever words it contains.
            if (SLOGAN_START.test(line.text) && !(domain && domainMatches(line.text, domain))) return;
            let score = 1;
            if (COMPANY_SUFFIX.test(line.text)) score += 3;
            if (domain && domainMatches(line.text, domain)) score += 4;
            if (TAGLINE_START.test(line.text)) score -= 3;
            if (!org || score > org.score) org = { line, score, clean };
        });
        if (org && (org.score >= 2 || (!domain && org.score > 0))) {
            org.line.role = 'organization';
            if (org.clean) org.line.text = trimToDomain(org.clean, domain);
            // The words set under the logo ("EMPLOYMENT PROFESSIONALS", "Staffing Partners") are part of the company's
            // name: the next line, when it is only such words, joins it (its first letter put back if the reader lost it).
            const at = lines.indexOf(org.line), next = lines[at + 1];
            if (domain && domainMatches(org.line.text, domain) && next && free(next) && next.column === org.line.column && isCompanyWordsLine(next.text)) {
                const words = next.text.split(' ').map(repairCompanyWord).join(' ');
                org.line.text = `${org.line.text} ${/[a-z]/.test(org.line.text) ? titleCaseCaps(words) : words}`;
                next.role = 'ignore'; next.lone = true;
            }
        }

        // No line convincing as the company, but the card has a company web or email domain: the company's own line is
        // often read right and still dropped, because its name is not the domain and has no Inc or LLC (real cards 12-08:
        // 7 of 16). The line printed largest of the plain word lines left (or, with no sizes, the first of them) is
        // offered, marked to check. Cards without a company domain get nothing (Bird photo has no company: raven575).
        if (domain && !lines.some(l => l.role === 'organization')) {
            const sizes = lines.map(l => l.size).filter(n => typeof n === 'number').sort((a, b) => a - b);
            const median = sizes.length ? sizes[Math.floor(sizes.length / 2)] : null;
            const pick = lines.map((line, index) => ({ line, index })).filter(({ line }) => {
                const words = line.text.split(' ');
                return free(line) && isWordy(line.text) && words.length <= 4 && !/[@\d]/.test(line.text) && !titleLike(line.text)
                    && !isQuoted(line.text) && !NOT_A_COMPANY.test(line.text) && !TAGLINE_START.test(line.text) && !SLOGAN_START.test(line.text) && !OCCASION.test(line.text)
                    && words.every(w => /^[A-Z&]/.test(w) || /^(?:of|and|the|for|&)$/i.test(w));
            }).map(c => ({ ...c, score: median && typeof c.line.size === 'number' ? c.line.size / median : 1 - c.index * 0.01 }))
                .sort((a, b) => b.score - a.score)[0];
            if (pick && (!median || typeof pick.line.size !== 'number' || pick.line.size >= median)) {
                pick.line.role = 'organization';
                pick.line.check = 'Is this the company? It did not match the web or email address.';
            }
        }

        // The card's slogan ("Your Technology Advisor") or a phrase in quotes is kept in Notes, not ignored (raven575,
        // 2026-10-17). Only lines no other step claimed.
        // So do the words for an occasion next to the logo ("20th Anniversary", "Since 1998").
        lines.forEach(line => { if (free(line) && (isTagline(line.text) || OCCASION.test(line.text))) { line.role = 'notes'; line.text = repairYour(line.text); line.body = repairYour(line.body); } });

        // A lone capital the reader picked up in front of the city line ("T Portage, MI 49024", raven575's phone run,
        // 2026-11-20) is dropped like a logo letter in front of a name, before the town is looked up.
        lines.forEach(l => { if (l.role === 'cityStateZip') { l.text = dropStrayLetter(l.text); if (l.body) l.body = dropStrayLetter(l.body); } });

        // A web path ending in the card's own state code, its I read as a bar ("Kalamazoom\" on a Michigan card), ends
        // in that code ("KalamazooMI"), also when the OCR put a space before it ("Kalamazoo Ml").
        const place = lines.map(l => (l.role === 'cityStateZip' || l.role === 'address') && { line: l, ...findAddressLine(l.text) }).find(a => a && a.state) || {};
        const state = place.state;
        if (state) lines.forEach(l => { if (l.role === 'website') l.body = endWithStateCode(l.body, state); });

        // The town as the ZIP code knows it: a town a letter or two off ("Potage" for "Portage", raven575's iPad run
        // 2026-11-20) takes the ZIP's own spelling, and the review box says so (zipTowns.js; the table loads after start).
        // A ZIP code one digit off, its state and town read right ("Springfield, MI 43008" for 49008: raven575's phone
        // run, 2026-12-07): the ZIP the town and state agree on, and the review box says so.
        if (place.line && place.country === DEFAULT_COUNTRY && this.zipTowns && !zipFitsState(place.zip, state)) {
            const z = fixZipByTown(this.zipTowns, place);
            if (z.fixed) {
                const swap = (t) => String(t || '').replace(place.zip, z.zip);
                place.line.text = swap(place.line.text);
                if (place.line.body) place.line.body = swap(place.line.body);
                place.line.zipFixed = `ZIP read as ${place.zip}; ${z.zip} is the ${place.city}, ${state} ZIP code. Please check it.`;
                place.zip = z.zip;
            }
        }
        if (place.line && place.country === DEFAULT_COUNTRY && this.zipTowns) {
            const { town, fixed } = fixTown(this.zipTowns, place);
            if (fixed) {
                const swap = (t) => String(t || '').replace(place.city, town);
                place.line.text = swap(place.line.text);
                if (place.line.body) place.line.body = swap(place.line.body);
                place.line.check = `Town spelled as ZIP ${place.zip} has it: ${town} (read as "${place.city}"). Please check it.`;
                place.city = town;
            }
        }

        // Lines to check before filling (shown under the line in the review box): a ZIP code the card's state doesn't use,
        // and lines with words the OCR was unsure of (MOD04 `unsure`). Phone numbers are checked by their own shape.
        if (place.line && place.country === DEFAULT_COUNTRY && !zipFitsState(place.zip, state)) {
            place.line.check = `${place.zip} is not a ${REGION_NAME[state] || state} ZIP code. Please check it.`;
        } else if (place.line && place.line.zipFixed && !place.line.check) place.line.check = place.line.zipFixed;
        // A reading the reader was unsure of as a whole (MOD04 `lowConfidence`) has its lines checked, phone numbers too,
        // except a line the reader was sure of whose shape proves it (a whole phone number, an email or web address with a
        // known ending, a City/State/ZIP that fits): raven575's Play 695 run, 2026-11-24, "the things that it got right,
        // it wasn't sure that it got right", with nearly every line flagged.
        lines.forEach(l => {
            if (!l.check && l.low && !(provenByShape(l) && !l.unsure)) l.check = LOW_CONFIDENCE_NOTE;
            if (!l.check && l.unsure && l.role && !PHONE_ROLES.has(l.role) && l.role !== 'phone') l.check = 'The reader was not sure of some letters here. Please check them.';
        });

        // The review box shows the value that will be filled: no line label ("E", "T", "w"...), the label having set the
        // role, and email and web addresses with their OCR slips repaired. Lines with several numbers keep their labels.
        // An email domain one or two OCR slips away from the web address takes the web address's spelling.
        const site = repairCapitalIT((lines.map(l => l.role === 'website' && reviewText(l)).find(w => w && !websiteTypeFor(w))) || '');
        // No web address on the card, but a company email: its domain is offered as the website, marked to check
        // (raven575's Android test, 2026-11-16, item 8; real cards 12-08: 12 of 20 web addresses were never found).
        if (!lines.some(l => l.role === 'website')) {
            const mail = lines.find(l => l.role === 'email');
            const host = mail ? (findEmail(reviewText(mail)) || '').split('@')[1] || '' : '';
            if (companyDomain('', `x@${host}`).name) {
                lines.push({ text: host.toLowerCase(), body: host.toLowerCase(), label: null, icon: null, role: 'website', fromEmail: true,
                    check: 'Taken from the email address. Please check it is the website.' });
            }
        }
        // A line the reader was unsure of also offers two or three guesses from the letters it nearly read (step 3).
        return lines.map(line => {
            const read = line.role === 'email' ? matchEmailToWebsite(reviewText(line), site, true) : reviewText(line);
            const text = IT_ROLES.has(line.role) ? repairCapitalIT(read) : read;
            // The card checks itself (raven575, 2026-11-23): a letter that reads better as an i, or an email domain that
            // differs from the web address, is asked about, with the other spelling as a one-tap guess. "Looks right" keeps it.
            const ask = line.atAsk || line.check ? line.atAsk || null : line.role === 'email' || line.role === 'website' ? (lookalikeAsk(text) || commonDomainAsk(text) || (line.role === 'email' && domainMismatchAsk(text, site)))
                : line.role === 'organization' ? companyMismatchAsk(text, site, (lines.find(l => l.role === 'email') || {}).text) : null;
            if (ask) line.check = ask.check;
            const read2 = ask ? ask.guesses : line.check && line.unsure ? guessesFor(text, line.swaps) : [];
            // An unsure name line also offers the name its email spells ("jane.doe@" is "Jane Doe"; History, HQ-0427).
            const fromMail = line.role === 'name' && (line.unsure || line.low) ? nameFromEmail(text, (lines.find(l => l.role === 'email') || {}).text) : null;
            const guesses = fromMail ? [fromMail, ...read2.filter(g => g !== fromMail)].slice(0, 3) : read2;
            return { text, role: line.role || 'ignore', icon: line.icon, ...(line.check ? { check: line.check } : {}), ...(guesses.length ? { guesses } : {}) };
        // Scraps left on Ignore (3 letters or digits at most: "ne", "J y", "oF", "3") are wood grain, a logo's edge or
        // a split the joins above did not take; they are not listed (build 562 phone run: about 15 of them on a wood table).
        }).filter((l, i) => l.role !== 'ignore' || !(isScrap(l.text) || lines[i].lone));
    }

    /**
     * Step 2: builds contact fields from lines and their roles (as chosen by classifyLines or by the user).
     * @param {{ text: string, role: string }[]} lines
     * @returns {{ fields: Object, derived: Object }} `derived` names fields that were worked out rather than read,
     *          e.g. { organization: 'web address' } when the company comes from the domain.
     */
    buildFields(lines) {
        const fields = {
            namePrefix: '', firstName: '', middleName: '', lastName: '', nameSuffix: '', organization: '', jobTitle: '',
            phones: [], emails: [], websites: [],
            addressType: 'work', street: '', unitType: '', unitNumber: '', city: '', state: '', zip: '', country: DEFAULT_COUNTRY, notes: ''
        };
        const derived = {};
        const streets = [], units = [], notes = [], unlabelled = [], emailValues = [];
        const setOnce = (key, value) => { if (value && !fields[key]) fields[key] = value; };
        const addPhone = (type, number) => { if (number && !fields.phones.some(p => p.value === number)) fields.phones.push({ type, value: number }); };
        let addressFound = false;
        const setAddress = (a) => {
            // The first City/State/ZIP line found also decides the country (US or Canada).
            if (!addressFound && a.country) fields.country = a.country;
            addressFound = true;
            setOnce('city', a.city); setOnce('state', a.state); setOnce('zip', a.zip);
            if (a.street) streets.push(a.street);
        };

        for (const { text, role, icon } of lines || []) {
            const t = String(text || '').replace(/\s+/g, ' ').trim();
            if (!t) continue;
            const parsed = splitLabel(t);
            const body = parsed.body, label = parsed.label || ICON_LABEL[icon] || null;
            switch (role) {
                case 'name':
                    if (!fields.firstName) Object.assign(fields, parseName(t));
                    break;
                case 'jobTitle': setOnce('jobTitle', t); break;
                case 'pronouns': setOnce('pronouns', pronounsOf(t) || t); break;
                case 'organization': setOnce('organization', t); break;
                case 'email': emailValues.push(findEmail(t) || body); break;
                case 'website': {
                    const social = SOCIAL_HOSTS[icon] ? icon : null;
                    const site = findWebsite(body, true, label === 'web') || (social && socialProfileUrl(social, body)) || body;
                    if (!fields.websites.some(w => w.value === site)) fields.websites.push({ type: websiteTypeFor(site) || social || 'work', value: site });
                    break;
                }
                case 'phone':
                    findPhones(body).forEach(({ number, label: inline }) => {
                        const kind = inline || label;
                        if (kind === 'fax') addPhone('workFax', number);
                        else if (kind === 'mobile' || kind === 'home' || kind === 'work') addPhone(kind, number);
                        else unlabelled.push(number);
                    });
                    break;
                case 'phoneWork': addPhone('work', (findPhones(body)[0] || {}).number || body); break;
                case 'phoneMobile': addPhone('mobile', (findPhones(body)[0] || {}).number || body); break;
                case 'phoneHome': addPhone('home', (findPhones(body)[0] || {}).number || body); break;
                case 'phoneFax': addPhone('workFax', (findPhones(body)[0] || {}).number || body); break;
                case 'street': streets.push(streetOf(t, body)); break;
                case 'unit': units.push(t); break;
                case 'cityStateZip': {
                    const a = findAddressLine(t);
                    if (a) setAddress(a);
                    else if (/^\d{5}(?:-\d{4})?$/.test(t)) setOnce('zip', t);
                    else setOnce('city', t);
                    break;
                }
                case 'address': {
                    const a = findAddressLine(t);
                    if (a) setAddress(a); else streets.push(t);
                    break;
                }
                case 'notes': notes.push(t); break;
                default: break;   // 'ignore'
            }
        }
        // Unlabelled numbers: work first, then mobile, then other.
        unlabelled.forEach(n => {
            const has = (type) => fields.phones.some(p => p.type === type);
            addPhone(!has('work') ? 'work' : !has('mobile') ? 'mobile' : 'other', n);
        });

        // Street and unit: "4120 Lakeshore Road, Suite 405" or a separate "Suite 405" line.
        const split = splitStreetUnit(streets.filter(Boolean).join(', '));
        fields.street = split.street;
        const unit = units.length ? splitStreetUnit(units.join(' ')) : split;
        fields.unitType = unit.unitType;
        fields.unitNumber = unit.unitNumber;
        fields.notes = notes.join('\n');

        if (!fields.organization) {
            const domain = companyDomain((fields.websites.find(w => !websiteTypeFor(w.value)) || {}).value, emailValues[0]);
            if (domain.name) { fields.organization = domain.name; derived.organization = domain.from; }
        }
        // Emails: personal mail providers are Personal, everything else Work.
        const site = (fields.websites.find(w => !websiteTypeFor(w.value)) || {}).value;
        emailValues.filter(Boolean).map(value => matchEmailToWebsite(value, site)).forEach(value => {
            if (fields.emails.some(e => e.value === value)) return;
            const host = (value.split('@')[1] || '').split('.');
            const name = host.length > 2 && host[host.length - 2].length <= 3 ? host[host.length - 3] : host[host.length - 2];
            fields.emails.push({ type: FREE_MAIL.test(name || '') ? 'personal' : 'work', value });
        });

        // OCR spacing is noisy ("+1(312) 555-0147"); normalise numbers the country's formatter recognises.
        const fmt = this.countryFormats[fields.country];
        if (fmt) fields.phones.forEach(p => { p.value = this.formatPhone(p.value, fmt); });
        return { fields, derived };
    }

    /**
     * Formats phone numbers according to the selected country standard.
     * @param {string} rawNumber - Raw phone string.
     * @param {string} formatType - Format key ('US', 'UK', 'DE', etc.).
     * @returns {string} Formatted phone string.
     */
    formatPhone(rawNumber, formatType = 'US', style = this.phoneStyle) {
        let digits = rawNumber.replace(/\D/g, '');
        if (!digits) return rawNumber;

        if (formatType === 'US') {
            // Not a US or Canadian number, so never given a +1: a two-digit area code in brackets ("(11) 98765-4321",
            // Brazil) or the 2-4-4 grouping ("55 1234 5678", Mexico). It stays as written (languages plan, 2026-12-01).
            if (/^\s*\(\d{2}\)/.test(rawNumber) || /^\s*\d{2}[\s.\-]\d{4}[\s.\-]\d{4}\s*$/.test(rawNumber)) return rawNumber.trim();
            // An extension ("x12", "ext. 12") stays as written after the number.
            const ext = (rawNumber.match(/\s*(?:x|ext\.?|#)\s*\d{1,6}\s*$/i) || [''])[0];
            if (ext) digits = rawNumber.slice(0, rawNumber.length - ext.length).replace(/\D/g, '');
            if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
            if (digits.length === 10) return formatNanp(digits, style) + (ext ? ` ${ext.trim()}` : '');
        } else if (formatType === 'UK') {
            if (digits.startsWith('44')) digits = digits.slice(2);
            if (digits.length >= 10) {
                return `+44 ${digits.slice(0,2)} ${digits.slice(2,6)} ${digits.slice(6)}`;
            }
        } else if (formatType === 'DE') {
            if (digits.startsWith('49')) digits = digits.slice(2);
            return `+49 ${digits.slice(0,3)} ${digits.slice(3)}`;
        }
        return rawNumber;
    }
}

/** Phone styles offered on the Fields card for US and Canadian numbers: [style, example] (video review #71). */
// Shown under every line of a reading the reader was unsure of as a whole (MOD04 `lowConfidence`).
export const LOW_CONFIDENCE_NOTE = 'The reader was not sure of this photo. Please check this line.';
export const PHONE_FORMATS = Object.freeze([['paren', '(616) 555-0140'], ['dots', '616.555.0140'], ['digits', '6165550140']]);
export const DEFAULT_PHONE_STYLE = Object.freeze({ format: 'paren', countryCode: true });

/** Line roles offered in the OCR review screen, in display order: [role, label]. */
export const LINE_ROLES = Object.freeze([
    ['name', 'Name'], ['jobTitle', 'Job title'], ['organization', 'Company'], ['phone', 'Phone (type from label)'],
    ['phoneWork', 'Work phone'], ['phoneMobile', 'Mobile phone'], ['phoneHome', 'Home phone'], ['phoneFax', 'Fax'],
    ['email', 'Email'], ['website', 'Website / social'], ['street', 'Street'], ['unit', 'Apt / suite / unit'],
    ['cityStateZip', 'City / State / ZIP'], ['address', 'Whole address'], ['pronouns', 'Pronouns'], ['notes', 'Notes'], ['ignore', 'Ignore']
]);

// ---- Context clues for parseOCRText ----------------------------------------------------------------------------

// Web endings recognised without "www."/"http" (generic, US government/education, and common country codes).
const TLDS = 'com|net|org|edu|gov|mil|int|io|co|us|biz|info|me|app|dev|ai|tech|online|site|store|shop|pro|law|health|' +
    'media|photo|photography|studio|design|art|agency|solutions|services|group|company|realty|dental|consulting|life|page|blog|xyz|' +
    'ca|uk|de|fr|au|nz|in|jp|mx|br|nl|es|it|ch|se|no|dk|fi|ie|be|at|eu|za|sg|hk|cn|kr|tv|cc';
const WEB_RE = new RegExp(`^(?:https?:\\/\\/)?(?:www\\.)?[a-z0-9][a-z0-9-]*(?:\\.[a-z0-9-]+)*\\.(?:${TLDS})(?:\\/\\S*)?$`, 'i');
const EMAIL_TLD_RE = new RegExp(`^(?:[a-z0-9-]+\\.)+(?:${TLDS}|[a-z]{2,})$`, 'i');

const TITLE_TERMS = [
    'owner', 'co-?owner', 'founder', 'co-?founder', 'president', 'vice president', 'vp', 'svp', 'evp', 'ceo', 'cto', 'cfo', 'coo', 'cio', 'cmo', 'cso',
    'chief', 'chair(?:man|woman|person)?', 'director', 'manager', 'gm', 'head of', 'lead', 'principal', 'partner', 'managing partner',
    'associate', 'officer', 'supervisor', 'superintendent', 'administrator', 'coordinator', 'executive', 'secretary', 'treasurer',
    'engineer', 'developer', 'architect', 'designer', 'analyst', 'scientist', 'technician', 'specialist', 'consultant', 'advisor', 'adviser',
    'representative', 'rep', 'agent', 'broker', 'realtor', 'attorney', 'lawyer', 'counsel', 'paralegal', 'accountant', 'cpa', 'auditor',
    'physician', 'doctor', 'dr\\.?', 'nurse', 'rn', 'dds', 'dentist', 'pharmacist', 'therapist', 'professor', 'teacher', 'instructor',
    'sales', 'marketing', 'account executive', 'recruiter', 'editor', 'writer', 'producer', 'photographer', 'artist', 'chef', 'pastor',
    'intern', 'assistant', 'clerk', 'estimator', 'inspector', 'foreman', 'contractor', 'electrician', 'plumber', 'mechanic',
    // Spanish (languages plan step 3, raven575 2026-12-01)
    'directora', 'gerente', 'president[ae]', 'fundador(?:a)?', 'cofundador(?:a)?', 'soci[oa]', 'propietari[oa]', 'due[ñn][oa]',
    'abogad[oa]', 'contador(?:a)?', 'ingenier[oa]', 'arquitect[oa]', 'dise[ñn]ador(?:a)?', 'asesor(?:a)?', 'consultor(?:a)?',
    'ejecutiv[oa]', 'coordinador(?:a)?', 'administrador(?:a)?', 'jef[ea]', 'analista', 'representante', 'vendedor(?:a)?',
    'licenciad[oa]', 'doctora', 'm[ée]dic[oa]', 'comercial', 'ventas',
    // Portuguese (languages plan step 5)
    'diretor(?:a)?', 'gerente', 's[óo]ci[oa]', 'propriet[áa]ri[oa]', 'advogad[oa]', 'engenheir[oa]', 'arquitet[oa]', 'coordenador(?:a)?',
    'assessor(?:a)?', 'vendas', 'm[ée]dic[oa]'
];
const TITLE_WORDS = new RegExp('\\b(?:' + TITLE_TERMS.join('|') + ')\\b', 'i');
const TITLE_WORDS_ALL = new RegExp(TITLE_WORDS.source, 'gi');
/** How many title words `text` holds ("Owner & General Manager": 2). */
const titleTermCount = (text) => (String(text || '').match(TITLE_WORDS_ALL) || []).length;
// The job-title words themselves (not the words around them): a 4-letter read missing one of their letters is repaired
// ("Ower" -> "Owner", raven575's phone run 2026-11-20). Kept to these so a surname like "Feld" never becomes "field".
const TITLE_CORE = new Set(TITLE_TERMS.filter(t => /^[a-z]+$/.test(t)));
/** A job title as written or after its OCR slips are repaired ("T Ower" reads as a title, not a name). */
const titleLike = (text) => TITLE_WORDS.test(text) || TITLE_WORDS.test(fixTitleSpelling(text));
/**
 * A lone capital the reader picked up in front of a title or city line ("T Ower", "T Portage, MI"). Not N, S, E or W,
 * which start real places and titles ("W Bloomfield"); only when words follow.
 */
/**
 * Lines the reader split in two are joined back before anything is classified (Play build 562, raven575's phone run
 * 2026-11-23: the address came out as four lines, all left on Ignore, so the card said "No address provided"):
 * - a ZIP code split after the state ("Portage, MI 490" + "24" -> "Portage, MI 49024"), when the two parts make 5 digits;
 * - a street cut inside a word ("1200 Maplebrid" + "ge Road, Suite 405" -> "1200 Maplebridge Road, Suite 405"): a
 *   number and words ending in a small letter, then a line that starts with a few small letters and has a street word.
 * - a town cut from its state and ZIP ("Springfield," + "IL 62701" -> "Springfield, IL 62701").
 * The second part's second guesses move with it; an icon seen beside a second part is dropped (it sat mid-line).
 */
function rejoinSplitLines(raw) {
    const out = [];
    for (const line of raw) {
        const prev = out[out.length - 1];
        const text = String(line.text || '');
        if (prev) {
            const before = String(prev.text || '').replace(/\s+$/, ''), after = text.trim();
            const zip = /\b[A-Za-z]{2}\.?,? (\d{1,4})$/.exec(before);
            const zipSplit = zip && /^\d{1,4}$/.test(after) && zip[1].length + after.length === 5;
            const streetSplit = /^(?:[A-Z] )?\d{1,6} [A-Za-z][A-Za-z .'-]*[a-z]$/.test(before) && !STREET_WORDS.test(before)
                && /^[a-z]{1,4} \S/.test(after) && STREET_WORDS.test(after);
            // A town ending in a comma, then the state and ZIP on a line of their own ("Springfield," + "IL 62701": font
            // bench 2026-11-24, two typewriter fonts).
            const citySplit = /^[A-Za-z][A-Za-z .'-]{1,30},$/.test(before) && /^[A-Za-z]{2}\.?,?\s*[\dOo]{5}(?:-\d{4})?$/.test(after)
                && !!findCityStateZip(`${before} ${after}`);
            if (zipSplit || streetSplit || citySplit) {
                const join = citySplit ? ' ' : '';
                const shift = before.length + join.length - (text.length - text.trimStart().length);
                out[out.length - 1] = {
                    ...prev, text: before + join + after,
                    alts: [...(prev.alts || []), ...(line.alts || []).map(a => ({ ...a, at: a.at + shift }))],
                    unsure: [...(Array.isArray(prev.unsure) ? prev.unsure : []), ...(Array.isArray(line.unsure) ? line.unsure : [])],
                    ...(prev.lowConfidence || line.lowConfidence ? { lowConfidence: true } : {})
                };
                continue;
            }
        }
        out.push(line);
    }
    return out;
}

/** 3 letters or digits at most: too little to be any field (see the end of classifyLines). */
/** How much a common first name in front adds to a name line's score (the email username adds 3). */
export const FIRST_NAME_BONUS = 0.5;

/** A name candidate's bonus for its printed size (MOD04 lineSize: its height over a usual line's): +0.75 when set at
 * least 1.25 times as tall, -0.25 when at most 0.8 times, else 0 (also when the size is unknown). */
export function nameSizeBonus(size) {
    if (typeof size !== 'number') return 0;
    if (size >= 1.25) return 0.75;
    if (size <= 0.8) return -0.25;
    return 0;
}

function isScrap(text) {
    return (String(text || '').match(/[A-Za-z0-9]/g) || []).length <= 3;
}

function dropStrayLetter(text) {
    return String(text || '').replace(/^[A-DF-MO-RT-VX-Z] (?=[A-Za-z])/, '');
}
// Words a job title is spelled with, for repairing OCR slips in them (see fixTitleSpelling): the plain title words
// above plus the words around them ("General Manager", "Senior Vice President").
const TITLE_SPELLING = new Set([...TITLE_TERMS.filter(t => /^[a-z]+$/.test(t)), ...[
    'general', 'senior', 'junior', 'deputy', 'regional', 'national', 'global', 'international', 'district', 'branch', 'area',
    'operations', 'office', 'technology', 'information', 'business', 'development', 'customer', 'service', 'services',
    'project', 'product', 'program', 'account', 'human', 'resources', 'finance', 'financial', 'leader', 'member', 'staff',
    'store', 'creative', 'technical', 'medical', 'legal', 'client', 'community', 'relations', 'communications', 'research',
    'quality', 'safety', 'security', 'support', 'systems', 'network', 'software', 'hardware', 'field', 'education',
    'public', 'affairs', 'digital', 'media', 'content', 'strategy', 'planning', 'events', 'managing', 'chairman',
    'chairwoman', 'chairperson', 'owner', 'founder'
]]);
const COMPANY_SUFFIX = /\b(?:inc|incorporated|llc|l\.l\.c|llp|ltd|limited|corp|corporation|co|company|plc|gmbh|pllc|pc|group|holdings|associates|partners|enterprises|industries|solutions|systems|technologies|technology|consulting|services|agency|studio|labs?|bank|university|college|institute|clinic|hospital)\b\.?/i;
// "Your" also as the reader slips on it ("Yur", "Yovr", "Y0ur", "Vour"); repairYour puts it back.
const YOUR_SLIP = '(?:your|yur|yo[uv]r|y0ur|y[o0]vr|vour)';
const TAGLINE_START = new RegExp(`^(?:${YOUR_SLIP}|our|the|we|where|making|helping|serving|for all|since)\\b`, 'i');
const SLOGAN_START = new RegExp(`^(?:${YOUR_SLIP}|our|we|where|making|helping|serving|for all|since)\\b`, 'i');   // "The ..." can be a company name
/** A slogan's first word read with a slip ("Yur Technology Advisor") spelled "Your" again, keeping its capital. */
export function repairYour(text) {
    return text.replace(new RegExp(`^(["']?)${YOUR_SLIP}\\b`, 'i'), (m, q) => `${q}${/^["']?[a-z]/.test(m) ? 'your' : 'Your'}`);
}   // "The ..." can be a company name
const STREET_WORDS = /\b(?:st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|ct|court|way|pl|place|pkwy|parkway|hwy|highway|cir|circle|ter|terrace|trl|trail|sq|square|pike|row|loop|plaza|ste|suite|unit|floor|fl|bldg|building|calle|avenida|avda|av|paseo|carrera|cra|colonia|piso|oficina|bulevar|calzada|blvr|rua|travessa|alameda|pra[çc]a|rodovia|estrada|andar|sala|conjunto)\b\.?/i;
const PO_BOX = /^(?:p\.?\s?o\.?\s?box|post office box)\s*\d+/i;

// US states and Canadian provinces come from the shared region lists (share/contactOptions.js).
const US_STATES = Object.fromEntries(REGIONS['United States'].regions.map(([code, name]) => [code, name.toLowerCase()]));
const STATE_BY_NAME = Object.fromEntries(Object.entries(US_STATES).map(([code, name]) => [name, code]));
/** Text made safe to sit inside a RegExp: every pattern character (not only dots) is escaped. */
export function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
const STATE_NAMES_RE = Object.values(US_STATES).sort((a, b) => b.length - a.length).map(escapeRegExp).join('|');
const CA_PROVINCES = Object.fromEntries(REGIONS['Canada'].regions.map(([code, name]) => [code, name.toLowerCase()]));
const PROVINCE_BY_NAME = Object.fromEntries(Object.entries(CA_PROVINCES).map(([code, name]) => [name, code]));
const PROVINCE_NAMES_RE = Object.values(CA_PROVINCES).sort((a, b) => b.length - a.length).map(escapeRegExp).join('|');
// Personal mail providers: their domain says nothing about the company.
const FREE_MAIL = /^(?:gmail|googlemail|yahoo|ymail|outlook|hotmail|live|msn|aol|icloud|me|mac|protonmail|proton|gmx|mail|comcast|att|sbcglobal|verizon|charter|cox|zoho|yandex)$/i;

// What an icon in front of a line means when the text carries no label of its own (MOD04 iconDetector classes).
const ICON_LABEL = { phone: 'work', mobile: 'mobile', fax: 'fax', home: 'home', email: 'email', web: 'web' };
// Review-picker role for a phone line whose type is known.
const PHONE_ROLE = { work: 'phoneWork', mobile: 'phoneMobile', home: 'phoneHome', fax: 'phoneFax' };

/**
 * The ask for a phone number with the wrong count of digits, or null. `labelled` is true after a phone label (Tel, Cell,
 * a phone icon...), when any run of 7 to 13 digits counts; without one only the 3-3-n shape of a phone number does, so
 * a ZIP+4 or a street number is never asked about. US and Canada numbers have 10 digits, or 11 starting with 1.
 */
export function phoneDigitCountAsk(body, labelled) {
    const t = String(body || '').trim();
    if (findPhones(t).length || /[A-Za-z]{2}/.test(t.replace(/\b(?:x|ext)\b/gi, ''))) return null;
    const shaped = labelled ? /^\+?[\d\s().\-]{7,}$/.test(t) : /^\(?\d{3}\)?[\s.\-]\d{3}[\s.\-]\d{2,6}$/.test(t);
    const digits = t.replace(/\D/g, '').length;
    if (!shaped || digits < 7 || digits > 13) return null;
    return `This phone number has ${digits} digits; a US number has 10. Please check it.`;
}

/** A line whose own shape shows it was read right: one whole phone number, an email or web address, or a fitting City/State/ZIP. */
function provenByShape(line) {
    const body = line.body || line.text;
    if (PHONE_ROLES.has(line.role) || line.role === 'phone') {
        // one number and no other digits on the line (a stray digit is a slip somewhere in it)
        return findPhones(body).length === 1 && body.replace(/\D/g, '').length <= 11;
    }
    if (line.role === 'email') return !!findEmail(body);
    if (line.role === 'website') return !!findWebsite(body, false);
    if (line.role === 'cityStateZip') { const a = findAddressLine(line.text); return !!(a && a.country === DEFAULT_COUNTRY && zipFitsState(a.zip, a.state)); }
    return false;
}

// A label word alone on its line ("MAIN", "Mobile:", "E-mail") and the label it stands for (see classifyLines).
// Spanish label words too (languages plan step 3, raven575 2026-12-01): Tel./Teléfono, Cel./Celular/Móvil, Oficina,
// Fijo, Directo, Casa/Particular, Correo, Sitio web/Página web. Harmless on English cards, where they never appear.
const LONE_LABEL = /^(?:main|office|work|direct|tel|telephone|phone|ph|mobile|mob|cell|cellular|fax|home|e-?mail|web|website|url|tel[eé]fono|telefone|cel|celular|m[oó]vil|whatsapp|oficina|fijo|fixo|directo|comercial|casa|particular|residencial|correo(?: electr[oó]nico)?|sitio(?: web)?|site|p[aá]gina(?: web)?)\s*[:.]?$/i;
function loneLabelKind(text) {
    const w = String(text).normalize('NFD').toLowerCase().replace(/[^a-z]/g, '');
    return /^(?:mobile|mob|cell|cellular|cel|celular|movil|whatsapp)$/.test(w) ? 'mobile' : w === 'fax' ? 'fax' : /^(?:home|casa|particular|residencial)$/.test(w) ? 'home'
        : /^(?:e?mail|correo|correoelectronico)$/.test(w) ? 'email' : /^(?:web|website|url|sitio|sitioweb|site|pagina|paginaweb)$/.test(w) ? 'web' : 'work';
}

/** OCR reads the I (or l) inside an address as "\" or "|": "BrightPath\T.com" -> "BrightPathIT.com". Only between letters or digits. */
function repairAddressText(text) {
    return text.replace(/(?<=[A-Za-z0-9])[\\|](?=[A-Za-z0-9])/g, 'I');
}

/**
 * Many card fonts draw a capital I and a lowercase l or i as the same bar. Inside a web or email address, a letter the
 * OCR also read as "I" (MOD04 second guesses: [{ at, chars }]) becomes "I" when it follows a letter and comes before a
 * capital: "PeakLogiciT.com" -> "PeakLogicIT.com". Everywhere else the OCR's pick stands.
 */
function applySecondGuesses(text, alts) {
    if (!Array.isArray(alts) || !alts.length) return text;
    const out = text.split('');
    for (const { at, chars } of alts) {
        if (!Array.isArray(chars) || out[at] !== chars[0] || chars[0] === 'I' || !chars.includes('I')) continue;
        if (!/[A-Za-z]/.test(out[at - 1] || '') || !/[A-Z]/.test(out[at + 1] || '')) continue;
        const start = text.lastIndexOf(' ', at) + 1, end = text.indexOf(' ', at);
        const token = text.slice(start, end < 0 ? text.length : end);
        if (/@/.test(token) || WEB_RE.test(token.replace(/[^A-Za-z0-9]+$/, '')) || /\.[A-Za-z]{2,}\//.test(token)) out[at] = 'I';
    }
    return out.join('');
}

/**
 * ".../Kalamazoom\" or ".../KalamazooMl\" with MI as the card's state -> ".../KalamazooMI": only when the path ends in
 * a bar OCR made of an I. A lowercase l counts as that bar after a capital or before more bars, never in a plain word
 * (".../email" stays).
 */
function endWithStateCode(text, state) {
    return text.replace(/(\/[A-Za-z-]{2,}?) ?([A-Za-z])([\\|!1l])([\\|!]*)(?=\s|$)/, (m, path, letter, bar, more) =>
        ((bar !== 'l' || /[A-Z]/.test(letter) || more) && normaliseState(letter + bar) === state ? path + state : m));
}

/**
 * On a labelled web line, the path the OCR split off its domain is joined back: "example.com KalamazooMl\",
 * "example.com/ Kalamazoo" and "example.com /Kalamazoo" -> "example.com/...". Only one word after the domain; stray
 * bars standing alone at the end are dropped.
 */
function joinWebPath(text) {
    return text.replace(/(?:\s+[\\|!]+)+$/, '').replace(WEB_PATH_GAP, '$1/');
}
const WEB_PATH_GAP = new RegExp(`(?<=[A-Za-z0-9])(\\.(?:${TLDS}))(?:\\s*\\/\\s+|\\s+\\/?\\s*)(?=[A-Za-z0-9-]{2,}[\\\\|!]*$)`, 'i');

/**
 * Is this line a street? A street read with a stray label letter in front ("T 1200 Maplebridge Road": the T of the
 * phone line below) is one too, and loses the letter, as long as no phone number follows the label.
 */
function isStreet(line, nextToCityLine) {
    if (looksLikeStreet(line.text, nextToCityLine)) return true;
    if (!PHONE_ROLE[line.label] || findPhones(line.body).length || !looksLikeStreet(line.body, nextToCityLine)) return false;
    line.text = line.body;
    return true;
}

/** The street as filled from a line chosen as Street by hand: without a stray letter in front of the house number. */
function streetOf(text, body) {
    return !looksLikeStreet(text, true) && looksLikeStreet(body, true) ? body : text;
}

// Words for an occasion, printed next to the logo: "20th Anniversary", "Since 1998", "Est. 2004".
const OCCASION = /\b(?:anniversary|since\s+(?:19|20)\d{2}|est(?:\.|ablished)?\s+(?:19|20)\d{2})\b/i;
const isQuoted = (text) => /^["'].{2,}["']$/.test(text);

/**
 * US and Canadian numbers in the chosen style: "(616) 555-0140", "616.555.0140" or "6165550140", with or without the
 * country code in front ("+1 (616) 555-0140", "+1 616.555.0140", "+16165550140").
 */
function formatNanp(digits, { format = 'paren', countryCode = true } = {}) {
    const [a, b, c] = [digits.slice(0, 3), digits.slice(3, 6), digits.slice(6)];
    const core = format === 'dots' ? `${a}.${b}.${c}` : format === 'digits' ? digits : `(${a}) ${b}-${c}`;
    if (!countryCode) return core;
    return format === 'digits' ? `+1${core}` : `+1 ${core}`;
}

/** A slogan ("Your ...", "Serving ...", "Since ...") or a phrase in quotes, of two words or more. */
function isTagline(text) {
    const quoted = text.match(/^["'](.+)["']$/);
    const inner = quoted ? quoted[1].trim() : text;
    if (inner.split(' ').length < 2 || /[@]/.test(inner) || !isWordy(inner)) return false;
    return !!quoted || SLOGAN_START.test(inner);
}

/** The "/" after a web ending read as a bar: "PeakLogicIT.comIKalamazoo" -> "PeakLogicIT.com/Kalamazoo" (bar before a capital). */
function repairSlash(text) {
    return text.replace(SLASH_AS_BAR, '$1/');
}
const SLASH_AS_BAR = new RegExp(`(?<=[A-Za-z0-9])(\\.(?:${TLDS}))[Il1|!\\\\](?=[A-Z][a-z])`, 'g');

/**
 * OCR slips in a job title's words, repaired against the title vocabulary (TITLE_SPELLING): vowels read as other vowels
 * ("Ganaral" -> "General", at most 2) or one dropped letter ("Manger" -> "Manager"). Only words of 5+ letters (4 for a
 * dropped letter of a TITLE_CORE word: "Ower" -> "Owner"), and only when exactly one title word fits; capitals are kept.
 */
// Letters the reader takes for each other in a title word: "Ceneral" is "General" (the lab's real card, 2026-11-21).
const LOOKALIKE = new Set(['cg', 'gc', 'li', 'il', 'ce', 'ec']);
function fixTitleSpelling(text) {
    const VOWEL = /[aeiou]/;
    const fits = (read, word) => {
        if (word.length === read.length) {
            let diffs = 0;
            for (let i = 0; i < word.length; i++) {
                if (read[i] === word[i]) continue;
                const alike = (VOWEL.test(read[i]) && VOWEL.test(word[i])) || LOOKALIKE.has(read[i] + word[i]);
                if (!alike || ++diffs > 2) return false;
            }
            return diffs > 0;
        }
        return word.length === read.length + 1 && [...word].some((_, i) => word.slice(0, i) + word.slice(i + 1) === read);
    };
    return text.replace(/[A-Za-z]{4,}/g, (read) => {
        const lower = read.toLowerCase();
        // A title word as written in another language is right as it is ("Diretor" is not a slip of "Director")
        if (TITLE_SPELLING.has(lower) || TITLE_CORE.has(lower) || TITLE_WORDS.test(read)) return read;
        const words = lower.length === 4 ? [...TITLE_CORE].filter(word => word.length === 5) : [...TITLE_SPELLING];
        const found = words.filter(word => fits(lower, word));
        if (found.length !== 1) return read;
        const word = found[0];
        if (read === read.toUpperCase()) return word.toUpperCase();
        return /^[A-Z]/.test(read) ? word[0].toUpperCase() + word.slice(1) : word;
    });
}

// First three digits of the ZIP codes each state uses (USPS ranges; a few areas are shared across a state line).
const ZIP_PREFIXES = {
    AL: [[350, 369]], AK: [[995, 999]], AZ: [[850, 865]], AR: [[716, 729], [755, 755]], CA: [[900, 961]], CO: [[800, 816]],
    CT: [[60, 69]], DE: [[197, 199]], DC: [[200, 205], [569, 569]], FL: [[320, 349]], GA: [[300, 319], [398, 399]],
    HI: [[967, 968]], ID: [[832, 838]], IL: [[600, 629]], IN: [[460, 479]], IA: [[500, 528]], KS: [[660, 679]],
    KY: [[400, 427]], LA: [[700, 714]], ME: [[39, 49]], MD: [[206, 219]], MA: [[10, 27], [55, 55]], MI: [[480, 499]],
    MN: [[550, 567]], MS: [[386, 397]], MO: [[630, 658]], MT: [[590, 599]], NE: [[680, 693]], NV: [[889, 898]],
    NH: [[30, 38]], NJ: [[70, 89]], NM: [[870, 884]], NY: [[100, 149], [5, 5], [63, 63]], NC: [[270, 289]], ND: [[580, 588]],
    OH: [[430, 459]], OK: [[730, 749]], OR: [[970, 979]], PA: [[150, 196]], RI: [[28, 29]], SC: [[290, 299]],
    SD: [[570, 577]], TN: [[370, 385]], TX: [[733, 733], [750, 799], [885, 885]], UT: [[840, 847]], VT: [[50, 59]],
    VA: [[201, 201], [220, 246]], WA: [[980, 994]], WV: [[247, 268]], WI: [[530, 549]], WY: [[820, 831]],
    PR: [[6, 9]], VI: [[8, 8]], GU: [[969, 969]], AS: [[967, 967]], MP: [[969, 969]]
};
const REGION_NAME = Object.fromEntries(REGIONS['United States'].regions);

/** Does this ZIP belong to the state? A state without a known range is not questioned. */
function zipFitsState(zip, state) {
    const ranges = ZIP_PREFIXES[state];
    if (!ranges || !/^\d{5}/.test(String(zip || ''))) return true;
    const prefix = Number(String(zip).slice(0, 3));
    return ranges.some(([from, to]) => prefix >= from && prefix <= to);
}

/** What the review box shows for a classified line (see the end of classifyLines). */
function reviewText({ text, body, label, role, icon }) {
    if (role === 'email') return findEmail(body) || findEmail(text) || repairAddressText(body);
    if (role === 'website') return findWebsite(body, label === 'web' || SOCIAL_HOSTS[icon] !== undefined, label === 'web') || repairAddressText(body);
    if (PHONE_ROLES.has(role)) {
        // A comma the reader slipped into the number ("616.555,0187") is shown repaired, as it will be filled.
        const found = body.includes(',') ? findPhones(body) : [];
        return found.length === 1 ? found[0].number : body;
    }
    return text;
}
const PHONE_ROLES = new Set(Object.values(PHONE_ROLE));

/**
 * OCR slips in an email domain ("PeaklLogiciT.com", "PeaklogicIT.com") are fixed from the web address on the same card
 * ("PeakLogicIT.com"): same ending, a name of 6+ letters, at most 2 letters different. Anything further apart is
 * taken to be a different domain and left alone. Capitals alone are changed only with `capitals` (the review box).
 */
function matchEmailToWebsite(email, website, capitals = false) {
    const at = String(email || '').lastIndexOf('@');
    const siteHost = String(website || '').replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0];
    if (at < 1 || !siteHost) return email;
    const mailHost = email.slice(at + 1);
    // Same domain but for capitals ("PeaklogicIT.com"): in the review box, the web address's spelling when it has capitals
    // of its own. Text the user typed (buildFields) keeps its capitals.
    if (mailHost.toLowerCase() === siteHost.toLowerCase()) return capitals && /[A-Z]/.test(siteHost) ? email.slice(0, at + 1) + siteHost : email;
    const split = (host) => { const i = host.lastIndexOf('.'); return [host.slice(0, i).toLowerCase(), host.slice(i + 1).toLowerCase()]; };
    const [mailName, mailEnd] = split(mailHost), [siteName, siteEnd] = split(siteHost);
    if (mailEnd !== siteEnd || siteName.length < 6 || editDistance(mailName, siteName) > 2) return email;
    return email.slice(0, at + 1) + siteHost;
}

/** The host of an email ("sam@peaklogicit.com") or web address ("www.peaklogicit.com/about"), and where it starts. */
function hostOf(text) {
    const t = String(text || '');
    const at = t.lastIndexOf('@');
    const m = at >= 0 ? { index: at + 1, host: t.slice(at + 1) } : (() => { const w = t.match(/^(?:https?:\/\/)?(?:www\.)?/i); return { index: w[0].length, host: t.slice(w[0].length).split('/')[0] }; })();
    return m.host.includes('.') ? m : null;
}

const VOWEL = /[aeiouy]/i;

// Mail services people print on cards, and web endings the reader gets wrong (HQ-0427, Team eMail and TEAM 9to5).
const COMMON_MAIL = ['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'icloud.com', 'aol.com', 'comcast.net', 'att.net', 'msn.com', 'live.com', 'protonmail.com', 'sbcglobal.net', 'verizon.net'];
// Real services one letter from a common one ("mail.com" by gmail.com, "ymail.com" by yahoo's gmail look-alike): never asked about.
const OTHER_MAIL = ['mail.com', 'ymail.com', 'gmx.com', 'me.com', 'mac.com', 'aim.com', 'live.ca', 'att.com', 'msn.cn'];
const ENDING_SLIPS = { corn: 'com', con: 'com', cam: 'com', c0m: 'com', comn: 'com', ner: 'net', nel: 'net', ort: 'org', orq: 'org' };

/** Letters apart: one letter added, dropped, changed or two swapped (0, 1, or 2 for further). */
function oneSlip(a, b) {
    if (a === b) return 0;
    if (Math.abs(a.length - b.length) > 1) return 2;
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    const restA = a.slice(i + 1), restB = b.slice(i + 1);
    if (a.length === b.length) return restA === restB || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)) ? 1 : 2;
    return (a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1)) ? 1 : 2;
}

/**
 * A mail service or web ending one letter off a common one ("gmai1.com", "yahooo.com", "example.corn") is asked about,
 * never changed (HQ-0427: Team eMail's repair list). The guess is the common spelling; "Looks right" keeps it as read.
 */
export function commonDomainAsk(text) {
    const found = hostOf(text);
    if (!found) return null;
    const host = found.host.toLowerCase(), dot = host.lastIndexOf('.');
    const ending = host.slice(dot + 1);
    const swap = (to) => text.slice(0, found.index) + to + text.slice(found.index + found.host.length);
    if (ENDING_SLIPS[ending]) {
        const fixed = host.slice(0, dot + 1) + ENDING_SLIPS[ending];
        return { check: `Did you mean .${ENDING_SLIPS[ending]}? "${host}" ends in .${ending}, which is most often a misread .${ENDING_SLIPS[ending]}.`, guesses: [swap(fixed)] };
    }
    if (!String(text).includes('@') || COMMON_MAIL.includes(host) || OTHER_MAIL.includes(host)) return null;
    const near = COMMON_MAIL.find(m => oneSlip(host, m) === 1 && host.length >= 7);
    return near ? { check: `Did you mean ${near}? "${host}" is one letter off. If it is meant as read, tick Looks right.`, guesses: [swap(near)] } : null;
}

/**
 * An l (or a 1) the reader may have taken from an i: "peaklogiclt.com" reads as words with "peaklogicit" (a tester
 * invite bounced on one, raven575 2026-11-23). Asked, never changed: an l between two consonants, the one before it not
 * r, w or l ("worldwide", "carlsberg" stay quiet), or a 1 between two letters. The question names the other spelling,
 * which is the guess button; "Looks right" keeps the letters as read.
 */
export function lookalikeAsk(text) {
    const found = hostOf(text);
    if (!found) return null;
    const name = found.host.slice(0, found.host.lastIndexOf('.'));
    const consonant = (c) => /[a-z]/i.test(c || '') && !VOWEL.test(c);
    for (let k = 1; k < name.length - 1; k++) {
        const [before, c, after] = [name[k - 1], name[k], name[k + 1]];
        const lIsI = c === 'l' && consonant(before) && consonant(after) && !/[rwl]/i.test(before) && !/^td/i.test(name.slice(k + 1));   // "ltd" is Limited
        const oneIsLetter = c === '1' && /[a-z]/i.test(before) && /[a-z]/i.test(after);
        if (!lIsI && !oneIsLetter) continue;
        const at = found.index + k;
        const spell = (ch) => text.slice(0, at) + ch + text.slice(at + 1);
        const asI = spell(before === before.toUpperCase() && after === after.toUpperCase() ? 'I' : 'i');
        const host = hostOf(asI).host;
        const asL = spell('l');
        return oneIsLetter
            ? { check: `Is the 1 here a letter? "${host}" or "${hostOf(asL).host}" reads more like words. If it is meant as read, tick Looks right.`, guesses: [asI, asL] }
            : { check: `Did you mean an i here? "${host}" reads more like words. If it is meant as read, tick Looks right.`, guesses: [asI] };
    }
    return null;
}

/**
 * An email domain that is not the card's web address (after matchEmailToWebsite has fixed near misses) is asked about:
 * one of the two may be misread. Personal mail (gmail and the like) is left alone. The guess is the email at the web
 * address's domain.
 */
export function domainMismatchAsk(email, website) {
    const mail = hostOf(email), site = hostOf(website);
    if (!mail || !site || !String(email).includes('@')) return null;
    const mailHost = mail.host.toLowerCase(), siteHost = site.host.toLowerCase();
    if (mailHost === siteHost || mailHost.endsWith('.' + siteHost) || siteHost.endsWith('.' + mailHost)) return null;
    if (!companyDomain('', email).name) return null;
    return { check: `The email ends in ${mail.host} but the web address is ${site.host}. Please check both.`, guesses: [email.slice(0, mail.index) + site.host] };
}

/**
 * A company name a letter or two off its own web address or email domain ("PeakLogicLT" by peaklogicit.com) is asked
 * about: one of them is misread. Further apart is taken to be a different name and left alone.
 */
export function companyMismatchAsk(company, website, email) {
    const found = companyDomain(website, email && findEmail(email)), domain = found.name.toLowerCase();
    const plain = String(company || '').toLowerCase().replace(/^the\s+/, '').replace(/[^a-z0-9]/g, '');
    if (domain.length < 5 || !plain || plain.startsWith(domain) || domain.startsWith(plain)) return null;
    const d = editDistance(plain, domain);
    return d >= 1 && d <= 2 ? { check: `The company name is close to the card's ${found.from} (${domain}) but not the same. Please check both.`, guesses: [] } : null;
}

// The reader takes a capital I set as a plain bar for a small l: "TeamLogiclT" is "TeamLogicIT" (the lab's real card,
// 2026-11-21, 5 photos of 7). A small l before a capital T, after a small letter, is written that way nowhere else.
const IT_ROLES = new Set(['email', 'website', 'organization']);
export function repairCapitalIT(text) {
    return String(text || '').replace(/(?<=[a-z])l(?=T(?![a-z]))/g, 'I');
}

/**
 * A surname a letter or two off the email's user name takes the email's spelling: a pale name read "Nick Zarter" next
 * to nzafer@... is "Nick Zafer" (the lab's real card, 2026-11-21). Only a last word of 5+ letters, at most 2 letters
 * off (1 for 5 letters; "Feld" by sfield@ stays), on a name line the reader was unsure of, against the user name, or it without its first or last letter (an initial).
 */
function surnameFromEmail(name, local) {
    const words = String(name || '').split(' ');
    const last = words[words.length - 1];
    if (words.length < 2 || !/^[A-Za-z]{4,}$/.test(last) || !local || local.length < 4) return name;
    const read = last.toLowerCase();
    if (local.includes(read)) return name;
    const limit = read.length >= 6 ? 2 : read.length === 5 ? 1 : 0;
    // A user name cut short ("ghollow" for Holloway) is not a spelling.
    const found = [local.slice(1), local.slice(0, -1), local].find(c => c.length >= 4 && !read.startsWith(c) && !c.startsWith(read) && editDistance(read, c) <= limit);
    if (!found) return name;
    const spelled = last === last.toUpperCase() ? found.toUpperCase() : found[0].toUpperCase() + found.slice(1);
    return [...words.slice(0, -1), spelled].join(' ');
}

/**
 * The name an email's user name spells, when it is two words joined by a dot, dash or underscore ("jane.doe@",
 * "j_doe@" is too short): "Jane Doe". Null when it is not that shape or already matches the name as read
 * (HQ-0427, Team History: a guess on an unsure name line, never a change).
 */
export function nameFromEmail(name, email) {
    const m = /([A-Za-z][A-Za-z'-]*[._-][A-Za-z][A-Za-z'-]*)@/.exec(String(email || ''));
    if (!m) return null;
    const parts = m[1].split(/[._]|-(?=[A-Za-z]{2})/).filter(Boolean);
    if (parts.length !== 2 || parts.some(p => p.replace(/[^A-Za-z]/g, '').length < 2)) return null;
    const cap = (w) => w[0].toUpperCase() + w.slice(1).toLowerCase();
    const guess = parts.map(cap).join(' ');
    const plain = (t) => String(t || '').toLowerCase().replace(/[^a-z]/g, '');
    return plain(guess) === plain(name) ? null : guess;
}

function editDistance(a, b) {
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
        const row = [i];
        for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = row;
    }
    return prev[b.length];
}

// Line labels printed in front of contact details ("E jdoe@...", "Tel: ...", "M 555...", "W example.com").
const LABELS = [
    ['email', /^(?:e-?mail|email|correo(?:\s+electr[oó]nico)?|e)\s*[:.\-]?\s+(?=\S*[@©®])/i],
    ['web', /^(?:web(?:site)?|url|sitio(?:\s+web)?|site|p[aá]gina(?:\s+web)?|w|www)\s*[:.\-]?\s+(?=\S+\.\S)/i],
    ['mobile', /^(?:mobile|mob|cell(?:ular)?|cel(?:ular)?|m[oó]vil|whats[ -]?app|m|c)\s*[:.\-]?\s*(?=[+(\d])/i],
    ['fax', /^(?:fax|f)\s*[:.\-]?\s*(?=[+(\d])/i],
    ['home', /^(?:home|res(?:idence|idencial)?|casa|particular|h)\s*[:.\-]?\s*(?=[+(\d])/i],
    ['work', /^(?:tel[eé]fono|telefone|fixo|comercial|tel(?:ephone)?|phone|ph|office|off|oficina|fijo|directo|direct|main|work|t|p|o|d)\s*[:.\-]?\s*(?=[+(\d])/i]
];

// After an email label, the reader sometimes reads the @ as a capital O or Q with a space before it ("Correo: ana
// Qvcge.app", Spanish bench 2026-12-01). Only on a line that starts with an email label word, so "Visit Overstock.com"
// is never touched.
const AT_AS_LETTER = /^((?:e-?mail|correo(?:\s+electr[oó]nico)?)\s*[:.\-]?\s+[A-Za-z0-9._%+-]+)\s+[OQ]([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})$/i;
function splitLabel(text) {
    text = text.replace(AT_AS_LETTER, '$1@$2');
    for (const [label, re] of LABELS) {
        const m = text.match(re);
        if (m) return { label, body: text.slice(m[0].length).trim() };
    }
    return { label: null, body: text };
}

/** Finds an email, repairing common OCR slips: "©"/"®" for "@", spaces around "@" or ".", a space where the dot was. */
function findEmail(text) {
    const t = repairAddressText(text).replace(/[©®]/g, '@').replace(/\s*\(\s*at\s*\)\s*|\s*\[\s*at\s*\]\s*/gi, '@')
        // A bracket or bar the reader put against the @ ("sam(@example.com", made-up card bench 2026-11-21) is dropped.
        .replace(/(?<=[A-Za-z0-9])[(\[{|](?=@)|(?<=@)[)\]}|]/g, '');
    // A whole email with no slips wins first: logo letters beside it on the same row, with an icon read as "@", gave
    // "HUMAN @ dane.grams@example.org" (raven575's phone run 2026-12-15) and the loose match below took "HUMAN@dane.grams".
    for (const tight of t.matchAll(/(?<![A-Za-z0-9._%+-])([A-Za-z0-9._%+-]+)@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})(?![A-Za-z0-9@-])/g)) {
        if (EMAIL_TLD_RE.test(tight[2])) return `${tight[1]}@${tight[2]}`;
    }
    const m = t.match(/([A-Za-z0-9._%+-]+)\s*@\s*([A-Za-z0-9-]+(?:\s*[.,]\s*[A-Za-z0-9-]+|\s+[A-Za-z]{2,6}\b)*)/);
    if (!m) return '';
    if (t.slice(m.index + m[0].length).trimStart().startsWith('@')) return '';   // the "domain" is the next email's user name
    const domain = m[2].replace(/\s*[.,]\s*/g, '.').replace(/\s+/g, '.').replace(/\.+$/, '');
    if (!EMAIL_TLD_RE.test(domain)) return '';
    return `${m[1]}@${domain}`;
}

/**
 * Finds a web address in a line: with or without www/http, as long as it ends in a known web ending (+ optional path).
 * On a labelled web line, one word after a bare domain is its path: OCR reads "example.com/Chicago" as "example.com Chicago".
 */
function findWebsite(text, labelled, joinPath = labelled) {
    const tokens = repairSlash(repairAddressText(repairWebSlips(text))).split(' ');
    for (let i = 0; i < tokens.length; i++) {
        const token = repairWww(tokens[i].replace(/^[^A-Za-z0-9]+/, '').replace(/[\\|,;)\]]+$/, '').replace(/\.$/, ''));
        if (token.includes('@') || token.length < 4) continue;
        // A web address has letters in its name: "269.353.7113" next to a misread icon is a phone number.
        if (!/[A-Za-z]/.test(token.replace(/^[a-z]+:\/\//i, '').split(/[/?#]/)[0])) continue;
        if (!WEB_RE.test(token) && !(labelled && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?$/i.test(token))) continue;
        const next = tokens.slice(i + 1);
        if (joinPath && next.length === 1 && /^[A-Za-z0-9-]{2,}$/.test(next[0]) && !token.includes('/')) return `${token}/${next[0]}`;
        // A path the OCR read with a space inside it ("example.com/Kalamazoo MI", "northwind.com/Seattle WA"): a web
        // address has no spaces, so the rest of the line is the path's end. Up to two words on a labelled web line;
        // otherwise only a state code, so "acme.com/jobs Apply today" keeps its own words.
        if (/\/[A-Za-z0-9-]+$/.test(token) && (labelled ? next.length <= 2 && next.every(w => PATH_TAIL.test(w))
            : next.length === 1 && /^[A-Za-z][A-Za-z\\|!1]$/.test(next[0]) && normaliseState(next[0]))) return token + next.join('');
        return token;
    }
    return '';
}

const PATH_TAIL = /^[A-Za-z0-9-]+[\\|!]*$/;

/**
 * Slips in a web address's ending that hid it from the web check (real cards 12-08): "acme.corn", "acme.c0m",
 * "acme,com", "acme. com", "www acme.com". Only right after a domain-like word, so "Inc, com..." in a sentence stays.
 */
export function repairWebSlips(text) {
    return String(text || '')
        .replace(/\b(www)\s+(?=[a-z0-9-]+\.[a-z]{2,}\b)/gi, '$1.')
        .replace(/([a-z0-9-]{2,})(?:\.\s|,|\s\.)(com|net|org|biz|info|co)\b/gi, '$1.$2')
        .replace(/([a-z0-9-]{2,}\.)(?:corn|c0m|coin|cam)\b/gi, '$1com');
}

/**
 * "www." the reader cut short or misread ("w.", "ww.", "wow.", "vvw.") in front of a domain is "www." (font bench
 * 2026-11-24: 15 of 25 email misses on phone-photo cards; the slip was then copied into the email's domain).
 */
export function repairWww(token) {
    return String(token || '').replace(/^(?:w|ww|wow|vvw|vww|wvw|vvww)\.(?=[A-Za-z0-9-]+\.[A-Za-z]{2,})/i, 'www.');
}

/**
 * An email whose @ the reader took for a letter ("danaabrightfernstudio.com", "melleryanorthwind...": font bench
 * 2026-11-24, mono and display fonts) reads as a web address with extra letters in front of the card's own web address.
 * Only on a card with no email: the user name is the letters in front less the slip ("a", "an", "e"), and the review box
 * asks, with each way of splitting it as a one-tap guess.
 */
export function runOnEmailAsk(token, siteHost) {
    const t = String(token || ''), host = String(siteHost || '').toLowerCase();
    if (host.length < 5 || !t.toLowerCase().endsWith(host) || t.length - host.length < 3) return null;
    const front = t.slice(0, t.length - host.length);
    if (!/^[A-Za-z0-9._%+-]+$/.test(front)) return null;
    const domain = t.slice(front.length);
    const guesses = [...new Set(['an', 'a', 'e'].filter(s => front.toLowerCase().endsWith(s) && front.length - s.length >= 2)
        .map(s => `${front.slice(0, -s.length)}@${domain}`))];
    if (!guesses.length) return null;
    return { email: guesses[0], check: `This looks like an email with its @ read as a letter: "${t}". Please check it.`, guesses };
}

/** All US-style phone numbers in a line, each with a label written just before it ("T 616...  M 616..."). */
function findPhones(text) {
    const out = [];
    const re = /(?:\b(tel[eé]fono|telefone|tel|phone|ph|office|oficina|fijo|fixo|comercial|directo|direct|main|work|mobile|mob|cell|celular|cel|m[oó]vil|whats[ -]?app|fax|home|casa|particular|residencial|t|p|o|d|m|c|f|h)\s*[:.\-]?\s*)?(\+?1[\s.\-]*)?(\(?\d{3}\)?[\s.,\-]*\d{3}[\s.,\-]*\d{4})(\s*(?:x|ext\.?|#)\s*\d{1,6})?/gi;
    let m;
    while ((m = re.exec(text))) {
        const digits = (m[2] || '').replace(/\D/g, '') + m[3].replace(/\D/g, '');
        if (digits.length !== 10 && !(digits.length === 11 && digits[0] === '1')) continue;
        const word = (m[1] || '').toLowerCase();
        const label = /^(?:mobile|mob|cell|celular|cel|m[oó]vil|whats[ -]?app|m|c)$/.test(word) ? 'mobile' : /^(?:fax|f)$/.test(word) ? 'fax'
            : /^(?:home|casa|particular|residencial|h)$/.test(word) ? 'home' : word ? 'work' : null;
        // A comma is the reader's slip for a dot ("616.555,1234"), or for a dash when the number has no dots.
        const number = m[3].includes(',') ? m[3].replace(/,/g, m[3].includes('.') ? '.' : '-') : m[3];
        out.push({ number: ((m[2] || '') + number + (m[4] || '')).trim(), label });
    }
    // Numbers outside the US and Canada, written with their country code: "+44 20 7946 0958", "+49 30 1234567".
    const intl = /(?:\b(tel[eé]fono|telefone|tel|phone|ph|office|oficina|fijo|fixo|comercial|directo|direct|main|work|mobile|mob|cell|celular|cel|m[oó]vil|whats[ -]?app|fax|home|casa|particular|residencial|t|p|o|d|m|c|f|h)\s*[:.\-]?\s*)?(\+(?!1(?![0-9]))\d{1,3}(?:[\s.\-]*\(?\d{1,5}\)?){1,5})/gi;
    while ((m = intl.exec(text))) {
        const digits = m[2].replace(/\D/g, '');
        if (digits.length < 8 || digits.length > 15 || out.some(p => p.number.replace(/\D/g, '') === digits)) continue;
        const word = (m[1] || '').toLowerCase();
        const label = /^(?:mobile|mob|cell|celular|cel|m[oó]vil|whats[ -]?app|m|c)$/.test(word) ? 'mobile' : /^(?:fax|f)$/.test(word) ? 'fax'
            : /^(?:home|casa|particular|residencial|h)$/.test(word) ? 'home' : word ? 'work' : null;
        out.push({ number: m[2].trim(), label });
    }
    // Numbers with a two-digit area code in brackets (Brazil, written without +55): "(11) 98765-4321", "(21) 3456-7890".
    // The reader sometimes drops the opening bracket ("11) 3550-0107", Portuguese bench 2026-12-01): it is put back.
    const area2 = /(?:\b(tel[eé]fono|telefone|tel|phone|fixo|comercial|celular|cel|m[oó]vil|whats[ -]?app|fax|residencial|casa|t|m|c|f)\s*[:.\-]?\s*)?((?:\(|(?<![\d(]))\d{2}\)\s*9?\d{4}[\s.\-]?\d{4})(?!\d)/gi;
    while ((m = area2.exec(text))) {
        const digits = m[2].replace(/\D/g, '');
        const at = out.findIndex(p => digits.endsWith(p.number.replace(/\D/g, '').slice(-8)));
        const word = (m[1] || '').toLowerCase();
        const label = /^(?:celular|cel|m[oó]vil|whats[ -]?app|m|c)$/.test(word) ? 'mobile' : /^(?:fax|f)$/.test(word) ? 'fax'
            : /^(?:residencial|casa)$/.test(word) ? 'home' : word ? 'work' : null;
        const found = { number: m[2].trim().replace(/^(?=\d)/, '('), label };
        if (at >= 0) out[at] = { ...found, label: label || out[at].label }; else out.push(found);
    }
    return out;
}

/** OCR often reads the I of a state code as \ | l 1 or ! (sometimes twice: "M\|"), and O as 0. */
function normaliseState(token) {
    const t = token.replace(/\.$/, '').replace(/^([A-Za-z])[\\|!]{2}$/, '$1|');
    if (t.length > 2) return STATE_BY_NAME[t.toLowerCase()] || '';
    const upper = t.toUpperCase();
    if (US_STATES[upper]) return upper;
    // Repair only codes that are not already valid (IL, AL, FL keep their L).
    const repaired = upper.replace(/[\\|L1!]/g, 'I').replace(/0/g, 'O').replace(/5/g, 'S');
    return US_STATES[repaired] ? repaired : '';
}

/** "Springfield, IL 62701", "Springfield IL 62701", "Springfield, Illinois 62701", or a whole address on one line. */
function findCityStateZip(text) {
    // The ZIP may follow the state with no space ("IL62701") or have an O read for a zero ("ME o4101"): font bench
    // 2026-11-24, manrope and cormorant-garamond.
    const re = new RegExp(`^(.*?)[,\\s]+(${STATE_NAMES_RE}|[A-Za-z][A-Za-z\\\\|1!0][\\\\|!]?\\.?)[,\\s]*([\\dOo]{5}(?:-\\d{4})?)\\b`, 'i');
    const m = text.match(re);
    if (!m || (m[3].match(/\d/g) || []).length < 4) return null;
    const state = normaliseState(m[2]);
    if (!state) return null;
    m[3] = m[3].replace(/[Oo]/g, '0');
    const parts = m[1].split(',').map(p => p.trim()).filter(Boolean);
    const city = (parts.pop() || '').replace(/^[^A-Za-z]+/, '');
    if (!/^[A-Za-z][A-Za-z .'-]*$/.test(city)) return null;
    if (parts.length) parts[0] = parts[0].replace(/^[A-Za-z]\s+(?=\d)/, '');   // a stray letter before the house number
    const street = parts.length && /^\d/.test(parts[0]) ? parts.join(', ') : '';
    return { city, state, zip: m[3], street };
}

/** "Toronto, ON M5H 2N2", "Toronto Ontario M5H2N2", or a whole Canadian address on one line. */
function findCanadianCityProvince(text) {
    const re = new RegExp(`^(.*?)[,\\s]+(${PROVINCE_NAMES_RE}|[A-Za-z]{2}\\.?)[,\\s]+([A-Za-z]\\d[A-Za-z])\\s?(\\d[A-Za-z]\\d)\\b`, 'i');
    const m = text.match(re);
    if (!m) return null;
    const token = m[2].replace(/\.$/, '');
    const state = token.length > 2 ? PROVINCE_BY_NAME[token.toLowerCase()] : (CA_PROVINCES[token.toUpperCase()] ? token.toUpperCase() : '');
    if (!state) return null;
    const parts = m[1].split(',').map(p => p.trim()).filter(Boolean);
    const city = (parts.pop() || '').replace(/^[^A-Za-z]+/, '');
    if (!/^[A-Za-z][A-Za-z .'-]*$/.test(city)) return null;
    const street = parts.length && /^\d/.test(parts[0]) ? parts.join(', ') : '';
    return { city, state, zip: `${m[3]} ${m[4]}`.toUpperCase(), street, country: 'Canada' };
}

/** US first, then Canada. */
function findAddressLine(text) {
    const us = findCityStateZip(text);
    return us ? { ...us, country: DEFAULT_COUNTRY } : findCanadianCityProvince(text);
}

function isUnitLine(text) {
    return /^(?:suite|ste|unit|floor|fl|bldg|building|room|rm|#)\b\.?\s*\S+$/i.test(text);
}

/** A street starts with a house number and has a street word (Road, Ave, Suite...), or is a PO Box. */
// Spanish and Portuguese streets put the street word first and the number after: "Calle Peñascos 120",
// "Av. Reforma 222, Piso 3", "Rua das Flores, 45" (languages plan, raven575 2026-12-01).
const STREET_WORD_FIRST = /^(?:calle|avenida|avda|av|paseo|carrera|cra|bulevar|calzada|rua|travessa|alameda|pra[çc]a|rodovia|estrada)\.?\s+\p{L}[^@]*\d/iu;
function looksLikeStreet(text, nextToCityLine) {
    if (PO_BOX.test(text) || STREET_WORD_FIRST.test(text)) return true;
    // House number, then the street name (which may itself be numbered: "1201 3rd Avenue").
    if (!/^\d{1,6}[A-Za-z]?\s+(?:\d{1,3}(?:st|nd|rd|th)\s+)?[A-Za-z]/i.test(text) || /@/.test(text)) return false;
    return STREET_WORDS.test(text) || (nextToCityLine && text.split(' ').length >= 2 && !/\d{3}[\s.\-]\d{3}/.test(text));
}

const affix = (list) => new RegExp(`^(?:${list.map(a => a.replace(/\./g, '')).join('|')})\\.?$`, 'i');
const PREFIX_RE = affix(NAME_PREFIXES), SUFFIX_RE = affix(NAME_SUFFIXES);

/**
 * The credentials at the end of comma-split words ([..., ',', 'MA', ',', 'LPC']): each 2-6 letters, capitals (dots
 * and one small letter allowed: "PhD", "M.Ed"), at least one, after 2-3 name words. null when the line has none.
 */
function credentialTail(words) {
    const out = [];
    let i = words.length - 1;
    while (i >= 2 && words[i - 1] === ',' && /^(?=(?:[^a-z]*[a-z]){0,2}[^a-z]*$)[A-Z][A-Za-z.]{1,6}$/.test(words[i]) && /[A-Z].*[A-Z]|^[A-Z][a-z][A-Z]/.test(words[i].replace(/\./g, ''))) {
        out.unshift(words[i]); i -= 2;
    }
    if (!out.length) return null;
    const rest = words.slice(0, i + 1).filter(w => w !== ',');
    return rest.length >= 2 && rest.length <= 4 ? out : null;
}

/** "Dr. Jane Q. Roe, PhD" -> { prefix: 'Dr.', core: 'Jane Q. Roe', suffix: 'PhD' } (prefix/suffix written as listed). */
function splitNameAffixes(text) {
    let words = text.replace(/,/g, ' , ').split(' ').filter(Boolean);
    let prefix = '', suffix = '';
    const canonical = (word, list) => list.find(a => a.replace(/\./g, '').toLowerCase() === word.replace(/\./g, '').toLowerCase()) || word;
    if (words.length > 2 && PREFIX_RE.test(words[0])) prefix = canonical(words.shift(), NAME_PREFIXES);
    while (words.length && words[words.length - 1] === ',') words.pop();
    // Credentials after a comma ("Jane Smith, MA, LPC, NCC": real cards 12-08) are the suffix, all of them.
    const creds = credentialTail(words);
    if (creds) { suffix = creds.join(', '); words = words.slice(0, words.length - creds.length * 2); }
    else if (words.length > 2 && SUFFIX_RE.test(words[words.length - 1])) suffix = canonical(words.pop(), NAME_SUFFIXES);
    words = words.filter(w => w !== ',');
    return { prefix, core: words.join(' '), suffix };
}

// Lowercase family-name particles: "Maria de la Cruz", "Jan van der Berg".
const PARTICLES = new Set(['de', 'del', 'della', 'der', 'den', 'di', 'da', 'das', 'dos', 'du', 'la', 'le', 'van', 'von', 'bin', 'ibn', 'al', 'el', 'ter', 'ten']);

/** "JOHN O'BRIEN-SMITH" -> "John O'Brien-Smith": a name printed in capitals is filled the way it is written by hand. */
function nameCase(word) {
    return /[a-z]/.test(word) || /^[A-Z]\.?$/.test(word) ? word : word.toLowerCase().replace(/(^|['\-])([a-z])/g, (m, sep, ch) => sep + ch.toUpperCase());
}

/**
 * Name parts from a name line: 3 words are first, middle, last; 2 words first and last. A family name with particles
 * keeps them ("Maria de la Cruz": Maria / de la Cruz).
 */
function parseName(text) {
    const { prefix, core, suffix } = splitNameAffixes(text);
    const words = core.split(' ').filter(Boolean).map(nameCase);
    const p = words.findIndex((w, i) => i > 0 && i < words.length - 1 && PARTICLES.has(w));
    if (p > 0) return { namePrefix: prefix, firstName: words[0], middleName: words.slice(1, p).join(' '), lastName: words.slice(p).join(' '), nameSuffix: suffix };
    return {
        namePrefix: prefix, firstName: words[0] || '', middleName: words.length > 2 ? words.slice(1, -1).join(' ') : '',
        lastName: words.length > 1 ? words[words.length - 1] : '', nameSuffix: suffix
    };
}

/**
 * 2-3 words, each capitalised letters (allowing . ' -), as names are printed (prefix and suffix aside); or the same in
 * all capitals ("JOHN SMITH"); or up to 5 words when lowercase particles sit between them ("Maria de la Cruz").
 */
function isNameShaped(text) {
    const words = splitNameAffixes(text).core.split(' ');
    const named = words.filter((w, i) => !(i > 0 && i < words.length - 1 && PARTICLES.has(w)));
    if (named.length < 2 || named.length > 3 || words.length > 5) return false;
    // Any alphabet's capitals and small letters, so "Lucía Fernández" and "JOSÉ NÚÑEZ" are names too
    const capitals = named.every(w => /^\p{Lu}[\p{Lu}.'\-]+$/u.test(w) || /^\p{Lu}\.?$/u.test(w)) && named.some(w => w.replace(/\P{Lu}/gu, '').length > 1);
    return capitals || named.every(w => /^\p{Lu}[\p{L}.'\-]*$/u.test(w) && /\p{Ll}/u.test(w) || /^\p{Lu}\.?$/u.test(w));
}

/** Lines that tell you what to do or when ("Open Every Day", "Call Today"): never offered as the company. */
const NOT_A_COMPANY = /^(?:open|call|visit|walk|book|text|email|follow|find|free|now|by appointment|hours|mon|tue|wed|thu|fri|sat|sun)\b/i;

/** A handle whose @ the reader misread: "©jane__doe" or "(@jane__doe" or "@ jane__doe" gives "@jane__doe". */
export function repairHandle(text) {
    return String(text || '').replace(/^(?:[©®]\s?|\(@\s?|@\s+)/, '@');
}

/** "@studiocraft" alone on a line (no dots: "@acme.com" is an email whose name the reader lost). */
const BARE_HANDLE = /^@[A-Za-z0-9_]{2,30}$/;

/**
 * A name with OCR debris after it: "Jane Doe;" or "Jane Doe a Bc" gives "Jane Doe" (or a logo letter in front:
 * "J Jane Q Doe." gives "Jane Q Doe"). Only 2-3 capitalised words
 * followed by marks, or by at most two more words that start with a 1-2 letter lowercase fragment or a mark;
 * "Serving Ohio since 1998" is not a name. '' when the line is not that.
 */
function trimNameDebris(text) {
    if (/[@\d]/.test(text)) return '';
    const words = text.replace(/[;:,.!*'"\\|]+$/, '').split(' ').filter(Boolean);
    // A lone capital in front ("J Dana R Whitlock") is a logo letter the reader picked up: the name is what follows.
    if (words.length >= 3 && /^[A-Z]$/.test(words[0])) {
        const rest = words.slice(1).join(' ');
        if (isNameShaped(rest)) return rest;
    }
    let n = 0;
    while (n < words.length && /^[A-Z][a-zA-Z.'\-]*$/.test(words[n])) n++;
    if (n < 2 || n > 3) return '';
    const rest = words.slice(n);
    if (rest.length > 2 || (rest.length && !/^(?:[a-z]{1,2}|[^A-Za-z0-9]+)$/.test(rest[0]))) return '';
    const name = words.slice(0, n).join(' ').replace(/[;:,!*'"]+$/, '');
    return isNameShaped(name) ? name : '';
}

/**
 * A line without the marks the reader picked up at its edges: "{ Jane Doe |" gives "Jane Doe", "! Acme &" gives "Acme".
 * Marks inside the line, and a "(" or "+" that starts a phone number, stay.
 */
export function edgeMarks(text) {
    return String(text || '').replace(/^[\s{}\[\]|!&~^*`\\<>_=#%]+/, '').replace(/[\s{}\[\]|!&~^*`\\<>_=#%;:,]+$/, '').trim();
}

/** A logo-set company name without the OCR marks in it: "Acme\Works'" gives "Acme Works". */
function stripMarks(text) {
    return text.replace(/[\\|*!'"`~^]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The leading words that spell the domain: "Acme Wor" with acme.com gives "Acme"; otherwise the whole text. */
function trimToDomain(text, domain) {
    if (!domain) return text;
    const words = text.split(' ');
    for (let n = 1; n <= words.length; n++) {
        if (squashName(words.slice(0, n).join(' ')) === squashName(domain)) return words.slice(0, n).join(' ');
    }
    return text;
}

/** A line made of real words (not logo debris such as "ya O/" or "ro. (CET"). */
function isWordy(text) {
    const chars = text.replace(/\s/g, '');
    const letters = (chars.match(/[A-Za-z]/g) || []).length;
    return chars.length >= 3 && letters / chars.length >= 0.8 && /[A-Za-z]{3,}/.test(text) && !/[()\/\\|{}<>]/.test(text);
}

// Pronouns as people write them: two or three of these words joined by slashes, alone on a line (an optional
// "Pronouns:" before them) or in brackets at the end of one.
const PRONOUN = '(?:he|him|his|she|her|hers|they|them|their|theirs|ze|zir|zirs|hir|hirs|xe|xem|xyr|xyrs|ey|em|eir|any|all|ask)';
const PRONOUN_SET = `${PRONOUN}(?:\\s*\\/\\s*${PRONOUN}){1,3}`;
const PRONOUNS_LINE = new RegExp(`^[([]?\\s*(?:pronouns?\\s*[:\\-]?\\s*)?(${PRONOUN_SET})\\s*[)\\]]?$`, 'i');
const PRONOUNS_TAIL = new RegExp(`\\s*[([]\\s*(${PRONOUN_SET})\\s*[)\\]]\\s*$`, 'i');

/** The pronouns in a line ("Pronouns: She / Her" -> "she/her"), or '' when the line is not only pronouns. */
export function pronounsOf(text) {
    const m = String(text || '').trim().match(PRONOUNS_LINE) || String(text || '').match(PRONOUNS_TAIL);
    return m ? m[1].toLowerCase().replace(/\s*\/\s*/g, '/') : '';
}

/** Up to this many one-word lines, one under another, can spell the company. */
export const STACK_MAX_LINES = 4;

/**
 * Joins one-word lines that follow each other (same column) into the first of them when together they spell the
 * domain (in full or by first letters, domainMatches) and no shorter run does; the others are set aside. In place.
 */
export function joinStackedWords(lines, domain, free = (l) => l.role === null) {
    const oneWord = (l) => l && free(l) && /^[A-Za-z&'-]{2,}$/.test(l.text);
    for (let i = 0; i < lines.length; i++) {
        if (!oneWord(lines[i]) || squashName(domain).length < 3) continue;
        // A word that already spells the domain on its own ("NORTH" at north.com) joins only when the run spells it
        // whole ("NORTH" "WIND" at northwind.com) or by its first letters.
        const alone = domainMatches(lines[i].text, domain), dom = squashName(domain);
        for (let k = 2; k <= STACK_MAX_LINES && i + k <= lines.length; k++) {
            const run = lines.slice(i, i + k);
            if (!run.every(l => oneWord(l) && l.column === lines[i].column)) break;
            const text = run.map(l => l.text).join(' ');
            if (!(alone ? squashName(text) === dom || initialsMatch(text, dom) : domainMatches(text, domain))) continue;
            const joined = /[a-z]/.test(text) ? text : titleCaseCaps(text);
            Object.assign(lines[i], { text: joined, body: joined });
            run.slice(1).forEach(l => { l.role = 'ignore'; l.lone = true; });
            break;
        }
    }
}

/** Company name from the web address (preferred) or the email domain, unless it is a personal mail provider. */
function companyDomain(website, email) {
    const fromSite = String(website || '').replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0];
    const fromMail = (String(email || '').split('@')[1] || '');
    for (const [host, from] of [[fromSite, 'web address'], [fromMail, 'email']]) {
        const labels = host.split('.').filter(Boolean);
        if (labels.length < 2) continue;
        const name = labels[labels.length - 2].length <= 3 && labels.length > 2 ? labels[labels.length - 3] : labels[labels.length - 2];
        if (name && !FREE_MAIL.test(name)) return { name, from };
    }
    return { name: '', from: '' };
}

/** Letters and digits only, lowercase, with i/l/1/| alike (OCR swaps them in logos). */
function squashName(s) { return String(s).toLowerCase().replace(/[^a-z0-9]/g, '').replace(/[il1|]/g, 'l'); }

/** "Northwind Systems" matches northwind.com; "Apex Innovations" matches apexinnovations.io. */
function domainMatches(text, domain) {
    const squash = squashName;
    text = text.replace(/^the\s+/i, '');   // "The Home Depot" matches homedepot.com
    const line = squash(text), dom = squash(domain);
    if (!line || !dom) return false;
    const first = squash(text.split(' ')[0]);
    if (line === dom || line.startsWith(dom) || dom.startsWith(line) || (first.length >= 4 && dom.startsWith(first))) return true;
    return initialsMatch(text, dom);
}

/**
 * A domain made of the company's first letters, then the rest spelled out: "Second Wave Recovery" matches swrecovery
 * and swr; "Blue Ridge Home Care" matches brhomecare (real cards 12-08: the company's own line was thrown away because
 * its domain did not spell it). Two words at least, and the first letters only: "S Wave" never matches "swave".
 */
function initialsMatch(text, dom) {
    const words = String(text).split(/[\s&+\-\/]+/).map(squashName).filter(Boolean);
    if (words.length < 2 || dom.length < 2) return false;
    for (let k = 2; k <= words.length; k++) {
        if (words.slice(0, k).map(w => w[0]).join('') + words.slice(k).join('') === dom) return true;
    }
    return false;
}
