/**
 * vCard Generator Engine (vCGE)
 * Copyright (c) 2026 raven575, Herd of Helpers (claude) & gemini
 *
 * Repository: https://github.com/real-raven575/vCGE-Master
 * This source code is licensed under the MIT License found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * vCGE-MOD03 The held photo as binary (HQ-0479 f1, raven575's pick 14:27 UTC 2026-12-10, 🐈 Iris).
 *
 * The photo on the crop step used to be a PNG data URL: the picture as base64 text, about a third bigger than its
 * bytes and copied every time it was handed on. Now it is held as a Blob behind a blob: URL (CSP img-src allows blob:),
 * which the <img> reads straight from memory. A blob: URL lives until it is released, so every place that replaces or
 * drops the photo releases the old one. Nothing is written anywhere: a Blob made this way lives in the page's memory only.
 * A quick lock still seals the photo as text (photoAsDataUrl), so the vault encrypts the pixels, not a pointer.
 */

/** True for a blob: URL this page can release. */
export function isBlobUrl(url) {
    return typeof url === 'string' && url.startsWith('blob:');
}

/** True for a picture the crop step may show: a blob: URL or a data: image (never a web address or markup). */
export function isPhotoUrl(url) {
    return typeof url === 'string' && /^(blob:|data:image\/)/.test(url);
}

/** A Blob with the bytes of a data: URL (base64 or plain), without a fetch (CSP connect-src stays 'self'). */
export function dataUrlToBlob(dataUrl) {
    const comma = dataUrl.indexOf(',');
    const head = dataUrl.slice(5, comma), body = dataUrl.slice(comma + 1);
    const type = head.split(';')[0] || 'application/octet-stream';
    if (!/;base64$/i.test(head)) return new Blob([decodeURIComponent(body)], { type });
    const bin = atob(body);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type });
}

/** The photo as a blob: URL: a data: URL is turned into one; anything else (already a blob: URL, empty) is kept. */
export function toPhotoUrl(src) {
    if (typeof src !== 'string' || !src.startsWith('data:')) return src;
    return URL.createObjectURL(dataUrlToBlob(src));
}

/** Lets go of a blob: URL (its bytes can then be freed); other values are ignored. */
export function releasePhotoUrl(url) {
    if (isBlobUrl(url)) URL.revokeObjectURL(url);
}

/** The loaded picture in `img` as a PNG data URL, drawn once and emptied straight after (for the quick lock's seal). */
export function photoAsDataUrl(img) {
    if (!img || !img.naturalWidth || !img.naturalHeight) return null;
    const c = (img.ownerDocument || document).createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    const url = c.toDataURL('image/png');
    c.width = c.height = 0;
    return url;
}
