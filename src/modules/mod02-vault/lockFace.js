/**
 * vCGE-MOD02: Ghost on the lock screen (cute round V1-V3, raven575 2026-10-21)
 * Created by raven575, Herd of Helpers (claude) & gemini
 *
 * V1: a small Ghost the Raccoon over the PIN box shows one face per digit typed (raven575, 2026-10-22): eyes open but
 * looking away ("not watching"), a paw over one eye, both paws, a wink with an eyebrow raised, then sunglasses. With the
 * right PIN the sunglasses stay on for a moment and the lock screen dissolves (farewell()); a wrong PIN or an emptied box
 * goes back to looking away.
 * V2: the PIN box shows four paw prints, filled one per digit typed; the box itself and what screen readers hear are
 * unchanged (a password field of 4 digits).
 * V3: the lock ring is a ringed raccoon tail: dark bands over the ring, masked by the same countdown, so the bands go
 * as the time runs out (main.js moves both rings).
 * All of it is drawing only: nothing is stored, nothing is announced, no sound, no flashing. Every move is instant and
 * there is no dissolve under "reduce motion" (vault.css), the filled paws differ from empty ones by shape (filled vs outline),
 * not colour, and the plain edition shows none of it (plain dots and the plain ring, as before).
 */
import { PIN_LENGTH } from './sessionPin.js';
import { isShelved } from '../mod01-shell/edition.js';
import { HAND_DRAWN } from '../mod01-shell/handDrawnArt.js';

const $ = (id) => document.getElementById(id);

/** Ghost's face for 0, 1, 2, 3 and 4 digits typed. */
export const FACES = ['away', 'one', 'both', 'wink', 'shades'];

/**
 * raven575's hand-drawn Ghost (CRTV-0149, 2027-01-01), four poses, put in as pictures inside his inline SVG ("Picture
 * inside the SVG", raven575 23:41 UTC 2027-01-01). Which pose each face shows (vault.css): no digits = arms down, 1 = one
 * paw over an eye, 2 = both paws, 3 = the other paw (peeking), 4 = arms down again as the lock screen dissolves. The
 * wink and the sunglasses have no hand-drawn pose yet, so those faces borrow the nearest one.
 */
export const GHOST_POSES = Object.freeze({ away: 'down', one: 'left', both: 'up', wink: 'right', shades: 'down' });

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Puts the hand-drawn poses into Ghost's drawings (lock screen and PIN setup). The vector Ghost stays underneath and
 *  comes back if this never runs; vault.css shows one pose per face. Returns how many drawings got the poses. */
export function drawGhosts(doc = document) {
    let done = 0;
    for (const id of ['vaultGhost', 'quickSetupGhost']) {
        const svg = doc.getElementById(id);
        if (!svg || svg.dataset.drawn === 'on') continue;
        const g = doc.createElementNS(SVG_NS, 'g');
        g.setAttribute('class', 'ghost-drawn');
        for (const pose of ['down', 'left', 'up', 'right']) {
            const img = doc.createElementNS(SVG_NS, 'image');
            img.setAttribute('class', `ghost-pose ghost-pose-${pose}`);
            img.setAttribute('href', HAND_DRAWN[`ghost_${pose}`]);
            for (const [k, v] of [['x', '0'], ['y', '0'], ['width', '160'], ['height', '160']]) img.setAttribute(k, v);
            g.appendChild(img);
        }
        svg.appendChild(g);
        svg.dataset.drawn = 'on';
        done += 1;
    }
    return done;
}
/** How long the sunglasses stay on and the lock screen takes to dissolve (vault.css: 45 % hold, then the fade). */
export const FAREWELL_MS = 1000;

/** Puts one PIN box's paw prints and its pop-up's Ghost in step with the digits typed in it. */
function syncFace(inputId, pawsId, modalId) {
    const input = $(inputId);
    if (!input) return 0;
    const typed = Math.min(PIN_LENGTH, input.value.length);
    const paws = $(pawsId);
    if (paws) paws.dataset.filled = String(typed);
    const modal = $(modalId);
    if (modal) modal.dataset.face = FACES[typed];
    return typed;
}

/** Puts the paws and Ghost's eyes in step with the PIN box. Call after anything sets #vaultPin's value. */
export function syncLockFace() {
    return syncFace('vaultPin', 'vaultPinPaws', 'vaultModal');
}

/**
 * The same faces and paw prints on the Session PIN setup pop-up (raven575 2026-11-13: the old plain pop-up gets Ghost's
 * look). Call after anything sets #sessionPinInput's value.
 */
export function syncSetupFace() {
    return syncFace('sessionPinInput', 'quickSetupPaws', 'quickSetupModal');
}

/**
 * The right PIN: resolves once Ghost's sunglasses have been seen and the lock screen has dissolved (FAREWELL_MS). At once
 * in the plain edition and under "reduce motion", where there is no dissolve. The caller unlocks after it.
 */
export function farewell() {
    const modal = $('vaultModal');
    const still = document.documentElement.dataset.edition === 'plain' || isShelved()
        || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (!modal || still) return Promise.resolve();
    modal.classList.add('vault-dissolve');
    return new Promise((resolve) => setTimeout(resolve, FAREWELL_MS));
}

