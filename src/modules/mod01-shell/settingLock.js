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
 * raven575 picked "Padlock per control" (21:59:58 UTC 2026-12-10), then narrowed it (17:54 UTC 2026-12-15: "Settings in vCGE
 * don't need locks unless there is a dial or slider"): only a slider or dial row is a `.r5-lockable`; switches, drop-downs
 * and buttons change with one tap and carry no padlock.
 * Markup: a row `.r5-lockable` holding a `.r5-padlock` button and its control. Locked (data-locked="1", the start),
 * the row's control is disabled, so a finger scrolling past it, a mouse wheel or a key can't change it. A tap
 * on the padlock unlocks that row only; it locks again by itself after LOCK_IDLE_MS with no change in it, on lockAll(), or
 * when the Settings sheet closes.
 */

export const LOCK_IDLE_MS = 30000;
const CONTROLS = 'input, select, textarea, button:not(.r5-padlock)';
const ICON = { locked: 'lock', open: 'lock-open' };

/** Locks or unlocks one group: its controls, the padlock's pressed state, label and icon. */
export function setLocked(group, locked) {
    group.dataset.locked = locked ? '1' : '0';
    group.querySelectorAll(CONTROLS).forEach(c => { c.disabled = locked || c.hasAttribute('data-fixed'); c._picture?.refresh(); });
    const pad = group.querySelector('.r5-padlock');
    if (!pad) return;
    pad.setAttribute('aria-pressed', String(!locked));
    pad.setAttribute('aria-label', locked ? 'Unlock to change' : 'Lock');
    const use = pad.querySelector('use');
    if (use) use.setAttribute('href', use.getAttribute('href').replace(/#lock(-open)?$/, `#${locked ? ICON.locked : ICON.open}`));
}

/** True while the group is locked. */
export const isLocked = (group) => group.dataset.locked !== '0';

/**
 * Fixes a control on or off for a reason of its own (Bigger buttons while Easy mode is on, an Appearance the theme lacks, the
 * Plain download's Plain look). Settings code calls this instead of setting `disabled`, so unlocking a padlock never frees a
 * control that is fixed, and lifting the fix never frees a control whose padlock is still locked.
 */
export function setFixed(control, fixed) {
    control.toggleAttribute('data-fixed', !!fixed);
    const group = control.closest('.r5-lockable');
    control.disabled = !!fixed || (!!group && isLocked(group));
    // A row whose every control is fixed has nothing to unlock, so its padlock steps aside
    if (group) group.classList.toggle('is-fixed', [...group.querySelectorAll(CONTROLS)].every(c => c.hasAttribute('data-fixed')));
}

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
        // Any use of an open row (a slide, a switch, a chip or a swatch tap) starts its 30 s over
        const touch = () => { if (!isLocked(group)) relockLater(); };
        for (const type of ['input', 'change', 'click']) group.addEventListener(type, touch);
    }
    const lockAll = () => groups.forEach(g => setLocked(g, true));
    // Leaving Settings locks every padlock again, however it closes (its X, Back, Esc): the sheet starts its slide down
    // (.is-closing) or is hidden at once (.hidden, reduced motion)
    const sheet = root.getElementById?.('settingsSheet') || root.querySelector?.('#settingsSheet');
    const View = sheet?.ownerDocument?.defaultView;
    if (sheet && View?.MutationObserver) {
        const leaving = () => sheet.classList.contains('is-closing') || sheet.classList.contains('hidden');
        new View.MutationObserver(() => { if (leaving()) lockAll(); }).observe(sheet, { attributes: true, attributeFilter: ['class'] });
    }
    return { lockAll };
}
