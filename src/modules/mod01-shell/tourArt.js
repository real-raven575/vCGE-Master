/**
 * vCGE-MOD01: the tour's pilot art (Creative's CRTV-0059, Plan A: one 160 px character per tour step)
 * Created by raven575, Herd of Helpers (claude) & gemini
 *
 * One slot per pilot, drawn by Creative (🐊 Crayon, CRTV-0059 finals, approved by raven575 2026-11-11). The drawings live in
 * tourArtSvgs.js and their styles in tour-art.css, both made by scripts/tour-art.mjs from Creative's files; a pilot without a
 * drawing (or one that fails safeSvg) shows its emoji. The soft disc behind each takes the theme's
 * --sh-soft. Colours go in fill/stroke attributes, never style="" (the page's CSP drops inline styles); gradients and filters
 * point only inside the drawing (#id). Nothing here is fetched: the art is part of the app's own code.
 * The plain edition shows no pilots, so the tour leaves the slot out there.
 */
import { TOUR_SVGS } from './tourArtSvgs.js';
import { HAND_DRAWN } from './handDrawnArt.js';

/** A hand-drawn pilot (raven575, 2027-01-01) as inline SVG: the tour's soft disc with raven575's drawing as a picture
 *  inside it ("Picture inside the SVG", raven575 23:41 UTC 2027-01-01). The picture is a data: URL in the app's own code. */
export const drawnSvg = (uri) => '<svg viewBox="0 0 160 160">'    // set as innerHTML, where an <svg> needs no xmlns
    + '<circle cx="80" cy="82" r="72" fill="var(--color-soft,#f3ece0)"/>'
    + `<image href="${uri}" x="0" y="0" width="160" height="160"/></svg>`;

export const TOUR_ART = Object.freeze({
    shutout:     { name: 'Shutout the Box Turtle',   emoji: '🐢', svg: drawnSvg(HAND_DRAWN.shutout_wave) },
    iris:        { name: 'Iris the Lynx',            emoji: '🐈', svg: TOUR_SVGS.iris },
    pidge:       { name: 'Pidge the Octopus',        emoji: '🐙', svg: TOUR_SVGS.pidge },
    flipside:    { name: 'Flipside the Chameleon',   emoji: '🦎', svg: TOUR_SVGS.flipside },
    airlock:     { name: 'Airlock the Falcon',       emoji: '🦅', svg: TOUR_SVGS.airlock },
    ghost:       { name: 'Ghost the Raccoon',        emoji: '🦝', svg: drawnSvg(HAND_DRAWN.ghost_down) },
    cornerstone: { name: 'Cornerstone the Elephant', emoji: '🐘', svg: TOUR_SVGS.cornerstone }
});

// A hand-drawn picture inside a drawing: only a WebP or PNG data: URL, with nothing but its place and size beside it.
const DRAWN_IMAGE = /^<image\s+href="data:image\/(?:webp|png);base64,[A-Za-z0-9+/]+={0,2}"(?:\s+(?:x|y|width|height)="[\d.]+")*\s*\/>$/;
const PICTURE_HREF = /href\s*=\s*"data:image\/(?:webp|png);base64,[A-Za-z0-9+/]+={0,2}"/g;

/** Only plain drawing markup is let in: one <svg>, and no script, foreignObject, outside link, event handler, <style> or
 *  SMIL animation (the sway is in tour-art.css, off under reduced motion). The one picture allowed is raven575's
 *  hand-drawn art: an <image> whose only link is a WebP or PNG data: URL (no SVG picture, nothing fetched). */
export function safeSvg(markup) {
    if (typeof markup !== 'string') return false;
    const m = markup.trim();
    const images = m.match(/<\s*image\b[^>]*>/gi) || [];
    const rest = m.replace(PICTURE_HREF, 'href="#picture"');
    return /^<svg[\s>]/i.test(m) && /<\/svg>$/i.test(m)
        && images.every(i => DRAWN_IMAGE.test(i))
        && !/<\s*(script|foreignObject|a|animate\w*|set|style)\b/i.test(m)
        && !/\son\w+\s*=/i.test(m)
        && !/href\s*=\s*["'](?!#)/i.test(rest) && !/url\s*\(\s*(?!["']?#)/i.test(m);    // only links inside the drawing (#id)
}

/** The slot for a pilot (aria-hidden: the step's title and words say it all), or null for no pilot or in plain. */
export function tourArtEl(pilot, doc = document, plain = false) {
    const art = TOUR_ART[pilot];
    if (!art || plain) return null;
    const slot = doc.createElement('div');
    slot.className = 'vcge-tour-art';
    slot.dataset.pilot = pilot;
    slot.setAttribute('aria-hidden', 'true');
    if (safeSvg(art.svg)) { slot.innerHTML = art.svg.trim(); slot.dataset.art = 'svg'; }
    else { slot.textContent = art.emoji; slot.dataset.art = 'emoji'; }
    return slot;
}
