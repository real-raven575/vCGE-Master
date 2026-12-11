/**
 * vCard Generator Engine (vCGE)
 * Copyright (c) 2026 raven575, Herd of Helpers (claude) & gemini
 *
 * Repository: https://github.com/real-raven575/vCGE-Master
 * This source code is licensed under the MIT License found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * MOD01 Shell: the Settings padlock (raven575, 21:46:37 UTC 2026-12-10: "lock something so you can't move the slider. And
 * then once you unlock it, then you can move the slider ... I've accidentally changed settings that I didn't mean to because
 * I was trying to scroll"). Built first for the camera sounds (HQ-0479 g11, 🐈 Iris); 🐢 Shutout extends it to every
 * Settings group.
 *
 * raven575 picked "Padlock per control" (21:59:58 UTC 2026-12-10): each switch or slider row is its own `.r5-lockable`.
 * Markup: a row `.r5-lockable` holding a `.r5-padlock` button and its control. Locked (data-locked="1", the start),
 * the row's control is disabled, so a finger scrolling past it, a mouse wheel or a key can't change it. A tap
 * on the padlock unlocks that row only; it locks again by itself after LOCK_IDLE_MS with no change in it, or on lockAll().
 */

export const LOCK_IDLE_MS = 30000;
const CONTROLS = 'input, select, textarea, button:not(.r5-padlock)';
const ICON = { locked: 'lock', open: 'lock-open' };

/** Locks or unlocks one group: its controls, the padlock's pressed state, label and icon. */
export function setLocked(group, locked) {
    group.dataset.locked = locked ? '1' : '0';
    group.querySelectorAll(CONTROLS).forEach(c => { c.disabled = locked; });
    const pad = group.querySelector('.r5-padlock');
    if (!pad) return;
    pad.setAttribute('aria-pressed', String(!locked));
    pad.setAttribute('aria-label', locked ? 'Unlock to change' : 'Lock');
    const use = pad.querySelector('use');
    if (use) use.setAttribute('href', use.getAttribute('href').replace(/#lock(-open)?$/, `#${locked ? ICON.locked : ICON.open}`));
}

/** True while the group is locked. */
export const isLocked = (group) => group.dataset.locked !== '0';

/** Wires every `.r5-lockable` group under `root`: locked at the start, the padlock toggles, idle time locks again. */
export function initSettingLocks(root = document, { idleMs = LOCK_IDLE_MS } = {}) {
    const groups = [...root.querySelectorAll('.r5-lockable')];
    for (const group of groups) {
        if (group._lockWired) continue;
        group._lockWired = true;
        let timer = null;
        const relockLater = () => { clearTimeout(timer); timer = setTimeout(() => setLocked(group, true), idleMs); };
        setLocked(group, true);
        group.querySelector('.r5-padlock')?.addEventListener('click', () => {
            const lock = !isLocked(group);
            setLocked(group, lock);
            if (lock) clearTimeout(timer); else relockLater();
        });
        group.addEventListener('input', relockLater);
        group.addEventListener('change', relockLater);
    }
    return { lockAll: () => groups.forEach(g => setLocked(g, true)) };
}
