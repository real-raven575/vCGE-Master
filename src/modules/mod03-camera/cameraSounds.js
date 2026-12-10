/**
 * vCard Generator Engine (vCGE)
 * Copyright (c) 2026 raven575, Herd of Helpers (claude) & gemini
 *
 * Repository: https://github.com/real-raven575/vCGE-Master
 * This source code is licensed under the MIT License found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * vCGE-MOD03 Optional camera sounds (HQ-0479 g11, raven575's card "Allow both, off when silent" 14:30:12 UTC 2026-12-10).
 *
 * Two soft sounds beside the shutter click: a lock chime when the card is in the outline and close enough to read, and a
 * paper slide when the photo slides onto the crop step. Made here from tones and noise: no sound file, no internet. Never
 * louder than the shutter click (CLICK_PEAK), never looping, never on their own: each follows something the person did.
 * Settings > Comfort switches them off and sets their volume (snd and vol in vcge_settings). A web page can't read a
 * phone's silent mode: iPhone's silent switch mutes web sounds anyway; on Android the media volume decides.
 */

import { CLICK_PEAK } from './shutterClick.js';

export const CHIME_PEAK = CLICK_PEAK * 0.6;   // at full volume: softer than the click
export const SLIDE_PEAK = CLICK_PEAK * 0.5;
export const CHIME_MS = 320;
export const SLIDE_MS = 260;
// Two rising notes, the second starting as the first fades: "ding-ding", quietly
export const CHIME_NOTES = [{ at: 0, hz: 1046.5 }, { at: 0.09, hz: 1568 }];

/** A soft two-note chime at `level` (0 to 1); false (silent) when there is no sound, it is off, or the browser refuses. */
export function playLockChime(ac, level) {
    if (!ac || !(level > 0)) return false;
    try {
        const t0 = ac.currentTime, peak = CHIME_PEAK * Math.min(1, level);
        for (const note of CHIME_NOTES) {
            const start = t0 + note.at, end = start + CHIME_MS / 1000;
            const tone = ac.createOscillator(), gain = ac.createGain();
            tone.type = 'sine'; tone.frequency.value = note.hz;
            gain.gain.setValueAtTime(0, start);
            gain.gain.linearRampToValueAtTime(peak, start + 0.01);
            gain.gain.exponentialRampToValueAtTime(0.0001, end);
            tone.connect(gain); gain.connect(ac.destination);
            tone.start(start); tone.stop(end);
        }
        return true;
    } catch {
        return false;
    }
}

/** A soft paper slide (noise swept from bright to dull) at `level` (0 to 1); false when silent, as above. */
export function playPaperSlide(ac, level) {
    if (!ac || !(level > 0)) return false;
    try {
        const t0 = ac.currentTime, rate = ac.sampleRate, end = t0 + SLIDE_MS / 1000;
        const noise = ac.createBuffer(1, Math.ceil(rate * SLIDE_MS / 1000), rate);
        const data = noise.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        const source = ac.createBufferSource(), band = ac.createBiquadFilter(), gain = ac.createGain();
        source.buffer = noise; source.loop = false;
        band.type = 'lowpass'; band.Q.value = 0.7;
        band.frequency.setValueAtTime(3000, t0);
        band.frequency.exponentialRampToValueAtTime(700, end);
        gain.gain.setValueAtTime(0, t0);
        gain.gain.linearRampToValueAtTime(SLIDE_PEAK * Math.min(1, level), t0 + 0.06);
        gain.gain.exponentialRampToValueAtTime(0.0001, end);
        source.connect(band); band.connect(gain); gain.connect(ac.destination);
        source.start(t0); source.stop(end);
        return true;
    } catch {
        return false;
    }
}
