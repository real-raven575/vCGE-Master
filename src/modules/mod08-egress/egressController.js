/**
 * vCGE-MOD08: Export ("Airlock") controller (egressController.js)
 * Created by raven575, Herd of Helpers (claude) & gemini
 *
 * The one hatch out. Every outbound action starts with a button press on the Share card: the .vcf file, the share sheet,
 * Copy, the QR PNG (styled in the Export QR pop-up, exportDialogs.js), Print / PDF (the 6 x 3.5 in sheet, print.css),
 * Email and SMS. Nothing goes to the clipboard unless the user taps Copy: the system clipboard outlives the app's wipes.
 * Files are named after the contact: the full name, else the company, else "Contact" ("Jane Doe.vcf", "Jane Doe QR.png").
 * A logo chosen for the QR can go onto the card too: it is written to the Vault's logo slot (the card view reads it
 * there), never handed to another module.
 */

import { globalEventBus, Events } from '../../share/eventBus.js';
import { PHONE_TYPES, EMAIL_TYPES, WEBSITE_TYPES } from '../../share/contactOptions.js';
import { foldVCardLines } from '../../share/vcardFormatter.js';

export const FILE_NAME_MAX = 80;         // characters of the name part, before the suffix
export const PRINT_QR_PX = 600;          // the QR drawn for the print sheet (1.5 in on paper)
export const PRINT_PAGE_IN = { width: 6, height: 3.5, margin: 0.3 };   // print.css's @page; the height grows to fit
export const PRINT_IMAGE_WAIT_MS = 3000;   // longest wait for the sheet's pictures before the print dialog opens anyway

/**
 * Resolves once every picture in the sheet is decoded, or failed, or the wait is over. A picture set from a data URL
 * is decoded later, not at once: the print dialog opened right after drew the QR's 1.5 in box empty (raven575's
 * PDF on 2026-11-10 had the card and a blank square). Never rejects: a picture that cannot load must not stop printing.
 */
export function picturesReady(root, waitMs = PRINT_IMAGE_WAIT_MS) {
    const pictures = root && root.querySelectorAll ? [...root.querySelectorAll('img')] : [];
    const one = (img) => {
        if (img.complete && img.naturalWidth > 0) return Promise.resolve();
        if (typeof img.decode === 'function') return img.decode().catch(() => {});
        return new Promise(done => { img.addEventListener('load', done, { once: true }); img.addEventListener('error', done, { once: true }); });
    };
    if (!pictures.length) return Promise.resolve();
    let timer;
    return Promise.race([
        Promise.all(pictures.map(one)),
        new Promise(done => { timer = setTimeout(done, waitMs); })
    ]).then(() => { clearTimeout(timer); });
}

/** The page height (inches) for a print sheet this tall (CSS px, 96 per inch): 3.5 in, or more when the card grows. */
/** The QR's width on the sheet (Export QR's print size, in cm) when none is given: Checkers' default. */
export const PRINT_QR_CM = 3.5;

/**
 * The page width in inches for a QR printed qrCm wide: 6 in as before, wider (rounded up to 0.01 in) when the code and
 * its column no longer fit beside the 3.5 in card (the column is at least 1.5 in, so the name under the code fits).
 */
export function printPageWidth(qrCm = PRINT_QR_CM) {
    const column = Math.max(1.5, qrCm / 2.54);
    const needed = Math.ceil((3.5 + 0.3 + column + 2 * PRINT_PAGE_IN.margin) * 100) / 100;
    return Math.max(PRINT_PAGE_IN.width, needed);
}

export function printPageHeight(sheetPx) {
    const needed = Math.ceil((sheetPx / 96 + 2 * PRINT_PAGE_IN.margin) * 100) / 100;
    return Math.max(PRINT_PAGE_IN.height, needed);
}

const typeLabel = (types, type) => (types.find(([value]) => value === type) || [, type || 'Other'])[1];

// Labels for the readable summary (SMS, email body, text share): what each line is, in plain words.
const phoneLabel = (type) => ({ workFax: 'Work fax', homeFax: 'Home fax', pager: 'Pager' })[type] || `${typeLabel(PHONE_TYPES, type)} phone`;
const emailLabel = (type) => `${typeLabel(EMAIL_TYPES, type)} email`;
const websiteLabel = (type) => ({ work: 'Work website', personal: 'Personal website', other: 'Website' })[type] || typeLabel(WEBSITE_TYPES, type);
const addressLabel = (type) => ({ work: 'Work address', home: 'Home address' })[type] || 'Address';
// Two spaces after each colon leave room to start a touch selection on the value alone.
const SUMMARY_GAP = ':  ';

/**
 * A file name part safe on every system: path separators, the characters Windows forbids and control characters are
 * dropped, runs of spaces become one, leading and trailing dots and spaces go, and it is cut to FILE_NAME_MAX. Spaces
 * stay ("Jane Doe"). Empty after all that gives the fallback.
 */
export function safeFileName(name, fallback = 'Contact') {
    const cleaned = String(name || '')
        .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^[. ]+|[. ]+$/g, '')
        .slice(0, FILE_NAME_MAX)
        .trim();
    return cleaned || fallback;
}

// Every outbound action is announced on the bus so the shell can show a complete egress audit trail. Signals only
// (Commandment 6): the method and flags, never a file name, name, number or any other part of the contact.
/** The vCard without its PHOTO property (the line and its folded continuation lines). */
export function withoutPhoto(vcard) {
    return vcard.replace(/^PHOTO[;:].*(?:\r?\n[ \t].*)*\r?\n?/gm, '');
}

function audit(method, detail = {}) {
    globalEventBus.publish(Events.EXPORT_DISPATCHED, { module: 'vCGE-MOD08', method, timestamp: Date.now(), ...detail });
}

/**
 * The Android app's bridge (MainActivity.kt's "vcgeAndroid"), or null in a browser or the desktop app. Its WebView opens
 * no mailto:/sms: link, share menu, download or print screen by itself, so those go through the bridge.
 * @param {string} method  the bridge method the caller needs
 */
export function androidBridge(method) {
    const bridge = typeof window !== 'undefined' ? window.vcgeAndroid : null;
    return bridge && typeof bridge[method] === 'function' ? bridge : null;
}

function clickDownload(href, filename) {
    const link = document.createElement('a');
    link.href = href;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
}

export class EgressController {
    constructor() {
        this.currentVCard = "";
        this.contactData = {};
        this.qrReal = false;
        this.hasDetails = false;
        this.vault = null;          // this module's Vault handle (write: logo), set by the controller
    }

    /** The Vault handle for this module (mod08 rights). The logo for the card goes through it. */
    setVault(handle) {
        this.vault = handle;
    }

    /**
     * Updates the active vCard payload and associated contact details.
     * qrReal: false when the QR canvas holds a placeholder (MOD07), so it is never exported or printed.
     * hasDetails: MOD07's test for a card worth sharing; false for an empty card, which is not printed or saved as a QR.
     */
    setPayload(vcardString, contactAttributes, { qrReal = false, hasDetails = false } = {}) {
        // Files and shares carry the folded text (long lines such as PHOTO wrapped at 75 octets, CRLF at the end).
        this.currentVCard = vcardString ? foldVCardLines(vcardString) : '';
        this.contactData = contactAttributes || {};
        this.qrReal = qrReal;
        this.hasDetails = hasDetails;
        this.renderFileHint();
    }

    /** True when the card has nothing worth sharing yet (the same test that gives the QR its blank placeholder). */
    isEmpty() {
        return !this.currentVCard || !this.hasDetails;
    }

    // ---- Names ----------------------------------------------------------------------------------------------------

    /** The contact's name as people read it: prefix, first, middle, last, then ", suffix". "Contact" when there is none. */
    displayName() {
        const c = this.contactData;
        const name = [c.namePrefix, c.firstName, c.middleName, c.lastName].filter(Boolean).join(' ');
        return (name + (c.nameSuffix ? `, ${c.nameSuffix}` : '')) || 'Contact';
    }

    /** What files are named after: the full name, else the company, else "Contact". */
    baseName() {
        const c = this.contactData;
        const hasName = [c.namePrefix, c.firstName, c.middleName, c.lastName, c.nameSuffix].some(v => String(v || '').trim());
        if (hasName) return this.displayName();
        return String(c.organization || '').trim() || 'Contact';
    }

    /** A file name for this contact: the safe base name plus a suffix, for example ".vcf" or " QR.png". */
    fileName(suffix) {
        return `${safeFileName(this.baseName())}${suffix}`;
    }

    // The Share card names the files in its rows (0.8): "Jane Doe.vcf goes to your Downloads", "Jane Doe QR.png, …".
    renderFileHint() {
        if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
        const vcf = document.getElementById('shareVcfName'), qr = document.getElementById('shareQrName');
        if (vcf) vcf.textContent = this.fileName('.vcf');
        if (qr) qr.textContent = this.fileName(' QR.png');
    }

    // ---- The hatch ------------------------------------------------------------------------------------------------

    /**
     * Triggers the native OS Share Sheet. There is no automatic clipboard fallback: copying is its own button (copyVCard).
     * Where the browser shares files (iPhone, iPad, Mac Safari) the .vcf goes alone: a text alongside it arrives as a
     * second file ("….txt") in Files, Drive and mail. Android Chrome and desktop browsers refuse .vcf files, so there
     * the readable summary is shared as text (the raw vCard is no use in a message) and the caller says how to get the
     * contact file instead.
     */
    async triggerQuickShare() {
        if (!this.currentVCard) return false;

        // The Android app: the .vcf goes to Android's share menu.
        const android = androidBridge('shareContact');
        if (android) {
            const opened = android.shareContact(this.currentVCard, this.fileName('.vcf'), `Contact: ${this.displayName()}`) === true;
            audit('android_share', { opened });
            return opened ? { success: true, method: 'android_file' } : { success: false, reason: 'share_failed' };
        }

        if (navigator.share) {
            try {
                const file = this.vcfFile();

                if (navigator.canShare && navigator.canShare({ files: [file] })) {
                    await navigator.share({ title: this.baseName(), files: [file] });
                    audit('share_file');
                    return { success: true, method: 'native_file' };
                }

                await navigator.share({ title: `Contact: ${this.displayName()}`, text: this.contactSummary() });
                audit('share_text');
                return { success: true, method: 'native_text' };
            } catch (error) {
                if (error.name === 'AbortError') return { success: false, reason: 'cancelled' };
                return { success: false, reason: 'share_failed' };
            }
        }
        return { success: false, reason: 'share_unavailable' };
    }

    /**
     * The read report (MOD04 readReport.js) goes out the same hatch, only when the user presses Send read report: the
     * share menu as a .json file, or as text where files can't be shared, or copied when the device has no share menu.
     */
    async shareReadReport(text, fileName) {
        if (!text) return { success: false, reason: 'empty' };
        if (navigator.share) {
            try {
                const file = new File([text], fileName, { type: 'application/json' });
                if (navigator.canShare && navigator.canShare({ files: [file] })) {
                    await navigator.share({ title: 'vCGE read report', files: [file] });
                    audit('read_report_file');
                    return { success: true, method: 'file' };
                }
                await navigator.share({ title: 'vCGE read report', text });
                audit('read_report_text');
                return { success: true, method: 'text' };
            } catch (error) {
                if (error && error.name === 'AbortError') return { success: false, reason: 'cancelled' };
            }
        }
        try {
            await navigator.clipboard.writeText(text);
            audit('read_report_copy');
            return { success: true, method: 'copy' };
        } catch (e) {
            return { success: false, reason: 'share_unavailable' };
        }
    }

    /**
     * Copies the vCard text to the system clipboard, only when the user taps Copy. The clipboard is outside the app,
     * so the wipe cannot clear it: the caller tells the user so.
     */
    async copyVCard() {
        if (!this.currentVCard) return { success: false, reason: 'empty' };
        try {
            await navigator.clipboard.writeText(this.currentVCard);
        } catch (e) {
            return { success: false, reason: 'clipboard_unavailable' };
        }
        audit('clipboard');
        return { success: true, method: 'clipboard' };
    }

    /**
     * Generates a direct .vcf file download blob URL.
     */
    generateDownloadBlob() {
        const blob = new Blob([this.currentVCard], { type: 'text/vcard;charset=utf-8' });
        const filename = this.fileName('.vcf');
        const url = URL.createObjectURL(blob);
        return { url, filename };
    }

    /**
     * Saves the current vCard as a .vcf file (true), or in the Android app hands it to Contacts ('contacts' or 'failed').
     */
    downloadVcf() {
        if (!this.currentVCard) return false;
        // The Android app: its WebView cannot download files, so the card goes to the phone's Contacts app instead
        // (MainActivity.kt's "vcgeAndroid"). 'contacts' when Contacts opened, 'failed' when it could not.
        const android = androidBridge('addContact');
        if (android) {
            const opened = android.addContact(this.currentVCard, this.fileName('.vcf')) === true;
            audit('android_contact', { opened });
            return opened ? 'contacts' : 'failed';
        }
        const { url, filename } = this.generateDownloadBlob();
        clickDownload(url, filename);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        audit('download_vcf');
        return true;
    }

    /**
     * The fields for the phone's own new-contact screen (Android ACTION_INSERT, MainActivity.kt newContact): the name as
     * people read it, company, title, notes, the address as lines, and every phone, email and website with its type.
     */
    newContactFields() {
        const c = this.contactData || {};
        const text = (v) => String(v || '').trim();
        const hasName = [c.namePrefix, c.firstName, c.middleName, c.lastName, c.nameSuffix].some(text);
        const street = [text(c.street), [c.unitType, c.unitNumber].map(text).filter(Boolean).join(' ')].filter(Boolean).join(' ');
        const town = [text(c.city), [c.state, c.zip].map(text).filter(Boolean).join(' ')].filter(Boolean).join(', ');
        const country = text(c.country) === 'United States' ? '' : text(c.country);
        const list = (key) => (Array.isArray(c[key]) ? c[key] : []).filter(e => e && text(e.value)).map(e => ({ type: text(e.type) || 'other', value: text(e.value) }));
        return {
            name: hasName ? this.displayName() : '', organization: text(c.organization), jobTitle: text(c.jobTitle), notes: text(c.notes),
            address: [street, town, country].filter(Boolean).join('\n'), addressType: text(c.addressType),
            phones: list('phones'), emails: list('emails'), websites: list('websites')
        };
    }

    /**
     * Quick Scan's hand-off (the one hatch, like Save .vcf): in the Android app the phone's own Create contact screen opens
     * filled in ('contacts'); anywhere else, or if that screen could not open, the .vcf goes out as Save .vcf does.
     */
    newContact() {
        if (!this.currentVCard) return false;
        const android = androidBridge('newContact');
        if (android) {
            const opened = android.newContact(JSON.stringify(this.newContactFields())) === true;
            audit('android_new_contact', { opened });
            if (opened) return 'contacts';
        }
        return this.downloadVcf();
    }

    /**
     * Saves a canvas (the QR code, styled in the pop-up) as a PNG file. Refused for a blank card and for a canvas that
     * holds no scannable code.
     * @param {HTMLCanvasElement} canvas
     * @param {{ real?: boolean, filename?: string }} [options]  real: whether the canvas holds a real code (default: the on-screen QR's state)
     * @returns {{ success: boolean, reason?: 'empty' | 'qr_too_large', filename?: string }}
     */
    exportQRPNG(canvas, { real = this.qrReal, filename = this.fileName(' QR.png') } = {}) {
        if (this.isEmpty()) return { success: false, reason: 'empty' };
        if (!canvas || !real) return { success: false, reason: 'qr_too_large' };
        // The Android app: the WebView cannot download, so the picture goes to Downloads through the bridge.
        const android = androidBridge('savePng');
        if (android) {
            const saved = android.savePng(canvas.toDataURL('image/png').split(',')[1], filename) === true;
            audit('android_png', { saved });
            return saved ? { success: true, filename } : { success: false, reason: 'save_failed' };
        }
        clickDownload(canvas.toDataURL('image/png'), filename);
        audit('export_png');
        return { success: true, filename };
    }

    /**
     * "Also use this logo on my card": the logo chosen for the QR goes into the Vault's logo slot, where the card view
     * picks it up. Nothing is handed to another module. False when there is no Vault handle or the Vault refused it.
     * @param {{ photo: string, display: string }} logo  the prepared logo: the square JPEG for the vCard and the card copy
     */
    offerLogoToCard(logo) {
        if (!this.vault || !logo || !logo.photo) return false;
        return this.vault.put('logo', { photo: logo.photo, display: logo.display || logo.photo }) === true;
    }

    /**
     * The contact as readable lines (for SMS, the email body and a text share): name, title and company each on a line,
     * then labelled details ("Work phone:  …", "Work email:  …", "Work website:  …", "Work address:  …").
     */
    contactSummary() {
        const c = this.contactData;
        const street = [c.street, [c.unitType, c.unitNumber].filter(Boolean).join(' ')].filter(Boolean).join(', ');
        // A country alone (the form fills one in) is not an address, as in the .vcf: the card says "No address provided".
        const placed = [street, c.city, c.state, c.zip].some(Boolean);
        const address = placed && [street, c.city, [c.state, c.zip].filter(Boolean).join(' '), c.country].filter(Boolean).join(', ');
        const line = (label, value) => `${label}${SUMMARY_GAP}${value}`;
        return [
            this.displayName(),
            c.jobTitle,
            c.organization,
            ...(c.phones || []).filter(p => p.value).map(p => line(phoneLabel(p.type), p.value)),
            ...(c.emails || []).filter(e => e.value).map(e => line(emailLabel(e.type), e.value)),
            ...(c.websites || []).filter(w => w.value).map(w => line(websiteLabel(w.type), w.value)),
            address && line(addressLabel(c.addressType), address)
        ].filter(Boolean).join('\n');
    }

    vcfFile() {
        return new File([this.currentVCard], this.fileName('.vcf'), { type: 'text/vcard' });
    }

    /**
     * The email body leaves the PHOTO (logo) out: as base64 it made the mailto: link 10-20 KB, which Android Chrome's
     * hand-off to the mail app drops (raven575 test 2026-10-22). The .vcf file and the share sheet still carry it.
     */
    mailtoUrl() {
        const { subject, body } = this.emailParts();
        return `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    }

    /** The email's subject and body (the body leaves the PHOTO out, see mailtoUrl). */
    emailParts() {
        return {
            subject: `Contact: ${this.displayName()}`,
            body: `${this.contactSummary()}\n\nTo add this contact, save the text below as a .vcf file (or use the .vcf button in vCGE):\n\n${withoutPhoto(this.currentVCard)}`
        };
    }

    smsUrl() {
        return `sms:?body=${encodeURIComponent(this.contactSummary())}`;
    }

    navigate(url) {
        window.location.href = url;
    }

    /**
     * Whether Email and Text can attach the .vcf file here (raven575's phone run, 2026-11-16: "attach .vcf" or "inline
     * text", the person's choice): the Android app always can; a browser only where it shares files (iPhone, iPad, Mac
     * Safari). Android Chrome and desktop browsers refuse .vcf files, and mailto: and sms: links carry no attachments.
     */
    canAttachFile() {
        if (androidBridge('emailFile') && androidBridge('smsFile')) return true;
        if (!this.currentVCard || !navigator.canShare || !navigator.share) return false;
        try { return navigator.canShare({ files: [this.vcfFile()] }); } catch (e) { return false; }
    }

    /** Shares the .vcf through the device's share sheet, with the readable details beside it (the person picks the app). */
    async shareAttachment(kind) {
        try {
            await navigator.share({ title: `Contact: ${this.displayName()}`, text: this.contactSummary(), files: [this.vcfFile()] });
            audit(`${kind}_attachment`);
            return { success: true, method: 'attachment' };
        } catch (error) {
            if (error.name === 'AbortError') return { success: false, reason: 'cancelled' };
            return { success: false, reason: 'share_failed' };
        }
    }

    /**
     * Email. attach: the .vcf goes as an attachment the recipient taps to import, with the readable details in the body
     * (the Android app opens a mail app; a browser that shares files opens its share sheet); where a file cannot go, the
     * answer says so (reason 'no_attach') and nothing opens. Inline text: the mail app opens with the readable details
     * and the vCard text (a mailto: link cannot carry attachments).
     */
    async triggerEmailShare({ attach = false } = {}) {
        if (!this.currentVCard) return false;
        const { subject, body } = this.emailParts();
        if (attach) {
            const android = androidBridge('emailFile');
            if (android) {
                const opened = android.emailFile(this.currentVCard, this.fileName('.vcf'), subject, this.contactSummary()) === true;
                audit('email_attachment', { opened });
                return opened ? { success: true, method: 'android_email_file' } : { success: false, reason: 'no_app' };
            }
            if (!this.canAttachFile()) return { success: false, reason: 'no_attach' };
            return this.shareAttachment('email');
        }
        // The Android app: its WebView cannot open mailto: (it showed "Webpage not available" in place of vCGE).
        const android = androidBridge('email');
        if (android) {
            const opened = android.email(subject, body) === true;
            audit('email', { opened });
            return opened ? { success: true, method: 'android_email' } : { success: false, reason: 'no_app' };
        }
        this.navigate(this.mailtoUrl());
        audit('email');
        return { success: true, method: 'mailto' };
    }

    /**
     * Text message. attach: the .vcf goes with the readable details (the Android app opens the messaging app as a picture
     * message; a browser that shares files opens its share sheet), else reason 'no_attach'. Inline text: the readable
     * summary (every phone, email, website and the address) in a new text.
     */
    async triggerSmsShare({ attach = false } = {}) {
        if (!this.currentVCard) return false;
        if (attach) {
            const android = androidBridge('smsFile');
            if (android) {
                const opened = android.smsFile(this.currentVCard, this.fileName('.vcf'), this.contactSummary()) === true;
                audit('sms_attachment', { opened });
                return opened ? { success: true, method: 'android_sms_file' } : { success: false, reason: 'no_app' };
            }
            if (!this.canAttachFile()) return { success: false, reason: 'no_attach' };
            return this.shareAttachment('sms');
        }
        // The Android app: its WebView cannot open sms: either.
        const android = androidBridge('sms');
        if (android) {
            const opened = android.sms(this.contactSummary()) === true;
            audit('sms', { opened });
            return opened ? { success: true, method: 'android_sms' } : { success: false, reason: 'no_app' };
        }
        this.navigate(this.smsUrl());
        audit('sms');
        return { success: true, method: 'sms' };
    }

    /**
     * Print / Save as PDF: one 6 x 3.5 in page (print.css) with the card front at business-card size (3.5 x 2 in or taller)
     * on the left and the QR code (its print size) to its right. Themed keeps the card's colours and finish (copied onto
     * the print copy, which inherits nothing once it leaves the card); Black & White is white paper and dark ink.
     * When the contact is too big for a QR code the right side says so instead of showing an unscannable code.
     * A card with more lines than 2 in holds grows taller instead of cutting them off: the sheet is measured off screen
     * with the print layout and the page is made tall enough (an @page rule in a constructed style sheet, which the
     * CSP allows). Browsers that ignore @page sizes (iOS prints on letter paper) still get the whole card.
     * The copies are rebuilt on each print and kept in the hidden #printSheet until the next print, idle purge or lock:
     * clearing them on 'afterprint' is unsafe, as some browsers (Android) fire it before the PDF is rendered.
     * A blank card is not printed.
     * Only when the user ticks "Name the PDF after the contact" (nameFile) is the PDF named like the other files
     * ("Jane Doe.pdf"): browsers take the PDF's name from the page title, so the title holds the file name while printing
     * and goes back on 'afterprint', the next tap or key, or the next clear (idle purge, lock, wipe). The browser may keep
     * the title in its history, which is why it is opt-in each time. (Android fires 'afterprint' early: its PDF may keep
     * the app's name.)
     * @param {{ themed?: boolean, qrCanvas?: HTMLCanvasElement|null, nameFile?: boolean }} [options]
     *   qrCanvas: the code drawn in the chosen colours (null when none fits); the themed one falls back to black on
     *   white inside MOD07 when the theme's contrast is too low, which the caller reports.
     * The print dialog opens only once the sheet's pictures (the QR, a logo on the card) are decoded (picturesReady), so
     * the PDF never shows an empty square where the QR goes. A clear (idle purge, lock, wipe) during that wait cancels.
     * @returns {Promise<{ success: boolean, reason?: 'empty'|'cleared', pageHeightIn?: number }>}
     */
    async triggerPhysicalPrint({ themed = false, qrCanvas = null, nameFile = false, qrCm = PRINT_QR_CM, content = 'both' } = {}) {
        if (this.isEmpty()) return { success: false, reason: 'empty' };
        // content (raven575, 2026-11-15): 'both' (the card with its QR beside it), 'card' (the card alone) or 'qr' (the
        // QR alone, with the name under it). A QR-only page with no code that fits is refused rather than printed empty.
        if (content === 'qr' && !qrCanvas) return { success: false, reason: 'qr_too_large' };
        const sheet = document.getElementById('printSheet'), front = document.getElementById('cardFront');
        if (sheet && front) {
            const frontCopy = front.cloneNode(true);
            [frontCopy, ...frontCopy.querySelectorAll('[id]')].forEach(el => el.removeAttribute('id'));
            frontCopy.classList.add('print-card', themed ? 'print-themed' : 'print-bw');
            if (themed) {
                // The card's theme lives in variables on its flipper; the copy stands alone, so it carries its own.
                const style = getComputedStyle(front);
                ['--card-bg', '--card-ink', '--card-accent'].forEach(v => {
                    const value = style.getPropertyValue(v).trim();
                    if (value) frontCopy.style.setProperty(v, value);
                });
                const flipper = front.parentElement;
                if (flipper && flipper.dataset && flipper.dataset.theme) frontCopy.dataset.theme = flipper.dataset.theme;
                // The finish (texture, its strength and blur) lives on the flipper too: the copy carries it, so the PDF
                // shows the paper as on screen, not a flat colour (raven575 2026-11-11, CRTV-0061).
                if (flipper && flipper.dataset && flipper.dataset.finish) {
                    frontCopy.dataset.finish = flipper.dataset.finish;
                    const look = getComputedStyle(flipper);
                    ['--finish-a', '--finish-blur'].forEach(v => {
                        const value = look.getPropertyValue(v).trim();
                        if (value) frontCopy.style.setProperty(v, value);
                    });
                }
            }
            const side = document.createElement('div');
            side.className = `print-qr${themed ? ' print-themed' : ' print-bw'}`;
            if (qrCanvas) {
                const qr = document.createElement('img');
                qr.src = qrCanvas.toDataURL('image/png');
                qr.alt = 'vCard QR code';
                side.append(qr);
            } else {
                const note = document.createElement('p');
                note.className = 'print-qr-note';
                note.textContent = 'Too much information for one QR code';
                side.append(note);
            }
            const name = document.createElement('p');
            name.textContent = this.displayName();
            side.append(name);
            sheet.replaceChildren(...(content === 'qr' ? [side] : content === 'card' ? [frontCopy] : [frontCopy, side]));
            sheet.dataset.content = content;
            // Export QR's print size: the code is drawn qrCm wide (print.css reads the variable), the page widens to fit
            sheet.style.setProperty('--print-qr-size', `${qrCm}cm`);
            sheet.style.setProperty('--print-qr-column', `${Math.max(1.5, qrCm / 2.54).toFixed(3)}in`);
        }
        if (sheet) {
            const filled = sheet.firstChild;
            await picturesReady(sheet);
            if (sheet.firstChild !== filled) return { success: false, reason: 'cleared' };
        }
        const pageWidthIn = printPageWidth(qrCm);
        const pageHeightIn = sheet ? this.fitPrintPage(sheet, pageWidthIn) : PRINT_PAGE_IN.height;
        audit('print', { themed });
        // The Android app: window.print() does nothing in its WebView, so Android's own print screen opens through the
        // bridge; the job name is the PDF's name, so no page title is changed.
        const android = androidBridge('print');
        if (android) {
            if (android.print(nameFile ? this.fileName('') : 'vCGE card') !== true) return { success: false, reason: 'no_print' };
            return { success: true, pageHeightIn, pageWidthIn };
        }
        if (nameFile) this.setPrintTitle(this.fileName(''));
        window.print();
        return { success: true, pageHeightIn, pageWidthIn };
    }

    /** Measures the filled sheet with the print layout (off screen) and sizes the page to it. Returns the page height. */
    fitPrintPage(sheet, width = PRINT_PAGE_IN.width) {
        sheet.classList.add('print-measure');
        const height = printPageHeight(sheet.getBoundingClientRect().height);
        sheet.classList.remove('print-measure');
        this.setPrintPageSize(width, height);
        return height;
    }

    setPrintPageSize(width, height) {
        if (typeof CSSStyleSheet === 'undefined' || !('adoptedStyleSheets' in document)) return;
        if (!this.pageSheet) {
            this.pageSheet = new CSSStyleSheet();
            document.adoptedStyleSheets = [...document.adoptedStyleSheets, this.pageSheet];
        }
        this.pageSheet.replaceSync(height > PRINT_PAGE_IN.height || width > PRINT_PAGE_IN.width
            ? `@media print { @page { size: ${width}in ${height}in; margin: ${PRINT_PAGE_IN.margin}in; } }` : '');
    }

    /** The page title becomes the PDF's name until printing ends (afterprint), the next tap or key, or the next clear. */
    setPrintTitle(name) {
        this.restorePrintTitle();
        this.savedTitle = document.title;
        document.title = name;
        this.titleRestorer = () => this.restorePrintTitle();
        window.addEventListener('afterprint', this.titleRestorer);
        ['pointerdown', 'keydown'].forEach(type => window.addEventListener(type, this.titleRestorer, true));
    }

    restorePrintTitle() {
        if (this.savedTitle == null) return;
        document.title = this.savedTitle;
        this.savedTitle = null;
        window.removeEventListener('afterprint', this.titleRestorer);
        ['pointerdown', 'keydown'].forEach(type => window.removeEventListener(type, this.titleRestorer, true));
    }

    clearPrintSheet() {
        this.restorePrintTitle();
        const sheet = document.getElementById('printSheet');
        if (sheet) sheet.replaceChildren();
        if (this.pageSheet) this.pageSheet.replaceSync('');
    }
}

// Instantiate and export default singleton
export const egressController = new EgressController();
