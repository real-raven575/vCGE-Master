/**
 * vCard Generator Engine (vCGE)
 * Copyright (c) 2026 raven575, Herd of Helpers (claude) & gemini
 *
 * Repository: https://github.com/real-raven575/vCGE-Master
 * This source code is licensed under the MIT License found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * vCGE-MOD03: the check after a Scan snaps to the card (raven575, 16:59 UTC 2026-12-28: "there should be a confirmation
 * once it snaps the picture; you should be able to either continue or adjust those corners"). The crop step shows the
 * card as it will be read, cropped and straightened, with "Looks good" (read it) and "Adjust corners" (the corners on
 * the photo, to drag). Looks good plays Creative's "into the box" finish (HQ-0481 o8: the card settles into a box in
 * four steps over 0.8 s, once; with reduced motion it simply goes) and then reads. Quick Scan keeps its one press
 * (raven575, 11-24): its check step is the phone's own new-contact screen, so it never shows this.
 */

export const INTO_BOX_MS = 800;

/** Wires the check: `els` are the panel, preview image, two buttons and the crop step around them. */
export function createSnapConfirm(els, { onOk, onAdjust, reducedMotion = () => false, wait = (ms) => new Promise(r => setTimeout(r, ms)) } = {}) {
    const { panel, preview, okBtn, adjustBtn, host } = els;
    let busy = false;
    const open = () => !!panel && !panel.classList.contains('hidden');
    const hide = () => {
        if (!panel) return;
        panel.classList.add('hidden');
        panel.classList.remove('into-box');
        if (host) host.classList.remove('confirming');
        if (preview) preview.removeAttribute('src');                // no copy of the card left behind
        busy = false;
    };
    const show = (url) => {
        if (!panel || !url) return false;
        if (preview) preview.src = url;
        panel.classList.remove('hidden', 'into-box');
        if (host) host.classList.add('confirming');
        if (okBtn && okBtn.focus) okBtn.focus({ preventScroll: true });
        return true;
    };
    if (okBtn) okBtn.addEventListener('click', async () => {
        if (busy || !open()) return;
        busy = true;
        if (!reducedMotion()) { panel.classList.add('into-box'); await wait(INTO_BOX_MS); }
        hide();
        if (onOk) onOk();
    });
    if (adjustBtn) adjustBtn.addEventListener('click', () => { if (!open()) return; hide(); if (onAdjust) onAdjust(); });
    return { show, hide, isOpen: open };
}
