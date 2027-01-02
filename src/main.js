/**
 * vCard Generator Engine (vCGE) - Master Integration Controller
 * Created by raven575, Herd of Helpers (claude) & gemini
 *
 * Wires the modules together over the shared event bus:
 *   MOD03 camera / upload -> MOD04 OCR -> MOD05 mapper -> MOD06 card view -> MOD07 vCard + QR
 *   -> MOD02 temporary vault (memory only) and MOD08 egress (every outbound action).
 * MOD01's network lock (netLock.js) is loaded by index.html before every other script; shell.js, imported first, reports its blocks
 * and starts the postcard deck (deck.js): this controller moves the deck to the card a step lands on and hands the deck its
 * hooks (toast, wipe, cancel, QR flip and back) so MOD01 never imports another module.
 * Nothing is stored: leaving or reloading the page, or 7 minutes without activity, wipes it. With a session PIN set,
 * the screen turning off or 2 idle minutes lock the card (fingerprint, face or PIN brings it back) and 7 minutes after
 * the lock it is wiped; without one, 30 s out of view or 2 idle minutes wipe it. MOD02's padlock plays at every
 * hand-off between cards and its hold-to-wipe dialog sits behind every red trash button.
 */
import './modules/mod01-shell/shell.js';
import { initSettings } from './modules/mod01-shell/settings.js';
import { initRangeFill } from './modules/mod01-shell/rangeFill.js';
import { initSettingLocks } from './modules/mod01-shell/settingLock.js';
import { playLockChime } from './modules/mod03-camera/cameraSounds.js';
import { readyClick } from './modules/mod03-camera/shutterClick.js';
import { go as showCard, use as useDeck, onBeforeChange as beforeCardChange, openSheet, closeSheet, closeTopSheet, current as currentCard, toast as deckToast, setFace as setCardFace } from './modules/mod01-shell/deck.js';
import { tourOpen, closeTour } from './modules/mod01-shell/welcome.js';
import { isPlain } from './modules/mod01-shell/edition.js';
import { globalEventBus, Events } from './share/eventBus.js';
import { CONTACT_FIELDS, CONTACT_LIST_FIELDS, createEmptyContact } from './share/cardSchema.js';
import { temporaryVault, deleteLegacyVault } from './modules/mod02-vault/vault.js';
import { TTLMemoryStreamManager } from './modules/mod02-vault/ttlManager.js';
import { deleteDeviceSecret } from './modules/mod02-vault/keychain.js';
import { SessionPin, PIN_LENGTH, MAX_PIN_ATTEMPTS, isValidPin, wipeSecondsFrom } from './modules/mod02-vault/sessionPin.js';
import { BiometricUnlock, biometricAvailable } from './modules/mod02-vault/biometric.js';
import { maskSecretInputs } from './modules/mod02-vault/secretInputs.js';
import { LockHandoff } from './modules/mod02-vault/lockHandoff.js';
import { WipeDialog, startFresh } from './modules/mod02-vault/wipeDialog.js';
import { syncLockFace, syncSetupFace, farewell, drawGhosts } from './modules/mod02-vault/lockFace.js';
import { VCGEActiveCamera } from './modules/mod03-camera/camera.js';
import { CropEditor, whenDrawable } from './modules/mod03-camera/cropEditor.js';
import { isBlobUrl, photoAsDataUrl, releasePhotoUrl, toPhotoUrl } from './modules/mod03-camera/photoUrl.js';
import { photoMeter, cleanMeter } from './modules/mod03-camera/photoMeter.js';
import { createSnapConfirm } from './modules/mod03-camera/snapConfirm.js';
import { executeOCRScan, shutdownOCREngine, warmOCREngine, coolOCREngine } from './modules/mod04-ocr/ocrWorker.js';
import { readingSense, needsReread, SENSE_REREAD_BELOW } from './modules/mod05-form/cardSense.js';
import { guessLogo } from './modules/mod04-ocr/logoGuess.js';
import { mergeReadings, missingParts, describeMissing, MAX_PHOTOS, looksLikeWriting, writingShare } from './modules/mod04-ocr/readingQuality.js';
import { readCardQr, withoutQr, parseQrPayload, withQrLines, isFullQrContact } from './modules/mod07-qr/qrReader.js';
import { readIndicator, readThumb, renderReviewRows, initReadCard, resetBlink, READER_UNAVAILABLE_MESSAGE, READER_STOPPED_MESSAGE } from './modules/mod04-ocr/readCard.js';
import { ContactFormMapper, LINE_ROLES, PHONE_FORMATS } from './modules/mod05-form/formMapper.js';
import { parseZipTowns } from './modules/mod05-form/zipTowns.js';
import { PHONE_TYPES, EMAIL_TYPES, WEBSITE_TYPES } from './share/contactOptions.js';
import { AddressAutocompleteEngine } from './modules/mod05-form/addressAutocomplete.js';
import { initFieldsCard, SAMPLE_PROMPT, PLAIN_SAMPLE_PROMPT, unplacedLines, showUnknownLines, clearUnknownLines } from './modules/mod05-form/fieldsCard.js';
import { CardView, PRESETS, PLAIN_PRESETS, THEMES, themeKeyOf, prepareLogo } from './modules/mod06-gui/card3dView.js';
import { initCardTabs } from './modules/mod06-gui/cardTabs.js';
import { vcgeQREngine } from './modules/mod07-qr/qrGenerator.js';
import { egressController, PRINT_QR_PX } from './modules/mod08-egress/egressController.js';
import { readReport, reportFileName } from './modules/mod04-ocr/readReport.js';
import { pictureSelect } from './modules/mod01-shell/pictureSelect.js';
import { exportQrDialog, printChoiceDialog, sendChoiceDialog, renderOptions, cleanChoices, LOOK_SELECTS } from './modules/mod08-egress/exportDialogs.js';
import { wireHatches, wireFalcon, flyFalcon, showReadyLights } from './modules/mod08-egress/airlockTouches.js';
import { VaultStore, READINGS } from './modules/mod02-vault/vaultStore.js';
import { initCheckIt, openCheckIt, closeCheckIt } from './modules/mod05-form/checkIt.js';

const $ = (id) => document.getElementById(id);
const IDLE_PURGE_SECONDS = 120;
// Without a session PIN, out of view (another app, another tab, screen off) for this long wipes everything.
// With one, going out of view locks the card at once instead.
const HIDDEN_WIPE_SECONDS = 30;
// The page going out of view this soon after the app opened the photo picker or a share action is that picker or
// share sheet, so the 2-minute idle rule applies instead of the 30-second one.
const EXTERNAL_APP_GRACE_MS = 5000;
// Plaintext keys written by builds before the vault was wired in; removed on every start.
const LEGACY_PLAINTEXT_KEYS = ['vcge_contact_state', 'vcge_state', 'vcge_prefs'];

const formMapper = new ContactFormMapper();
const cardView = new CardView({ onChange: refresh, onFace: setCardFace, addressEngine: new AddressAutocompleteEngine(), formMapper });
// MOD03 speaks to the person through Shell's toast (deck.js hands the call to the hook set in boot), never by importing another module.
const camera = new VCGEActiveCamera({ toast: deckToast });
const cropEditor = new CropEditor();

// 'open': the card is on the page. 'quick': hidden after a lock and held in the temporary vault until the session PIN
// or biometric brings it back (until 7 minutes have passed without activity).
let vaultMode = 'open';
let holding = null;          // Promise from temporaryVault.hold() while a quick lock seals the card
let hiddenDeadline = 0;      // wall-clock time at which a page that is out of view gets wiped (no PIN; 0 = none)
let resetDeadline = 0;       // wall-clock time at which 7 minutes without activity wipe everything (0 = none)
let resetSpan = 0;           // the seconds that deadline was set with (7, 10 or 15 minutes, chosen in Settings)
let externalAppUntil = 0;    // until then, the page going out of view is the picker or share sheet the app opened
let leaveGuardArmed = false; // an extra history entry is in place, so Back asks before leaving
let leaving = false;
let lockedOnCard = null;     // the card in view when the lock came down: unlocking returns to it
let lockedFromVault = false; // locked with "Lock now" on the Vault page: unlocking opens the Vault page again

// 120-second TTL on everything held in RAM: any user activity restarts it; on expiry the card is locked (PIN set) or wiped.
const idleTtl = new TTLMemoryStreamManager(IDLE_PURGE_SECONDS, () => purgeVolatileState('idle'));
const sessionPin = new SessionPin();
const biometric = new BiometricUnlock();
const lockHandoff = new LockHandoff();
// The vault hub (MOD02, Phase 2 in progress): today it carries the logo slot, which Export writes ("Also use this logo
// on my card") and the card view reads, so no module hands data to another. The contact itself still goes through refresh().
const vaultStore = new VaultStore({ vault: temporaryVault, pin: sessionPin, biometric });
// OCR's own handle: the readings of earlier photos of the card being scanned (text lines only, never the photos).
const ocrVault = vaultStore.handle('mod04');
// Every red trash button, the Vault page's wipe button and "Wipe and start over" on the lock screen: hold Yes 1.5 s, then wipe and reload.
// Saying No counts as activity. Deleting the saved settings is a signal the dialog publishes; Shell clears its own entry.
const wipeDialog = new WipeDialog({ onWipe: () => wipeSession('wipe button'), onCancel: () => { markActivity(); updateTimerStrip(); } });
let biometricSupported = false;

// ---- Contact pipeline ------------------------------------------------------------------------------------------

let qrShown = false;
function refresh(contact = cardView.getContact()) {
    const vcard = vcgeQREngine.generateVCard30(contact);
    cardView.render(contact);
    // An empty card shows the blank placeholder (never a scannable code) until a field has something in it.
    // The QR payload omits the photo: base64 images exceed QR capacity.
    const hasDetails = vcgeQREngine.hasDetails(contact);
    if (!hasDetails) vcgeQREngine.renderPlaceholder($('qrCanvas'), 320);
    // The QR follows Checkers' picks (QR code design under the card, shared with Save QR image and Print / PDF): the
    // card's theme by default, else a named pair, an ink or black and white; dots and corners too. No frame or logo on
    // the card. MOD07 checks the contrast and falls back to black on white itself.
    const look = renderOptions(exportQrDialog.choices);
    const theme = look.ink ? { card: look.ink } : look.themed ? THEMES[themeKeyOf(contact.themePalette)] : null;
    const qrOk = hasDetails && vcgeQREngine.renderQRCode($('qrCanvas'), vcgeQREngine.generateVCard30({ ...contact, avatarBase64: null }),
        { size: 320, theme, pair: look.pair, dots: look.dots, eyes: look.eyes, dotSize: look.dotSize });
    $('qrNotice').classList.toggle('hidden', qrOk || !hasDetails);
    // Checkers: the first real code after the placeholder fills in once; the hint under it shows only with a real code.
    if (qrOk && !qrShown) vcgeQREngine.reveal($('qrCanvas'));
    qrShown = qrOk;
    $('qrHint').classList.toggle('hidden', !qrOk);
    showReadyLights(contact, qrOk);
    egressController.setPayload(vcard, contact, { qrReal: qrOk, hasDetails });
    globalEventBus.publish(Events.CONTACT_UPDATED, { timestamp: Date.now() });
}

// ---- Temporary vault (MOD02): memory only ----------------------------------------------------------------------

const minutes = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
// The wipe time chosen in Settings (Shell's html[data-wipe]: 7, 10 or 15 minutes; anything else is 7). Read each time a
// deadline is set, so a change made while the card is locked applies from the next lock.
const wipeSeconds = () => wipeSecondsFrom(document.documentElement.dataset.wipe);
function setResetDeadline(from) {
    resetSpan = wipeSeconds();
    resetDeadline = from + resetSpan * 1000;
}
const resetMinutes = () => (resetSpan || wipeSeconds()) / 60;
// Never more than the span chosen: a clock that steps back even 1 ms after the lock (Playwright's fake clock in WebKit,
// CI run 39192545193; a real clock set back) would otherwise read 10:01 on a 10-minute lock.
const resetRemaining = () => (resetDeadline ? Math.min(resetSpan, Math.max(0, Math.ceil((resetDeadline - Date.now()) / 1000))) : 0);

function setVaultIndicator() {
    const el = $('vaultStateIndicator');
    const [text, color] = vaultMode === 'quick'
        ? [`LOCKED (resets in ${minutes(resetRemaining())})`, 'text-amber-500']
        : ['UNLOCKED / memory only', 'text-emerald-500'];
    el.textContent = text;
    el.className = `text-xs font-mono ${color}`;
    setVaultBadge();
    $('lockVaultBtn').classList.toggle('hidden', vaultMode !== 'open' || !sessionPin.isSet());
    renderQuickUnlockPanel();
    updateTimerStrip();
}

// The Vault's state for screen readers (the session pill in the top bar shows it: the ring, the time, the padlock):
// UNLOCKED while the card is on the page, LOCKED while it is held behind the session PIN.
function setVaultBadge() {
    const unlocked = vaultMode === 'open';
    $('vaultBadgeText').textContent = unlocked ? 'Vault: UNLOCKED' : 'Vault: LOCKED';
    $('vaultBadge').dataset.state = unlocked ? 'unlocked' : 'locked';
}

// Security panel: session PIN and biometric state.
function renderQuickUnlockPanel() {
    $('quickUnlockPanel').classList.toggle('hidden', vaultMode !== 'open');
    const pinOn = sessionPin.isSet(), bioOn = biometric.isEnrolled();
    $('sessionPinStatus').textContent = pinOn ? 'Session PIN: set' : 'Session PIN: not set';
    setSwitch('pinSwitch', pinOn);
    $('pinOffNote').classList.toggle('hidden', pinOn);
    $('setSessionPinBtn').classList.toggle('hidden', !pinOn);   // Change, once a PIN is set
    $('vaultLockNowBtn').classList.toggle('hidden', !pinOn);
    // Biometric is offered once a PIN is set (the PIN stays the fallback) and only where the device can check it.
    $('biometricRow').classList.toggle('hidden', !biometricSupported || !pinOn);
    $('biometricNotes').classList.toggle('hidden', !biometricSupported || !pinOn);
    $('biometricStatus').textContent = bioOn ? 'Face ID / fingerprint: on' : 'Face ID / fingerprint: off';
    setSwitch('biometricSwitch', bioOn);
    $('biometricOffNote').classList.toggle('hidden', bioOn);
}

// The PIN and Face ID / fingerprint switches: green with "On" when on, red with "Off" when off (the word is always there,
// so colour is never the only cue).
function setSwitch(id, on) {
    const sw = $(id);
    sw.setAttribute('aria-checked', on ? 'true' : 'false');
    sw.querySelector('.vault-switch-word').textContent = on ? 'On' : 'Off';
}

function openPinModal(reason) {
    const bio = biometric.isEnrolled();
    $('vaultModalHint').textContent = `${reason === 'out of view' ? 'Locked while the screen was off or another app was in front.'
        : reason === 'Lock button' ? 'Locked with the Lock button.'
        : `Locked after ${IDLE_PURGE_SECONDS / 60} minutes without activity.`} ${bio ? 'Use your fingerprint or face, or type your PIN.' : `Enter your ${PIN_LENGTH}-digit PIN to continue, or start over to wipe it.`}`;
    $('vaultError').textContent = '';
    $('vaultPin').value = '';
    syncLockFace();
    // Fingerprint or face first and big when it is on; then no keyboard pops up on its own. Without it the PIN box takes focus.
    $('vaultBiometricBtn').classList.toggle('hidden', !bio);
    $('vaultOr').classList.toggle('hidden', !bio);
    $('vaultModal').classList.remove('hidden');
    updateQuickUnlockCountdown();
    if (bio) $('vaultBiometricBtn').focus(); else $('vaultPin').focus();
}

// A phone keyboard can cover the lower half of the lock screen: the PIN box it opened for stays in view.
function keepPinInView() {
    requestAnimationFrame(() => $('vaultPin').scrollIntoView({ block: 'center', behavior: 'smooth' }));
}

function closePinModal() {
    $('vaultPin').value = '';
    syncLockFace();
    $('vaultModal').classList.add('hidden');
    $('vaultModal').classList.remove('vault-dissolve');
}

// Lock screen: a calm green ring empties toward the 7-minute reset, with the time left in its middle.
const LOCK_RING_LENGTH = 2 * Math.PI * 52;   // circumference of #vaultLockRing (r = 52)
function updateQuickUnlockCountdown() {
    if (vaultMode !== 'quick') return;
    const left = resetRemaining();
    $('vaultLockRingTime').textContent = minutes(left);
    const offset = (LOCK_RING_LENGTH * (1 - left / resetSpan)).toFixed(2);
    $('vaultLockRing').setAttribute('stroke-dashoffset', offset);
    $('vaultTailMaskRing').setAttribute('stroke-dashoffset', offset);   // the tail's bands go with the ring
    $('quickUnlockCountdown').textContent = `Your card is safe. Without activity, everything resets in ${minutes(left)}; then the card is wiped.`;
}

// Strip under the header: time until the open card locks (PIN set) or is cleared (no PIN). Any tap refills it. The
// last 20 seconds turn it amber (never red) and show one quiet note; it never flashes or makes a sound.
const TIMER_WARN_SECONDS = 20;
const TIMER_CALM = ['bg-white/90', 'text-slate-600', 'border-slate-200', 'dark:bg-slate-900/90', 'dark:text-slate-300', 'dark:border-slate-800'];
const TIMER_WARN = ['bg-amber-50/95', 'text-amber-800', 'border-amber-200', 'dark:bg-amber-950/90', 'dark:text-amber-300', 'dark:border-amber-800/60'];
const NOTE_HIDDEN = ['invisible', 'opacity-0', '-translate-y-1'];
function updateTimerStrip() {
    const remaining = idleTtl.getRemainingTime();
    const show = vaultMode === 'open' && remaining > 0 && hasWork();
    $('vaultTimerStrip').classList.toggle('hidden', !show);
    const warn = show && remaining <= TIMER_WARN_SECONDS;
    NOTE_HIDDEN.forEach(c => $('vaultTimerNote').classList.toggle(c, !warn));
    updateSessionPill(show, remaining);
    if (!show) return;
    $('vaultTimerLabel').textContent = sessionPin.isSet() ? 'Locks in' : 'Clears in';
    $('vaultTimerTime').textContent = minutes(remaining);
    $('vaultTimerBar').style.transform = `scaleX(${remaining / IDLE_PURGE_SECONDS})`;
    TIMER_CALM.forEach(c => $('vaultTimerBand').classList.toggle(c, !warn));
    TIMER_WARN.forEach(c => $('vaultTimerBand').classList.toggle(c, warn));
    $('vaultTimerBar').classList.toggle('bg-brand-500', !warn);
    $('vaultTimerBar').classList.toggle('bg-amber-500', warn);
}

// The session pill in the top bar (0.8 shell, Creative's mock-up): the lock ring empties as the time runs out; the
// number is left to the Vault's own page and the pill's label (raven575's Android run, 2026-11-16: the circle alone).
// With nothing open it is the padlock alone, its ring full.
const RING_LENGTH = 94.2;     // 2 * pi * 15, the ring's circle in index.html
function updateSessionPill(show, remaining) {
    const pill = $('navVault'), arc = $('sessArc'), txt = $('sessTxt');
    if (!pill || !arc || !txt) return;
    pill.classList.toggle('has-time', show);
    pill.classList.toggle('is-locked', vaultMode !== 'open');
    if (txt.textContent !== '') txt.textContent = '';
    const left = show ? Math.max(0, Math.min(1, remaining / IDLE_PURGE_SECONDS)) : (vaultMode === 'open' ? 1 : 0);
    arc.setAttribute('stroke-dashoffset', (RING_LENGTH * (1 - left)).toFixed(1));
    const base = 'Vault: PIN and fingerprint';
    const label = show ? `${base}. ${sessionPin.isSet() ? 'Locks' : 'Clears'} in ${minutes(remaining)}` : base;
    pill.setAttribute('aria-label', isPlain() ? label : `${label} (Ghost)`);
}

let checkingPin = false;
async function submitPin(event) {
    if (event) event.preventDefault();
    if (checkingPin) return;
    checkingPin = true;
    let check;
    try {
        check = await sessionPin.verify($('vaultPin').value);
    } finally {
        checkingPin = false;
    }
    const { result, attemptsLeft } = check;
    if (result === 'ok') {
        await farewell();   // Ghost's sunglasses, then the lock screen dissolves (none in plain or under reduce motion)
        return quickUnlock('session PIN');
    }
    if (result === 'locked_out') return wipeSession('too many wrong PINs', `${MAX_PIN_ATTEMPTS} wrong PINs: the card was wiped.`);
    if (result === 'not_set') return wipeSession('session PIN missing');
    $('vaultPin').value = '';
    syncLockFace();
    $('vaultError').textContent = `Wrong PIN. ${attemptsLeft} ${attemptsLeft === 1 ? 'try' : 'tries'} left.`;
}

// Lock with a session PIN (idle, screen off, or the Lock button): the card and the scan in progress leave the page and
// are held, encrypted, in the temporary vault until the PIN or biometric brings them back, or the 7-minute reset.
// `lockedAt` is when the lock was due: an idle lock noticed late (timers frozen while the photo picker or a share had the
// screen) still wipes 7 minutes after the 2 idle minutes ran out, not 7 minutes after the page came back.
function quickLock(reason = 'idle', lockedAt = Date.now()) {
    if (vaultMode !== 'open') return;
    const payload = { contact: cardView.getContact(), scan: scanSnapshot() };
    idleTtl.stop();
    setResetDeadline(lockedAt);   // the 7 (or 10, 15) minutes run from the lock (raven575, 2026-10-17)
    lockedOnCard = currentCard();
    closeQuickUnlockDialogs();
    clearCapturedImages();
    holding = temporaryVault.hold(payload).catch(e => { console.error('[vCGE] Could not hold the card:', e); return false; });
    vaultMode = 'quick';
    cardView.clear();
    refresh();
    setVaultIndicator();
    globalEventBus.publish(Events.VAULT_QUICK_LOCKED, { reason, scanKept: !!payload.scan, timestamp: Date.now() });
    openPinModal(reason);
}

let unlocking = false;
async function quickUnlock(method) {
    // One unlock at a time: a fingerprint during the PIN's farewell must not read the held card back a second time.
    if (vaultMode !== 'quick' || unlocking) return;
    unlocking = true;
    try {
        await unlockHeld(method);
    } finally {
        unlocking = false;
    }
}

async function unlockHeld(method) {
    const sealed = await holding;
    let held = null;
    try {
        held = sealed === false ? null : await temporaryVault.release();
    } catch (e) {
        console.error('[vCGE] Held card unreadable:', e);
    }
    holding = null;
    if (vaultMode !== 'quick') return;   // wiped while unlocking
    if (!held) {
        // The lock could not keep the card: say so instead of opening an empty card as if nothing happened.
        return wipeSession('held card lost', 'The locked card could not be read back, so it was wiped.');
    }
    vaultMode = 'open';
    closePinModal();
    if (held.contact) cardView.setContact(held.contact);
    refresh();
    setVaultIndicator();
    globalEventBus.publish(Events.VAULT_UNLOCKED, { method, timestamp: Date.now() });
    markActivity();
    restoreScan(held.scan);
    // Back to the card that was in view when it locked, and to the Vault page when "Lock now" there locked it.
    if (lockedOnCard) showCard(lockedOnCard, { silent: true });
    if (lockedFromVault) openSheet('vaultPage');
    lockedOnCard = null;
    lockedFromVault = false;
    cardView.showToast(`Unlocked (${method}).`);
}

async function unlockWithBiometric() {
    if (vaultMode !== 'quick' || !biometric.isEnrolled()) return;
    $('vaultError').textContent = '';
    expectExternalApp();   // the device's face or fingerprint sheet comes to the front
    if (await biometric.verify()) return quickUnlock('biometric');
    // The device's reason (NotAllowedError and the like) is shown, so a button that stops working can be traced.
    const why = biometric.lastError ? ` (${biometric.lastError})` : '';
    const tip = biometric.profile.tip ? ` ${biometric.profile.tip}` : '';
    if (vaultMode === 'quick') $('vaultError').textContent = `Face or fingerprint not confirmed${why}. Use your PIN.${tip}`;
}

// Unlock as soon as the 4th digit is typed: no extra tap.
function onPinInput() {
    const input = $('vaultPin');
    input.value = input.value.replace(/[^0-9]/g, '').slice(0, PIN_LENGTH);
    syncLockFace();
    if (input.value.length === PIN_LENGTH) submitPin();
}

// Wipes everything: the card, the photo and scan, the Undo copy, the held card and the session PIN.
// The page stays usable with an empty card.
function wipeSession(reason, message = null) {
    idleTtl.stop();
    hiddenDeadline = 0;
    resetDeadline = 0;
    resetSpan = 0;
    sessionPin.clear();
    biometric.clear();
    temporaryVault.wipe();
    holding = null;
    lockedOnCard = null;
    lockedFromVault = false;
    closeQuickUnlockDialogs();
    closePinModal();
    $('leaveModal').classList.add('hidden');
    clearCapturedImages();
    vaultMode = 'open';
    cardView.clear();
    refresh();
    setVaultIndicator();
    globalEventBus.publish(Events.VAULT_WIPED, { reason, timestamp: Date.now() });
    if (message) cardView.showToast(message);
    if (reason !== 'cancel' && reason !== 'left the page') showCard('capture');
}

function wipeVault() {
    wipeDialog.open();
}

// ---- Session PIN setup -----------------------------------------------------------------------------------------

function openQuickSetup() {
    $('quickSetupHint').textContent = `Choose a ${PIN_LENGTH}-digit PIN for this session. When the screen turns off or after ${IDLE_PURGE_SECONDS / 60} minutes without activity, the card is locked and the PIN brings it back. ${wipeSeconds() / 60} minutes after the lock, or after ${MAX_PIN_ATTEMPTS} wrong tries, everything is wiped. The PIN is forgotten when you leave or reload.`;
    $('quickSetupError').textContent = '';
    $('sessionPinInput').value = '';
    syncSetupFace();
    $('quickSetupModal').classList.remove('hidden');
    $('sessionPinInput').focus();
}

async function saveSessionPin(event) {
    event.preventDefault();
    const pin = $('sessionPinInput').value;
    if (!isValidPin(pin)) {
        $('quickSetupError').textContent = `Use exactly ${PIN_LENGTH} digits.`;
        return;
    }
    await sessionPin.set(pin);
    $('sessionPinInput').value = '';
    syncSetupFace();
    $('quickSetupModal').classList.add('hidden');
    globalEventBus.publish(Events.VAULT_UNLOCK_METHOD_CHANGED, { change: 'Session PIN set', timestamp: Date.now() });
    setVaultIndicator();
    updatePurgeCountdown();
    cardView.showToast('Session PIN set: the card now locks instead of being wiped when the screen turns off.');
}

function closeQuickSetup() {
    $('sessionPinInput').value = '';
    syncSetupFace();
    $('quickSetupModal').classList.add('hidden');
}

function clearSessionPin() {
    sessionPin.clear();
    biometric.clear();   // biometric needs the PIN as its fallback
    globalEventBus.publish(Events.VAULT_UNLOCK_METHOD_CHANGED, { change: 'Session PIN removed', timestamp: Date.now() });
    setVaultIndicator();
    updatePurgeCountdown();
}

async function addBiometric() {
    if (!sessionPin.isSet()) return;
    expectExternalApp();   // the device's own face or fingerprint sheet comes to the front
    try {
        await biometric.enroll();
        // Only a check that passes right now turns it on: a device that enrols but cannot sign is not "on".
        // On iPhone and iPad that check is a second sheet straight after "Passkey saved", so it is skipped there
        // (passkeyProfile, raven575's iPad run 2026-11-20); the first unlock is the check.
        if (biometric.confirmAfterEnroll()) {
            expectExternalApp();
            if (!(await biometric.verify())) { biometric.clear(); throw new Error('BIOMETRIC_CHECK_FAILED'); }
        }
        globalEventBus.publish(Events.VAULT_UNLOCK_METHOD_CHANGED, { change: 'Face ID / fingerprint added', timestamp: Date.now() });
        cardView.showToast('Face ID / fingerprint added for this session.');
    } catch (e) {
        const why = e && e.name && e.name !== 'Error' ? e.name : (e && e.message) || 'unknown error';
        console.warn('[vCGE] Biometric not added:', why);
        cardView.showToast(`Face ID / fingerprint was not added (${why}). The PIN still works.`);
    }
    setVaultIndicator();
}

// The switches: turning the PIN on asks for one; off forgets it (and Face ID / fingerprint, which needs it as the fallback).
function togglePin() {
    if (sessionPin.isSet()) clearSessionPin(); else openQuickSetup();
}

function toggleBiometric() {
    if (biometric.isEnrolled()) clearBiometric(); else addBiometric();
}

function clearBiometric() {
    biometric.clear();
    globalEventBus.publish(Events.VAULT_UNLOCK_METHOD_CHANGED, { change: 'Face ID / fingerprint removed', timestamp: Date.now() });
    setVaultIndicator();
}

// The PIN setup dialog belongs to an open card: any lock or wipe closes it.
function closeQuickUnlockDialogs() {
    closeQuickSetup();
}

// ---- Ephemeral memory lifecycle (TTL purge + startup residue check) -------------------------------------------

function purgeStartupResidue() {
    LEGACY_PLAINTEXT_KEYS.forEach(key => localStorage.removeItem(key));
    const legacy = deleteLegacyVault();
    if (!legacy) return;
    globalEventBus.publish(Events.VAULT_WIPED, { reason: 'copy saved by an older build', timestamp: Date.now() });
    // Desktop: that vault was bound to a device key in the OS keychain, which nothing uses any more.
    if (legacy.keychainBound) deleteDeviceSecret().catch(e => console.error('[vCGE] Could not delete the old keychain device key:', e));
}

function armIdleTtl() {
    if (vaultMode !== 'open') return;
    // The snapshot is zero-filled on expiry (best effort: JS strings are immutable, so the DOM is cleared too).
    idleTtl.startStream(cardView.getContact());
}

// Drops the photo and everything taken from it or kept for convenience (review text, last scan, Undo copy).
function clearCapturedImages() {
    forgetLastScan();
    forgetReadings();
    cardView.forgetUndo();
    egressController.clearPrintSheet();
    exportQrDialog.reset({ keepLook: false });   // an uploaded QR logo, the preview and the chosen look
    printChoiceDialog.close();
    sendChoiceDialog.close();
    vaultStore.clear('logo');
    camera.closeCamera();
    camera.discardPhoto();
    showRetakePrompt(false);
    closeReviewDialog();
    const capture = $('captureCanvas');
    capture.width = 0;
    capture.height = 0;
    if (parkedPhoto) releasePhotoUrl(parkedPhoto.src);
    parkedPhoto = null;
}

function purgeVolatileState(reason) {
    idleTtl.stop();
    globalEventBus.publish(Events.MEMORY_PURGED, { reason, timestamp: Date.now() });
    if (sessionPin.isSet()) {
        // The lock was due when the idle time ran out; phones freeze timers in the background, so that can be well
        // before now. If its 7 minutes are already over, the card is wiped instead of locked.
        const lockedAt = Math.min(Date.now(), idleTtl.expiresAt || Date.now());
        if (Date.now() >= lockedAt + wipeSeconds() * 1000) {
            const m = wipeSeconds() / 60;
            return wipeSession(`${m} minutes without activity`, `Reset: ${m} minutes without activity, so everything was wiped.`);
        }
        quickLock('idle', lockedAt);
        cardView.showToast(`Hidden after ${IDLE_PURGE_SECONDS / 60} minutes without activity.`);
    } else {
        wipeSession(reason, `Wiped after ${IDLE_PURGE_SECONDS / 60} minutes without activity.`);
    }
}

// The Vault sheet's ring (0.8, Creative's mock-up): the time until the open card locks (or is cleared, with no PIN),
// emptying as it runs; while the card is locked, the time until it is wiped.
const BIG_RING_LENGTH = 194.8;   // 2 * pi * 31, #vaultRingArc in index.html
function updateVaultRing() {
    const arc = $('vaultRingArc'), time = $('vaultRingTime'), note = $('vaultRingNote');
    if (!arc || !time || !note) return;
    const locked = vaultMode === 'quick', running = !!idleTtl.timerId;
    const left = locked ? resetRemaining() : running ? idleTtl.getRemainingTime() : IDLE_PURGE_SECONDS;
    const span = locked ? (resetSpan || wipeSeconds()) : IDLE_PURGE_SECONDS;
    time.textContent = minutes(left);
    arc.setAttribute('stroke-dashoffset', (BIG_RING_LENGTH * (1 - Math.max(0, Math.min(1, left / span)))).toFixed(1));
    const wipeMin = wipeSeconds() / 60;
    note.textContent = locked ? 'until the locked card is wiped. Your PIN brings it back before then.'
        : sessionPin.isSet() ? `until auto lock. After it locks, the card is wiped in ${wipeMin} minutes.`
        : running ? 'until the card is cleared. Turn on a PIN to lock it instead.'
        : 'without activity locks the card (with a PIN) or clears it.';
}

function updatePurgeCountdown() {
    updateVaultRing();
    $('vaultWipeMinutes').textContent = String(wipeSeconds() / 60);   // follows Settings while the Vault page is open
    const el = $('purgeCountdown');
    // With a PIN the idle time locks the card first, so it reads "Auto-lock"; without one it clears it.
    const word = sessionPin.isSet() ? 'Auto-lock' : 'Auto-clear';
    el.textContent = vaultMode === 'quick' ? `Wipes in ${resetRemaining()} s`
        : idleTtl.timerId ? `${word} in ${idleTtl.getRemainingTime()} s` : `${word} idle`;
    if (vaultMode === 'quick') {
        setVaultIndicator();
        updateQuickUnlockCountdown();
    } else {
        updateTimerStrip();
    }
}

// ---- Leaving the page: Back guard, wipe on leave, wipe after 30 s out of view ---------------------------------

// True when wiping would lose something: a card being filled in, a photo or scan, or a card held behind the PIN.
function hasWork() {
    if (vaultMode === 'quick' || $('reviewImage').getAttribute('src') || lastScan || READINGS.some(slot => ocrVault.get(slot))) return true;
    const contact = cardView.getContact(), empty = createEmptyContact();
    return !!contact.avatarBase64 || CONTACT_FIELDS.some(f => (contact[f] || '') !== (empty[f] || ''))
        || CONTACT_LIST_FIELDS.some(f => contact[f].length > 0);
}

// Back (button or swipe) first lands on an extra history entry, so the app can ask before the card is wiped.
// Browsers skip history entries added without a user gesture, so the entry is added on a tap or key press.
function armLeaveGuard() {
    if (leaveGuardArmed || leaving || !$('leaveModal').classList.contains('hidden')) return;
    if (navigator.userActivation && !navigator.userActivation.isActive) return;
    history.pushState({ vcgeLeaveGuard: true }, '');
    leaveGuardArmed = true;
}

// Back first closes what is open on top, topmost first, the way its own dismiss button (or Esc) would, and stays in
// vCGE (raven575, 2026-10-24: Back in the live camera had left the app). The lock screen is not on the list: Back
// there asks "Leave vCGE?" as before.
const visible = (id) => { const el = $(id); return !!el && !el.classList.contains('hidden'); };
const clickIfShown = (modal, button) => () => { if (!visible(modal)) return false; $(button).click(); return true; };
const BACK_CLOSES = [
    () => { if (!wipeDialog.isOpen()) return false; wipeDialog.cancel(); return true; },
    clickIfShown('cameraInUseModal', 'cameraInUseOkBtn'),
    clickIfShown('ocrTimeoutModal', 'ocrTimeoutCancelBtn'),
    clickIfShown('ocrMorePhotoModal', 'ocrFixByHandBtn'),
    clickIfShown('quickSetupModal', 'quickSetupSkipBtn'),
    () => { if (!tourOpen()) return false; closeTour(); return true; },
    closeTopSheet,
    clickIfShown('cameraPanel', 'stopCameraBtn')
];

function onPopState(event) {
    if (event.state && event.state.vcgeLeaveGuard) {   // Forward onto the guard entry again
        leaveGuardArmed = true;
        return;
    }
    if (leaving || !leaveGuardArmed) return;
    leaveGuardArmed = false;
    if (!visible('leaveModal') && BACK_CLOSES.some(closeIt => closeIt())) {
        // Back used up the guard entry; put it back now, not on the next tap, so a second Back still asks first
        history.pushState({ vcgeLeaveGuard: true }, '');
        leaveGuardArmed = true;
        return;
    }
    if (!hasWork()) return leavePage();
    $('leaveModal').classList.remove('hidden');
}

function stayOnPage() {
    $('leaveModal').classList.add('hidden');
    armLeaveGuard();
}

function leavePage() {
    leaving = true;
    wipeSession('left the page');
    history.back();
}

// Closing, reloading or navigating away (including into the back/forward cache): wipe before the page goes.
function onPageHide() {
    wipeSession('left the page');
}

function onPageShow(event) {
    if (!event.persisted) return;
    // Restored from the back/forward cache: it was wiped when it was left.
    leaving = false;
    leaveGuardArmed = false;
    cardView.showToast('Everything was wiped when you left the page.');
}

// Warm reader (f2, HQ-0479): the card reader starts while the camera is open, so the read after the shot skips most of
// the "Preparing the reader" wait. It cools again when the camera closes without a photo, out of view, or unused (ocrWorker).
// It warms only once the camera picture is live: a camera held by another app, a virtual camera or no camera at all
// starts no reader (raven575's yes 21:11 UTC 2026-12-30, after a WebKit crash when the camera opened and closed fast).
async function openCamera() {
    await camera.initCamera();
    if (camera.activeStream) warmOCREngine();
}

function onVisibilityChange() {
    if (document.visibilityState === 'hidden') {
        hiddenDeadline = 0;
        if (Date.now() < externalAppUntil) return;   // the photo picker or share sheet the app opened
        coolOCREngine();   // a reader warmed for the camera lets go out of view; a read still running is left alone
        // With a PIN: lock at once, so nothing is on screen when the phone wakes. Without one: wipe after 30 s.
        if (sessionPin.isSet()) {
            if (vaultMode === 'open' && hasWork()) quickLock('out of view');
        } else {
            hiddenDeadline = Date.now() + HIDDEN_WIPE_SECONDS * 1000;
            parkPhoto();
        }
    } else {
        // Phones freeze timers in the background, so the deadlines are checked as the page comes back.
        checkResetDeadline();
        checkHiddenDeadline();
        hiddenDeadline = 0;
        unparkPhoto();
    }
}

// Google Play's memory rule (from 2027-02-15): no drawn photo is kept while the app is out of view. Without a PIN the
// card waits 30 s out of view, so the photo is parked as its text copy only: the pictures on the page let go of it,
// the capture canvas is emptied and the card reader is stopped (it starts again on the next read). The page coming
// back in time puts the photo and the crop corners back. A read still running is left alone.
let parkedPhoto = null;
function parkPhoto() {
    if (parkedPhoto || $('runOcrBtn').disabled) return;
    const src = $('reviewImage').getAttribute('src');
    const thumb = $('ocrThumb') && !$('ocrThumb').classList.contains('hidden') ? $('ocrThumb').getAttribute('src') : null;
    parkedPhoto = { src, thumb, corners: cropEditor.corners.map(c => ({ ...c })), touched: cropEditor.touched };
    if (src) $('reviewImage').removeAttribute('src');
    if (thumb) readThumb.hide();
    const capture = $('captureCanvas');
    capture.width = 0;
    capture.height = 0;
    shutdownOCREngine();
}

function unparkPhoto() {
    const parked = parkedPhoto;
    parkedPhoto = null;
    if (!parked) return;
    if (parked.thumb) readThumb.show(parked.thumb);
    if (!parked.src) return;
    const img = $('reviewImage');
    // The crop editor resets its corners as the photo loads; the corners the person set go back right after.
    img.addEventListener('load', () => { cropEditor.setCorners(parked.corners); cropEditor.touched = parked.touched; }, { once: true });
    img.setAttribute('src', parked.src);
}

function checkHiddenDeadline() {
    if (!hiddenDeadline || Date.now() < hiddenDeadline) return;
    hiddenDeadline = 0;
    wipeSession(`out of view for ${HIDDEN_WIPE_SECONDS} s`, `Wiped: the app was out of view for more than ${HIDDEN_WIPE_SECONDS} seconds.`);
}

// 7 minutes without activity while the card is open, or 7 minutes after a lock: everything is wiped.
function checkResetDeadline() {
    if (!resetDeadline || Date.now() < resetDeadline) return;
    resetDeadline = 0;
    const m = resetMinutes();
    if (hasWork()) wipeSession(`${m} minutes without activity`, `Reset: ${m} minutes without activity, so everything was wiped.`);
}

// Activity while the card is open restarts the idle lock and the 7-minute reset. Typing at the lock screen does not.
function markActivity() {
    if (vaultMode !== 'open') return;
    armIdleTtl();
    setResetDeadline(Date.now());
}

// The app is about to open the photo picker or a share action (another app may come to the front).
function expectExternalApp() {
    externalAppUntil = Date.now() + EXTERNAL_APP_GRACE_MS;
}

function onActivity() {
    markActivity();
    armLeaveGuard();
    if (vaultMode === 'open') updateTimerStrip();
}

// ---- Intake: camera / upload (MOD03) -> OCR (MOD04) -> mapper (MOD05) -----------------------------------------

// Retake prompt on the Capture card's crop step (shown when a photo is too blurry or unclear to read). A sharp photo
// whose lettering beat the reader gets its own words and Type it in (raven575, 2026-10-22: a clear card in a
// handwriting-style font was called "too blurry"). OK stays, as Try again, so the same photo can be read once more
// (raven575, 2026-10-22: "so you don't get stuck on that card").
const BLURRY_NOTICE = 'This photo is too blurry or unclear to read. Retake it closer, in good light, and hold steady.';
const LETTERING_NOTICE = 'The photo looks sharp, but the reader can\'t make out this card\'s lettering. Fancy or handwriting-style fonts are hard for it. Type the details in, or try another photo.';
function showRetakePrompt(show, sharp = false) {
    $('ocrRetakeNotice').textContent = sharp ? LETTERING_NOTICE : BLURRY_NOTICE;
    $('ocrRetakeNotice').classList.toggle('hidden', !show);
    $('retakePhotoBtn').classList.toggle('hidden', !show);
    $('typeItInBtn').classList.toggle('hidden', !(show && sharp));
    $('runOcrBtn').querySelector('span').textContent = show ? 'Try again' : 'OK';
}

// Labels for the "Will fill" summary of the review step.
const FIELD_LABELS = {
    namePrefix: 'Prefix', firstName: 'First name', middleName: 'Middle name', lastName: 'Last name', nameSuffix: 'Suffix',
    jobTitle: 'Job title', organization: 'Company', phones: 'Phone', emails: 'Email', websites: 'Website',
    street: 'Street', unitType: 'Unit type', unitNumber: 'Unit number', city: 'City', state: 'State / region', zip: 'Postal code',
    country: 'Country', notes: 'Notes'
};
const TYPE_LABELS = { phones: PHONE_TYPES, emails: EMAIL_TYPES, websites: WEBSITE_TYPES };
// Names of the icons MOD04 can recognise in front of a line (shown in the review step).
const ICON_NAMES = {
    phone: 'Phone icon', mobile: 'Mobile icon', email: 'Email icon', web: 'Web icon', address: 'Address icon', home: 'Home icon',
    fax: 'Fax icon', linkedin: 'LinkedIn logo', x: 'X logo', facebook: 'Facebook logo', instagram: 'Instagram logo',
    github: 'GitHub logo', youtube: 'YouTube logo', tiktok: 'TikTok logo'
};
let ocrReview = null;   // { lines: [{ text, role }], fields } while the review step is open
let lastScan = null;    // the reviewed lines of the last filled scan, for "Reopen last scan" (memory only)
let firstRead = null;   // the lines as the reader and mapper first gave them, for the read report (memory only)
let readMeter = null;   // the first photo's numbers (dpi, frames, times: HQ-0479 m1/m2), for the read report (memory only)
let firstMeter = null;  // the same, held while more photos of the card are taken

function showReviewStep(step) {
    $('ocrStepPhoto').classList.toggle('hidden', step !== 'photo');
    $('ocrStepText').classList.toggle('hidden', step !== 'text');
    if (step === 'text') resetBlink();
}

// Closes the dialog and drops the extracted text (it is contact data, so it is not kept around).
function closeReviewDialog() {
    $('cropReviewModal').classList.add('hidden');
    $('ocrTimeoutModal').classList.add('hidden');
    $('ocrMorePhotoModal').classList.add('hidden');
    readIndicator.hide();
    readThumb.hide();
    showReviewStep('photo');
    ocrReview = null;
    $('ocrLines').replaceChildren();
    $('ocrSummary').replaceChildren();
}

function renderOcrSummary() {
    const { fields, derived } = formMapper.buildFields(ocrReview.lines);
    ocrReview.fields = fields;
    const entry = (label, value) => {
        const dt = document.createElement('dt');
        dt.className = 'text-slate-500 dark:text-slate-400';
        dt.textContent = label;
        const dd = document.createElement('dd');
        dd.className = 'min-w-0 break-words';
        dd.textContent = value;
        dd.setAttribute('translate', 'no');     // the card's own words: the screen language never changes them (i18n.js)
        return [dt, dd];
    };
    // Country is only shown when the card says something other than the default.
    const items = Object.keys(FIELD_LABELS).flatMap(k => {
        if (TYPE_LABELS[k]) {
            return fields[k].flatMap(({ type, value }) => {
                const typeLabel = (TYPE_LABELS[k].find(([v]) => v === type) || [, type])[1];
                return entry(`${FIELD_LABELS[k]} (${typeLabel})`, value);
            });
        }
        if (!fields[k] || (k === 'country' && fields.country === 'United States')) return [];
        return entry(FIELD_LABELS[k], fields[k] + (derived[k] ? ` (from ${derived[k]})` : ''));
    });
    if (!items.length) {
        const dd = document.createElement('dd');
        dd.className = 'col-span-2 text-slate-500 dark:text-slate-400';
        dd.textContent = 'Nothing yet: choose what the lines are.';
        items.push(dd);
    }
    $('ocrSummary').replaceChildren(...items);
}

// One row per OCR line: editable text, role picker, and the "please check" note with its Looks right box (drawn by MOD04).
function renderOcrLines() {
    // "Take it again" on a flagged line only while the photo is still on the Capture card (as Back to the photo)
    const onRedo = $('reviewImage').getAttribute('src') ? backToPhoto : null;
    const rows = renderReviewRows(ocrReview.lines, { roles: LINE_ROLES, iconNames: ICON_NAMES, onEdit: renderOcrSummary, onRole: renderOcrSummary, onRedo });
    $('ocrLines').replaceChildren(...rows);
    renderOcrSummary();
}

let ocrStoppedByUser = false;

// OK on the Capture card: the deck moves to the Read card, where the photo is read; the crop step stays behind on
// the Capture card for Back, Cancel and Retake.
const SCAN_NO_EDGES = 'Couldn\'t find the card\'s edges. Drag the corners onto the card, then press OK.';
const SNAP_ADJUST = 'Drag the corners onto the card\'s edges, then press OK.';
let snapConfirm = null;   // the check after a Scan snaps (snapConfirm.js): Looks good or Adjust corners
// Auto-turn (Android run 11-16: a card held sideways read as nothing until it was turned): a photo the reader can't make
// out is turned a quarter each way and read again before the retake prompt; then it goes back the way it was.
const AUTO_TURN = Symbol('auto-turn');
let turnsTried = 0;
function turnPhoto(direction, times) {
    return new Promise(resolve => {
        let left = times;
        const step = () => {
            if (left-- <= 0) { resolve(); return; }
            $('reviewImage').addEventListener('load', () => setTimeout(step, 0), { once: true });
            cropEditor.rotate(direction);
        };
        step();
    });
}
// Printed or handwritten is found by the app, not chosen (raven575, 18:02 UTC 2026-12-15: "there shouldn't be an option
// for business card or handwritten. The scan should automatically detect", and "whichever it finds, that's the scan
// settings defaults it uses"). The card reader reads first; when it turns the photo down or is unsure, the handwriting
// reader reads the same photo, and its reading is kept when it says enough and its fields make more sense (the
// printed reading wins a tie). A handwriting reading has every line marked to check.
function senseOf(lines) { return lines && lines.length ? readingSense(formMapper.classifyLines(lines)).score : -1; }
async function readPrintedOrHandwritten(toRead, onStatus, tryHandwriting) {
    let printed = null, failed = null;
    try { printed = await executeOCRScan(toRead, { onStatus }); }
    // (a blurry photo is not tried as handwriting: that reader cannot read blur either, so the retake advice comes at once)
    catch (e) { if (!e || e.code !== 'OCR_UNREADABLE' || !e.sharp || !tryHandwriting) throw e; failed = e; }
    if (!tryHandwriting) return printed;
    // A sure reading of a first photo that still lacks the name or a way to reach the person may be handwriting too
    // (WebKit CI 2026-12-15: a shaky note read sure as "AlniperV af mets"; the old app offered Try Handwritten here).
    if (printed && !printed.lowConfidence && (heldReadings().length || !missingParts(formMapper.classifyLines(printed.lines || [])).length)) return printed;
    readIndicator.status('handwriting');
    const hw = await executeOCRScan(toRead, { onStatus: (status, fraction) => readIndicator.status(status === 'reading' ? 'handwriting' : status, fraction), handwriting: true })
        .catch((e) => { if (e && e.code === 'OCR_CANCELLED') throw e; console.warn('[vCGE] Handwriting read skipped:', e && e.message); return null; });
    const hwSense = hw && hw.reader === 'handwriting' && looksLikeWriting(hw.lines) ? senseOf(hw.lines) : -1;
    const printedSense = printed ? senseOf(printed.lines) : -1;
    console.log(`[vCGE-MOD04] Printed or handwritten: sense ${printedSense} printed, ${hwSense} handwritten; real words ${writingShare(printed ? printed.lines : []).toFixed(2)} printed, ${hw ? writingShare(hw.lines).toFixed(2) : "-"} handwritten`);
    // Which reading wins: with a card reading to beat (unsure, or sure but missing the name or a way to reach the
    // person), the one with more real-looking words, the handwriting one on a tie. A note's sense score is always low
    // (its lines are not card fields), so sense cannot judge a note (WebKit CI 2026-12-15: "AlniperV af mets" scored 60,
    // the handwriting reading 40). With no card reading at all, the handwriting one must make full sense on its own (a
    // mirrored card's letter shapes read as words made sense 40 on Firefox CI).
    const hwWins = hwSense >= 0 && (printed
        ? writingShare(hw.lines) >= writingShare(printed.lines || [])
        : hwSense >= SENSE_REREAD_BELOW);
    if (hwWins) return hw;
    // Both readers have now tried the photo, each turned every way, so the turned retries below are skipped: on a slow
    // phone they only made the wait for the advice longer (Firefox CI 2026-12-15: past 90 s).
    if (failed) throw Object.assign(failed, { bothReaders: true });
    return printed;
}
async function runOcr(how) {
    if (!$('reviewImage').getAttribute('src')) return;
    if (how !== AUTO_TURN) turnsTried = 0;
    showRetakePrompt(false);
    ocrStoppedByUser = false;
    if (snapConfirm) snapConfirm.hide();
    $('runOcrBtn').disabled = true;
    showReviewStep('photo');
    $('cropReviewModal').classList.remove('hidden');
    showCard('read');
    // No corner moved: OK snaps to the card's edges first, so only the card is read, straightened (raven575's phone run,
    // 2026-12-07: "it should be able to pick up the edges by now"). No edges found: the whole photo is read, as before.
    if (how !== AUTO_TURN && !cropEditor.touched) cropEditor.snapToCard();
    const photo = cropEditor.getCroppedImage();
    // The photo meter (HQ-0479 m1/m2): numbers only, for the read report the person may send
    const img = $('reviewImage');
    const meter = photoMeter({ shot: camera.shot, corners: cropEditor.corners, touched: cropEditor.touched, width: img.naturalWidth, height: img.naturalHeight });
    const readStarted = performance.now();
    // A new card (no photo of it read yet) drops the last card's logo guess
    if (!heldReadings().length) { ocrVault.clear('logoGuess'); firstMeter = meter; }
    readIndicator.show(photo);
    try {
        // The first scan (and the first after a wipe) starts the reader from ~7 MB of bundled files: say so.
        const onStatus = (status, fraction) => { if (status === 'reading') loadZipTowns(); readIndicator.status(status, fraction); };
        // A QR code printed on the card is read first (accuracy round 1, 2026-11-10) and painted over for the text
        // reader, whose junk readings of its squares would otherwise turn the card down.
        const found = await readCardQr(photo);
        // Cancel (or a wipe) during the QR search: the reader must not start afterwards (WebKit CI 2026-11-11: a reader
        // started after Cancel was left holding the next read until it timed out).
        if (ocrStoppedByUser || $('cropReviewModal').classList.contains('hidden')) throw Object.assign(new Error('Reading cancelled during the QR search'), { code: 'OCR_CANCELLED' });
        const qr = found ? found.data : null;
        // A QR code holding a whole contact (a vCard or MECARD with a name and a phone or email) fills the card by
        // itself, so the text is not read at all; the logo is still looked for, on the photo with the code painted
        // out (raven575, 2026-11-27, HQ-0427). Its contents are checked first: a link or a coupon code never skips the read.
        if (isFullQrContact(parseQrPayload(qr))) {
            offerLogoGuess(found.corners ? await withoutQr(photo, found.corners) : photo, []);
            readIndicator.stop(); readIndicator.set(1); readIndicator.finish();
            await new Promise(res => setTimeout(res, 250));
            if ($('cropReviewModal').classList.contains('hidden')) return;
            if (ocrStoppedByUser) { backToPhoto(); $('retakePhotoBtn').classList.remove('hidden'); return; }
            openReviewFrom([...heldReadings(), []], photo, qr);
            return;
        }
        const toRead = found && found.corners ? await withoutQr(photo, found.corners) : photo;
        let { text, lines, boxes, lowConfidence, quarter, reader } = await readPrintedOrHandwritten(toRead, onStatus, how !== AUTO_TURN);
        const handwritten = reader === 'handwriting';
        // The card checks its own reading (raven575, 2026-12-07: "if it doesn't make sense, then it needs to go back and
        // reread"): a first photo whose fields make no sense (no phone or email, a phone filed as something else, most
        // lines left on Ignore...) is read once more, turned both quarter ways, and the reading that makes more sense is kept.
        if (!handwritten && !heldReadings().length && lines && lines.length && needsReread(formMapper.classifyLines(lines))) {
            const before = readingSense(formMapper.classifyLines(lines)).score;
            readIndicator.status('again');
            const again = await executeOCRScan(toRead, { onStatus: (status, fraction) => readIndicator.status(status === 'reading' ? 'again' : status, fraction), forceTurns: true })
                .catch((e) => { if (e && e.code === 'OCR_CANCELLED') throw e; console.warn('[vCGE] Second read skipped:', e && e.message); return null; });
            const after = again && again.lines && again.lines.length ? readingSense(formMapper.classifyLines(again.lines)).score : -1;
            console.log(`[vCGE] Second read: sense ${before} -> ${after}`);
            if (after > before) ({ text, lines, boxes, lowConfidence, quarter } = again);
        }
        // (the logo is looked for on the photo as it was read: the boxes of the text lines are on that photo)
        offerLogoGuess(photo, boxes);
        // Read turned: the photo on the Capture card turns the same way, so the card is shown upright too (no Left or Right).
        if (quarter && !$('cropReviewModal').classList.contains('hidden')) { await turnPhoto(quarter === 3 ? -1 : 1, quarter === 2 ? 2 : 1); cropEditor.snapToCard(); }
        meter.readMs = Math.round(performance.now() - readStarted);
        // Finished early: the wash fills up (and the owl closes its eyes) before the review step opens.
        readIndicator.stop(); readIndicator.set(1); readIndicator.finish();
        await new Promise(res => setTimeout(res, 250));
        if ($('cropReviewModal').classList.contains('hidden')) return;   // closed by a wipe meanwhile
        // Cancel pressed after the reader finished but before the review opened: it still cancels.
        if (ocrStoppedByUser) { backToPhoto(); $('retakePhotoBtn').classList.remove('hidden'); return; }
        const read = lines && lines.length ? lines : String(text || '').split('\n').map(line => ({ text: line.trim(), icon: null })).filter(l => l.text);
        const readings = [...heldReadings(), read];
        const missing = missingParts(formMapper.classifyLines(mergeReadings(readings).filter(l => !l.unreadable)));
        if (missing.length && readings.length < MAX_PHOTOS) {
            ocrVault.put(READINGS[readings.length - 1], { lines: read, qr, at: Date.now() });
            if (quickMode) { quickLookAgain(missing); return; }
            askForAnotherPhoto(missing, readings.length + 1);
            return;
        }
        openReviewFrom(readings, photo, qr);
    } catch (e) {
        if (e && e.code === 'OCR_CANCELLED') {
            // Cancel: back to the photo on the Capture card, ready for OK again or a new one. A wipe already cleared everything.
            if (!$('cropReviewModal').classList.contains('hidden')) backToPhoto();
            if (ocrStoppedByUser) $('retakePhotoBtn').classList.remove('hidden');
            return;
        }
        console.error('[vCGE] OCR failed:', e);
        if (e && e.code === 'OCR_UNREADABLE' && !e.bothReaders && turnsTried < 2 && !ocrStoppedByUser && !$('cropReviewModal').classList.contains('hidden')) {
            // A quarter turn right, then (from there) a half turn back to a quarter turn left; each is snapped to the card again
            turnsTried++;
            await turnPhoto(turnsTried === 1 ? 1 : -1, turnsTried === 1 ? 1 : 2);
            cropEditor.snapToCard();
            return runOcr(AUTO_TURN);
        }
        if (e && e.code === 'OCR_UNREADABLE') {
            if (turnsTried === 2) { turnsTried = 3; await turnPhoto(1, 1); }   // both turns failed: the photo goes back the way it was
            backToPhoto();
            showRetakePrompt(true, !!e.sharp);
        } else if (e && e.code === 'OCR_TIMEOUT') {
            // The reader was restarted; the photo stays for Try Again.
            readIndicator.stop(); readIndicator.set(1);
            $('ocrTimeoutModal').classList.remove('hidden');
            $('ocrTryAgainBtn').focus();
        } else if (e && e.code === 'OCR_UNAVAILABLE') {
            backToPhoto();
            cardView.showToast(READER_UNAVAILABLE_MESSAGE);
        } else if (e && e.code === 'OCR_START_FAILED') {
            backToPhoto();
            cardView.showToast(READER_STOPPED_MESSAGE);
        } else {
            backToPhoto();
            cardView.showToast('Could not read that image.');
        }
    } finally {
        readIndicator.hide();
        $('runOcrBtn').disabled = false;
    }
}

// ---- The logo guess (raven575, 2026-11-16): after a read, OCR looks for the logo on the photo and leaves the cut-out,
// in colour, in its vault slot for the card screen to offer. It runs after the read, so the review never waits for it;
// a wipe (or a newer read) in the meantime throws the late guess away. A photo with no likely logo leaves the last one.
let logoGuessRun = 0;
function offerLogoGuess(photo, boxes) {
    const run = ++logoGuessRun;
    setTimeout(() => {
        guessLogo(photo, boxes).then((guess) => {
            if (run !== logoGuessRun || !guess || vaultMode !== 'open') return;
            ocrVault.put('logoGuess', guess);
        }).catch((e) => console.warn('[vCGE] Logo guess skipped:', e && e.message));
    }, 0);
}
globalEventBus.subscribe(Events.VAULT_WIPED, () => { logoGuessRun++; });

// ---- One more photo (raven575, 2026-10-20): a reading that lacks the name or a phone or email asks for another photo,
// three at most. Each reading's text lines wait in OCR's vault slots; the photos themselves are dropped once read.
function heldReadings() {
    return READINGS.map(slot => ocrVault.get(slot)).filter(Boolean).map(reading => reading.lines);
}

function forgetReadings() {
    ocrVault.clearReadings();
    showPhotoCount();
}

// "Photo 2 of 3" on the Capture card while earlier readings of this card are held.
function showPhotoCount() {
    const held = READINGS.filter(slot => ocrVault.get(slot)).length;
    $('photoCountNote').textContent = held ? `Photo ${held + 1} of ${MAX_PHOTOS} of this card: OK reads it together with the earlier ${held === 1 ? 'photo' : 'photos'}.` : '';
    $('photoCountNote').classList.toggle('hidden', !held);
    // A hook for the Capture card's own art (Iris's paw dots): which photo this is, and of how many.
    if (held) Object.assign($('photoCountNote').dataset, { photo: String(held + 1), of: String(MAX_PHOTOS) });
    else { delete $('photoCountNote').dataset.photo; delete $('photoCountNote').dataset.of; }
}

// The photo the lines came from, for the thumbnail that stays in view above them (0.8): the cropped photo while one is
// on the Capture card, else none (a photo already dropped is never brought back).
const reviewPhoto = () => ($('reviewImage').getAttribute('src') ? cropEditor.getCroppedImage() : null);

// The review step with every reading put together: lines no photo could read are listed as Ignore, with a note.
// The text of the first QR code found on any held photo of this card (it waits with that photo's reading).
function heldQr() {
    return READINGS.map(slot => ocrVault.get(slot)).filter(Boolean).map(reading => reading.qr).find(Boolean) || null;
}

function openReviewFrom(readings, photo = null, qr = null) {
    const qrText = qr || heldQr();
    forgetReadings();
    const merged = mergeReadings(readings);
    const unreadable = merged.filter(l => l.unreadable).map(l => ({ text: l.text, role: 'ignore', icon: l.icon || null, check: UNREADABLE_LINE_NOTE }));
    // A QR code's vCard, MECARD or web address is exact: its lines come first and win their fields (MOD07 qrReader.js).
    ocrReview = { lines: withQrLines([...formMapper.classifyLines(merged.filter(l => !l.unreadable)), ...unreadable], parseQrPayload(qrText)), fields: null };
    firstRead = ocrReview.lines.map(line => ({ text: line.text, role: line.role }));
    readMeter = cleanMeter(firstMeter);
    if ((quickMode || (goMode && easyMode())) && quickHandOff()) return;
    renderOcrLines();
    $('ocrBackBtn').classList.toggle('hidden', !$('reviewImage').getAttribute('src'));
    readThumb.show(photo || reviewPhoto());
    showReviewStep('text');
    $('cropReviewModal').classList.remove('hidden');
    showCard('read');
}

const UNREADABLE_LINE_NOTE = 'The reader could not read this line. Type it in and choose what it is, or leave it as Ignore.';

let morePhotoSource = null;   // 'camera' or 'upload': the next photo comes the way the last one did
function askForAnotherPhoto(missing, next) {
    morePhotoSource = camera.lastSource;
    camera.discardPhoto();
    $('ocrMorePhotoText').textContent = `We got most of this card, but not ${describeMissing(missing)}. Can you take one more photo? If the card has a back, flip it over and scan that side; if not, try a different angle or more light.`;
    $('ocrMorePhotoCount').textContent = `This would be photo ${next} of ${MAX_PHOTOS}.`;
    $('ocrMorePhotoModal').classList.remove('hidden');
    $('ocrAnotherPhotoBtn').focus();
}

// Take another photo keeps the readings; Fix it by hand opens the review with what the photos so far could read.
function closeMorePhotoPrompt(another) {
    $('ocrMorePhotoModal').classList.add('hidden');
    if (!another) return openReviewFrom(heldReadings());
    backToPhoto();
    showPhotoCount();
    if (morePhotoSource === 'camera') openCamera();
    else $('imageUpload').click();
}

// Cancel while reading: the reader is stopped at once (MOD04 drops it and anything it read).
function stopOcr() {
    ocrStoppedByUser = true;
    shutdownOCREngine();
}

// After a timeout: Try Again reads the same photo with a fresh reader; Cancel goes back to the photo step.
function closeTimeoutPrompt(retry) {
    $('ocrTimeoutModal').classList.add('hidden');
    if (retry) runOcr();
    else { backToPhoto(); $('retakePhotoBtn').classList.remove('hidden'); }
}

// Back to the photo on the Capture card (its crop step is still there); the Read card's review closes.
function backToPhoto() {
    closeReviewDialog();
    showCard('capture');
}

// Keep only the card (HQ-0479 f3, raven575's pick 14:27 UTC 2026-12-10): once the lines are accepted, the photo is only
// the thumbnail and what Back to photo reads again, so the desk around the card is dropped and the card is kept at the
// size the reader uses (KEEP_CARD_SIDE, ocrWorker.js readerScale). The handles then start at the card's own edges.
const KEEP_CARD_SIDE = 1800;
function keepCardOnly() {
    if (!$('reviewImage').getAttribute('src')) return;
    const img = $('reviewImage');
    if (!cropEditor.touched && Math.max(img.naturalWidth, img.naturalHeight) <= KEEP_CARD_SIDE) return;   // already just the card
    const card = cropEditor.getCroppedImage({ maxSide: KEEP_CARD_SIDE });
    const old = img.getAttribute('src');
    if (card === old) return;
    // held as binary again (HQ-0479 f1); the uncropped photo is let go of
    const url = toPhotoUrl(card);
    img.setAttribute('src', url);
    if (camera.capturedImageDataUrl !== old) releasePhotoUrl(camera.capturedImageDataUrl);
    releasePhotoUrl(old);
    camera.capturedImageDataUrl = url;
}

// Proceed: the review text blinks out (MOD04's deck hook), the deck moves to Fields (MOD02's padlock follows the
// CARD_CHANGED signal), then the details go into the form. A wipe during the blink-out ends it with nothing filled.
// Undo puts the card back as it was before the fill and reopens the lines on the Read card, as last edited, so the
// scan is never lost (raven575, video review 2026-10-17 #59, #60).
let applying = false;
async function applyOcrReview() {
    if (!ocrReview || applying) return;
    applying = true;
    try {
        const { fields, lines } = ocrReview;
        lastScan = lines.map(line => ({ ...line }));
        $('reopenScanBtn').classList.remove('hidden');
        $('readReportBox').classList.toggle('hidden', !firstRead);
        await showCard('fields');
        if (!ocrReview) return;
        closeReviewDialog();
        cardView.changeWithUndo('Form filled. Please check the details.', () => cardView.mergeContact(fields),
            { undone: 'Back to the lines: fix them, then press Proceed.', after: () => { clearUnknownLines(); reopenLastScan(); } });
        // Lines nothing claimed wait in the Fields card's "Unknown" tray to be filed by hand (MOD05, video review #53)
        showUnknownLines(unplacedLines(lines));
        keepCardOnly();
    } finally {
        applying = false;
    }
}

// Go (easy + premium step 4): on while Go is running the steps; the review then shows Go's two ways out. A wipe, an idle
// purge, Cancel on the review or either way out ends it.
let goMode = false;
function setGo(on) {
    goMode = !!on;
    if (goMode) document.documentElement.dataset.go = 'on'; else delete document.documentElement.dataset.go;
    $('goExits').classList.toggle('hidden', !goMode);
}
// Make it fancy (the card maker) or Just the contact (Share): the lines fill the form as Fill details does, then the deck
// moves on to that card.
async function goExit(to) {
    if (!ocrReview) return;
    await applyOcrReview();
    setGo(false);
    await showCard(to);
}

// ---- Quick Scan (raven575, 17:38 UTC 11-24, plan https://claude.ai/artifact/YEBSqjcXcoVBdE9fuSNeo3, yes 18:17 UTC): one
// press on a home-screen button, a long-press shortcut or ?quick opens the camera; the photo takes itself once the card
// holds still (MOD03 autoScan), is cropped to the card and read; a reading that lacks the name or a phone or email takes
// one more look by itself (MAX_PHOTOS in all, readings merged); then the contact goes straight to the phone's own new
// contact screen through MOD08's one hatch, and this card is wiped. The phone's contact screen is the check step. Nothing
// readable enough: the ordinary review opens instead, so an empty contact is never sent.
const QUICK_WIPE_MS = 1500;    // the wipe waits this long after the hand-off, so the contact app has the card first
const QUICK_DONE = 'Sent to Contacts: check it there and tap Save. vCGE wiped this card.';
let quickMode = false;
function setQuick(on) {
    quickMode = !!on;
    camera.autoScan = quickMode;
    if (quickMode) document.documentElement.dataset.quick = 'on'; else delete document.documentElement.dataset.quick;
}
async function startQuickScan() {
    // Never over a locked card or one being worked on: that card stays as it is.
    if (vaultMode !== 'open' || hasWork()) { deckToast('Finish or wipe the card you have open, then press Quick Scan again.'); return false; }
    if (tourOpen()) closeTour();
    setGo(false);
    setQuick(true);
    await showCard('capture');
    camera.discardPhoto();
    openCamera();
    return true;
}
function quickLookAgain(missing) {
    camera.discardPhoto();
    backToPhoto();
    showPhotoCount();
    deckToast(`One more look for ${describeMissing(missing)}: hold the card still.`);
    openCamera();
}
// Check it (raven575, 2026-12-01): Quick Scan always, and Easy mode's Go, open the one-page check before anything leaves.
const easyMode = () => document.documentElement.dataset.easymode === 'on';
function quickHandOff() {
    const { fields } = formMapper.buildFields(ocrReview.lines);
    cardView.mergeContact(fields);
    refresh();
    if (!vcgeQREngine.hasDetails(cardView.getContact())) {
        setQuick(false);
        cardView.clear();
        refresh();
        deckToast('Not enough was read for a contact. Check the lines below.');
        return false;
    }
    const lines = ocrReview.lines;   // closing the review drops ocrReview
    closeReviewDialog();
    openCheckIt(lines);
    return true;
}
// Save to my phone on Check it: the contact goes to the phone's own new-contact screen through MOD08, then this card is wiped.
function checkItSave() {
    if (!vcgeQREngine.hasDetails(cardView.getContact())) { deckToast('There is nothing to save yet. Tap Scan again.'); return; }
    setGo(false);
    expectExternalApp();
    const saved = egressController.newContact();
    if (saved === 'failed') { setQuick(false); cardView.showToast('No app on this phone opens a contact card.'); showCard('share'); return true; }
    flyFalcon();
    setQuick(false);
    setTimeout(() => wipeSession('quick scan', QUICK_DONE), QUICK_WIPE_MS);
    return true;
}
// The ways in: ?quick on the address (the iPhone home-screen icon), the desktop app's --quick-scan, the Android app's launch word
// (MainActivity.kt: vcgeAndroid.quickLaunch() once), and the vcge-quick-scan event for a press while vCGE is already open.
function wireQuickScan() {
    window.addEventListener('vcge-quick-scan', () => { startQuickScan(); });
    const url = new URL(location.href);
    const android = window.vcgeAndroid && typeof window.vcgeAndroid.quickLaunch === 'function' ? window.vcgeAndroid : null;
    if (url.searchParams.has('quick') || (android && android.quickLaunch() === true)) {
        url.searchParams.delete('quick');
        history.replaceState(history.state, '', url.href);
        startQuickScan();
        return;
    }
    // The desktop app started with --quick-scan (lib.rs quick_launch, true once)
    const invoke = window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === 'function' ? window.__TAURI__.core.invoke : null;
    if (invoke) invoke('quick_launch').then((quick) => { if (quick === true) startQuickScan(); }).catch(() => {});
}

// Opens the review step again with the last scan's lines (as last edited), without running OCR again.
function reopenLastScan() {
    if (!lastScan) return;
    ocrReview = { lines: lastScan.map(line => ({ ...line })), fields: null };
    renderOcrLines();
    $('ocrBackBtn').classList.toggle('hidden', !$('reviewImage').getAttribute('src'));
    readThumb.show(reviewPhoto());
    showReviewStep('text');
    $('cropReviewModal').classList.remove('hidden');
    showCard('read');
}

// Send read report (raven575 12-08): the first reading against the lines as the user fixed them, through MOD08's hatch.
async function sendReadReport() {
    if (!firstRead || !lastScan) return;
    const at = new Date().toISOString();
    const report = readReport(firstRead, lastScan, { words: $('readReportWords').checked, at, capture: readMeter });
    const sent = await egressController.shareReadReport(JSON.stringify(report, null, 1), reportFileName(at));
    if (sent.success) cardView.showToast(sent.method === 'copy' ? 'Read report copied: paste it where you want to send it.' : 'Read report ready to send.');
    else if (sent.reason !== 'cancelled') cardView.showToast('This device could not share or copy the read report.');
}

function forgetLastScan() {
    lastScan = null;
    firstRead = null;
    readMeter = null;
    $('reopenScanBtn').classList.add('hidden');
    $('readReportBox').classList.add('hidden');
    $('readReportWords').checked = false;
}

// What a quick lock keeps of the scan in progress: the photo, the open review step (the crop step on the Capture card
// or the text step on the Read card) and the last scan.
function scanSnapshot() {
    // A photo held as a blob: URL is sealed as its pixels (text), never as the pointer, which dies with the page.
    const held = $('reviewImage').getAttribute('src') || null;
    const photo = isBlobUrl(held) ? photoAsDataUrl($('reviewImage')) : held;
    const open = !$('cropReviewModal').classList.contains('hidden') || !$('captureReview').classList.contains('hidden');
    const review = open ? { lines: ocrReview && !$('ocrStepText').classList.contains('hidden') ? ocrReview.lines.map(line => ({ ...line })) : null } : null;
    const readings = READINGS.map(slot => ocrVault.get(slot));
    if (!review && !lastScan && !readings.some(Boolean)) return null;
    return { photo, review, lastScan, firstRead, readMeter, readings };
}


// Puts a scan held through a quick lock back: the review at the step it was on, and "Reopen last scan". The deck goes
// back to the card that was in view when it locked (quickUnlock), not to the review's card.
function restoreScan(scan) {
    if (!scan) return;
    if (scan.photo) {
        camera.capturedImageDataUrl = scan.photo;
        camera.openReview(scan.photo);
    }
    // The first reading comes back whether the lock caught the review still open or the form already filled.
    firstRead = scan.firstRead || null;
    readMeter = cleanMeter(scan.readMeter);
    if (scan.lastScan) {
        lastScan = scan.lastScan;
        $('reopenScanBtn').classList.remove('hidden');
        $('readReportBox').classList.toggle('hidden', !firstRead);
    }
    (scan.readings || []).forEach((reading, i) => { if (reading) ocrVault.put(READINGS[i], reading); });
    showPhotoCount();
    if (!scan.review || !scan.review.lines) return;
    ocrReview = { lines: scan.review.lines, fields: null };
    renderOcrLines();
    showReviewStep('text');
    $('ocrBackBtn').classList.toggle('hidden', !scan.photo);
    readThumb.show(reviewPhoto());
    $('cropReviewModal').classList.remove('hidden');
}

function wireIntake() {
    // Every photo picker gets the grace: Capture's Upload, Export QR's centre logo and the 3D Card's Logo (Play 562)
    ['imageUpload', 'exportQrLogoFile', 'avatarUpload'].forEach(id => $(id).addEventListener('click', expectExternalApp));
    $('imageUpload').addEventListener('change', (e) => {
        camera.handleGalleryUpload(e.target.files[0]);
        e.target.value = '';
    });
    $('startCameraBtn').addEventListener('click', () => { camera.discardPhoto(); showRetakePrompt(false); openCamera(); });
    $('captureBtn').addEventListener('click', () => camera.captureFrame());
    $('switchCameraBtn').addEventListener('click', () => camera.switchCamera());
    $('stopCameraBtn').addEventListener('click', () => { camera.closeCamera(); coolOCREngine(); });
    $('runOcrBtn').addEventListener('click', runOcr);
    // Go (easy + premium step 4): the camera opens; once a photo is in, it is read straight away and the review opens
    // with Go's two ways out. Step by step (the dock's Scan a card) is untouched.
    // Easy touch (step 7): the start is Go. The dock's "Scan a card" on Welcome takes the Go path; caught before the deck's own
    // handler (capture), so the deck does not also move on
    $('dockNext').addEventListener('click', (e) => {
        if (document.documentElement.dataset.easy !== 'on' || document.documentElement.dataset.card !== 'welcome') return;
        e.preventDefault(); e.stopImmediatePropagation();
        $('welcomeGoBtn').click();
    }, true);
    // Easy mode: Go is Quick Scan (the photo takes itself), and "Use a photo or screenshot" reads a picture from the device;
    // both end on Check it.
    $('welcomeGoBtn').addEventListener('click', async (e) => {
        if (easyMode()) { e.stopImmediatePropagation(); startQuickScan(); }
    }, true);
    $('easyPhotoBtn').addEventListener('click', async () => {
        if (vaultMode !== 'open' || hasWork()) { deckToast('Finish or wipe the card you have open first.'); return; }
        setGo(true);
        await showCard('capture');
        $('imageUpload').click();
    });
    initCheckIt({
        getContact: () => cardView.getContact(),
        setContact: (c) => { cardView.setContact(c); refresh(); },
        onSave: checkItSave,
        onAgain: () => { setQuick(false); setGo(false); cardView.clear(); refresh(); if (easyMode()) startQuickScan(); else showCard('capture'); },
        onClose: () => { setQuick(false); setGo(false); showCard('fields'); }
    });
    $('welcomeGoBtn').addEventListener('click', async () => {
        setGo(true);
        await showCard('capture');
        if ($('startCameraBtn').offsetParent) $('startCameraBtn').click();
    });
    $('goFancyBtn').addEventListener('click', () => goExit('card'));
    $('goPlainBtn').addEventListener('click', () => goExit('share'));
    $('ocrStopBtn').addEventListener('click', stopOcr);
    $('ocrTryAgainBtn').addEventListener('click', () => closeTimeoutPrompt(true));
    $('ocrTimeoutCancelBtn').addEventListener('click', () => closeTimeoutPrompt(false));
    $('ocrAnotherPhotoBtn').addEventListener('click', () => closeMorePhotoPrompt(true));
    $('ocrFixByHandBtn').addEventListener('click', () => closeMorePhotoPrompt(false));
    $('rotateLeftBtn').addEventListener('click', () => { showRetakePrompt(false); cropEditor.rotate(-1); });
    $('rotateRightBtn').addEventListener('click', () => { showRetakePrompt(false); cropEditor.rotate(1); });
    // Snap to card moves the handles only when it finds a card; otherwise it says so and leaves them alone.
    snapConfirm = createSnapConfirm({ panel: $('snapConfirm'), preview: $('snapPreview'), okBtn: $('snapOkBtn'), adjustBtn: $('snapAdjustBtn'), host: $('captureReview') }, {
        onOk: () => runOcr(),
        onAdjust: () => deckToast(SNAP_ADJUST),
        reducedMotion: () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches),
    });
    $('snapCardBtn').addEventListener('click', () => { if (!cropEditor.snapToCard()) deckToast('No card edges found. Drag the corners onto the card yourself.'); });
    // Cancel on the crop step drops the photo: back to the viewfinder (Start the camera, or Photo).
    $('cancelReviewBtn').addEventListener('click', () => { if (snapConfirm) snapConfirm.hide(); showRetakePrompt(false); camera.discardPhoto(); if (heldReadings().length) openReviewFrom(heldReadings()); });
    // Type it in: the unreadable photo is dropped and the Fields card opens for typing (or the review, if earlier photos
    // of this card were read).
    $('typeItInBtn').addEventListener('click', async () => {
        showRetakePrompt(false); camera.discardPhoto();
        if (heldReadings().length) return openReviewFrom(heldReadings());
        await showCard('fields');
        $('firstName').focus();
    });
    $('ocrCancelBtn').addEventListener('click', backToPhoto);
    $('ocrBackBtn').addEventListener('click', backToPhoto);
    $('applyOcrBtn').addEventListener('click', applyOcrReview);
    initReadCard({ onBeforeChange: beforeCardChange });
    // Fields card (MOD05): the sample list (MOD06's data), the pop-in on arrival, and "Everything's correct" on to the
    // 3D Card (the padlock hand-off follows the deck's signal; the card view already holds the details in memory).
    // The phone style lives in the mapper (memory only): new scans and edited numbers follow it, and a change restyles
    // every number already on the card.
    initFieldsCard({ samples: isPlain() ? PLAIN_PRESETS : PRESETS, prompt: isPlain() ? PLAIN_SAMPLE_PROMPT : SAMPLE_PROMPT, onSample: (preset) => cardView.loadSample(preset), onDone: () => showCard('card'), onBeforeChange: beforeCardChange, plain: isPlain(),
        phoneFormats: PHONE_FORMATS, phoneStyle: formMapper.phoneStyle,
        onPhoneStyle: (style) => { formMapper.phoneStyle = style; for (let i = 0; i < $('phoneList').children.length; i++) cardView.tidyListValue('phones', i); } });
    initCardTabs();   // the card maker's Colour / Logo / Style / Paper buttons and the mini card (MOD06)
    $('reopenScanBtn').addEventListener('click', reopenLastScan);
    $('readReportBtn').addEventListener('click', sendReadReport);
    // Retake: a camera shot opens the camera again; an upload opens the picker again (on phones it also offers the camera).
    $('retakePhotoBtn').addEventListener('click', () => {
        showRetakePrompt(false);
        backToPhoto();
        if (camera.lastSource === 'camera') { camera.discardPhoto(); openCamera(); }
        else $('imageUpload').click();
    });
    // A new photo starts over at the crop step on the Capture card and drops any text extracted from the previous one.
    globalEventBus.subscribe(Events.IMAGE_CAPTURED, (shot) => {
        showRetakePrompt(false); closeReviewDialog(); forgetLastScan(); $('ocrBackBtn').classList.remove('hidden'); showCard('capture');
        if (snapConfirm) snapConfirm.hide();
        turnsTried = 0;
        // Scan: crop and straighten to the card, then read at once; Back to photo opens the corners to adjust. No card edges
        // in the photo: the crop step stays open and says so.
        // The snap reads the photo's pixels, so it waits until the photo is decoded as well as loaded: WebKit can fire load
        // before its pixels are ready to draw (iPhone CI, PR #65: a clear card in the photo, yet the snap found no edges).
        if (shot && shot.scan) $('reviewImage').addEventListener('load', () => whenDrawable($('reviewImage')).then(() => setTimeout(() => {
            if ($('runOcrBtn').disabled) return;
            // Quick Scan keeps its one press (its check step is the phone's own contact screen); Scan shows the card as it
            // will be read, with Looks good or Adjust corners (raven575, 12-28)
            const snapped = cropEditor.snapToCard();
            if (quickMode) runOcr();
            else if (snapped && snapConfirm && snapConfirm.show(cropEditor.getCroppedImage({ maxSide: 900 }))) return;
            else if (snapped) runOcr();
            else deckToast(SCAN_NO_EDGES);
        }, 0)), { once: true });
        // Go: read the photo as soon as it is on the crop step (its whole frame, as OK would)
        else if (goMode) $('reviewImage').addEventListener('load', () => setTimeout(() => { if (goMode && !$('runOcrBtn').disabled) runOcr(); }, 0), { once: true });
    });
    globalEventBus.subscribe(Events.VAULT_WIPED, () => { setGo(false); setQuick(false); closeCheckIt(); });
    globalEventBus.subscribe(Events.MEMORY_PURGED, () => { setGo(false); setQuick(false); });
}

// ---- Egress (MOD08 only) ---------------------------------------------------------------------------------------

// The QR for an export, drawn by MOD07 from the current contact in the chosen style. Returns what was drawn.
function renderExportQr(canvas, { themed = true, ink = null, pair = null, dots = 'square', eyes = 'square', dotSize = 1, frame = 'none', logo = null, size = 320, sample = null } = {}) {
    const contact = cardView.getContact();
    if (!sample && !vcgeQREngine.hasDetails(contact)) return { ok: false, themed: false };
    const text = sample || vcgeQREngine.generateVCard30({ ...contact, avatarBase64: null });
    const theme = ink ? { card: ink } : themed ? THEMES[themeKeyOf(contact.themePalette)] : null;
    const ok = vcgeQREngine.renderQRCode(canvas, text, { size, theme, pair, dots, eyes, dotSize, frame, logo });
    return { ok, themed: !!(ok && vcgeQREngine.lastRender && vcgeQREngine.lastRender.themed) };
}

function wireEgress() {
    // A share or download may bring another app to the front: the 2-minute idle rule applies, not the screen-off lock or 30 s wipe.
    ['downloadVcfBtn', 'emailBtn', 'smsBtn', 'shareNativeBtn', 'copyVcardBtn']
        .forEach(id => $(id).addEventListener('click', expectExternalApp, true));
    $('downloadVcfBtn').addEventListener('click', () => {
        const saved = egressController.downloadVcf();
        if (!saved) return;
        if (saved === 'failed') { cardView.showToast('No app on this phone opens a contact card.'); return; }
        cardView.showToast(saved === 'contacts' ? 'Opening Contacts: tap Save there to add this contact.' : `Saved ${egressController.fileName('.vcf')}.`);
        flyFalcon();
    });
    // QR PNG: the Export QR pop-up (colours, dots, frame, centre logo) with a live preview; Save PNG downloads it as previewed.
    $('exportQrBtn').addEventListener('click', () => {
        if (egressController.isEmpty()) { cardView.showToast('Add a contact first.'); return; }
        exportQrDialog.open();
    });
    exportQrDialog.init({
        render: renderExportQr,
        logoOption: () => vcgeQREngine.logoOption(vcgeQREngine.generateVCard30({ ...cardView.getContact(), avatarBase64: null })),
        scannedLogo: () => cardView.logoDisplay || null,
        prepareLogo: (source) => prepareLogo(source),
        toast: (message) => cardView.showToast(message),
        delivered: () => flyFalcon({ parcel: true }),
        beforeExternal: expectExternalApp
    });
    // The look's picture drop-downs: each row shows a small code in the current look with that one choice changed.
    // The pictures use a short sample code, not the contact, so they stay quick to draw.
    const QR_THUMB_PX = 96;
    for (const [key, id] of Object.entries(LOOK_SELECTS)) {
        pictureSelect($(id), { render: (value, box) => {
            const look = { ...exportQrDialog.choices, [key]: key === 'dotSize' || key === 'printCm' ? Number(value) : value };
            const canvas = document.createElement('canvas');
            canvas.className = 'export-qr-thumb';
            if (!renderExportQr(canvas, { ...renderOptions(look), size: QR_THUMB_PX, sample: 'vCGE' }).ok) return;
            if (key === 'printCm') canvas.style.width = canvas.style.height = `${Math.round(look.printCm / 5 * 100)}%`;   // bigger print, bigger picture
            box.append(canvas);
        } });
    }
    // QR code design under the card (QR side up): Colours, Dots and Corners, the same lists as Save QR image, dressed as
    // picture drop-downs. A pick changes the code on the card at once and is the look the pop-up and the PDF start from.
    const CARD_QR = { colour: 'cardQrColour', dots: 'cardQrDots', eyes: 'cardQrEyes' };
    const paintCardQr = () => {
        for (const [key, id] of Object.entries(CARD_QR)) {
            const select = $(id);
            if (!select) continue;
            select.value = String(exportQrDialog.choices[key]);
            if (select._picture) select._picture.refresh();
        }
    };
    for (const [key, id] of Object.entries(CARD_QR)) {
        const select = $(id), from = $(LOOK_SELECTS[key]);
        if (!select || !from) continue;
        select.replaceChildren(...[...from.options].map(o => new Option(o.textContent, o.value)));
        select.value = String(exportQrDialog.choices[key]);
        select.addEventListener('change', () => {
            exportQrDialog.choices = cleanChoices({ ...exportQrDialog.choices, [key]: select.value });
            from.value = String(exportQrDialog.choices[key]);   // the pop-up's own list shows it too
            refresh();
            paintCardQr();
        });
        pictureSelect(select, { render: (value, box) => {
            const canvas = document.createElement('canvas');
            canvas.className = 'export-qr-thumb';
            if (!renderExportQr(canvas, { ...renderOptions({ ...exportQrDialog.choices, [key]: value }), frame: 'none', size: QR_THUMB_PX, sample: 'vCGE' }).ok) return;
            box.append(canvas);
        } });
    }
    // A pick made in Save QR image shows on the card too (and in these drop-downs), and a wipe's reset comes back here
    for (const id of Object.values(LOOK_SELECTS)) { const el = $(id); if (el) el.addEventListener('change', () => { refresh(); paintCardQr(); }); }
    globalEventBus.subscribe(Events.VAULT_WIPED, paintCardQr);
    // "Also use this logo on my card": Export wrote the Vault's logo slot; the card view reads it through its own handle.
    egressController.setVault(vaultStore.handle('mod08'));
    const cardVault = vaultStore.handle('mod06');
    // OCR's logo guess: offered on the Logo tab, used only on a tap
    cardVault.onChange('logoGuess', () => cardView.offerLogoGuess(vaultMode === 'open' ? cardVault.get('logoGuess') : null));
    cardVault.onChange('logo', () => {
        const logo = cardVault.get('logo');
        if (!logo || vaultMode !== 'open') return;
        cardView.setAvatar(logo.photo, logo.display);
        refresh();
        markActivity();
    });
    // In the Android app these go through the bridge, which says when no app on the phone can take them.
    // Each asks first: attach the .vcf file or send the details as inline text (raven575's phone run, 2026-11-16).
    const askHowToSend = (kind) => {
        if (egressController.isEmpty()) { cardView.showToast('Add a contact first.'); return; }
        sendChoiceDialog.open(kind, { fileOk: egressController.canAttachFile() });
    };
    $('emailBtn').addEventListener('click', () => askHowToSend('email'));
    $('smsBtn').addEventListener('click', () => askHowToSend('sms'));
    sendChoiceDialog.init({
        onChoose: async (kind, attach) => {
            expectExternalApp();
            const result = kind === 'sms' ? await egressController.triggerSmsShare({ attach }) : await egressController.triggerEmailShare({ attach });
            if (result && result.reason === 'no_app') cardView.showToast(kind === 'sms' ? 'No messaging app on this phone opens a new text.' : 'No email app on this phone opens a new message.');
            else if (result && result.reason === 'no_attach') cardView.showToast('This browser cannot attach files: use Inline text, or Save .vcf file.');
            else if (result && result.reason === 'share_failed') cardView.showToast('Sending did not work: try Inline text or Save .vcf file.');
        }
    });
    // Print / PDF: Themed or Black & White, then one 6 x 3.5 in page through the browser's print dialog.
    $('printCardBtn').addEventListener('click', () => {
        if (egressController.isEmpty()) { cardView.showToast('Add a contact first.'); return; }
        printChoiceDialog.open();
    });
    printChoiceDialog.init({
        onChoose: async (themed, { nameFile = false, content = 'both' } = {}) => {
            expectExternalApp();
            const qr = document.createElement('canvas');
            // The QR is printed in the look chosen in Export QR (colours, dots, corners, dot size, frame, print size), as
            // the PNG is; Black & White keeps the shapes and prints them black on white.
            const look = exportQrDialog.choices;
            const options = themed ? renderOptions(look) : { ...renderOptions(look), themed: false, ink: null, pair: null };
            const drawn = renderExportQr(qr, { ...options, size: PRINT_QR_PX });
            const wanted = themed && look.colour !== 'bw';
            const warned = content !== 'card' && wanted && drawn.ok && !drawn.themed;
            if (warned) cardView.showToast('Those QR colours are not scannable, so the QR is printed in black and white.');
            // The sheet takes a PNG copy of the QR at once, so the drawing canvas can be emptied before the wait for it.
            const printing = egressController.triggerPhysicalPrint({ themed, qrCanvas: drawn.ok ? qr : null, nameFile, qrCm: look.printCm, content });
            qr.width = qr.height = 0;
            const printed = await printing;
            if (printed && printed.success && !warned) { cardView.showToast('Sent to the print dialog.'); flyFalcon(); }
            else if (printed && printed.reason === 'no_print') cardView.showToast('Printing is not available on this phone.');
            else if (printed && printed.reason === 'qr_too_large') cardView.showToast('Too much information for one QR code: print the card instead.');
        }
    });
    $('shareNativeBtn').addEventListener('click', async () => {
        const result = await egressController.triggerQuickShare();
        if (result && result.reason === 'share_unavailable') cardView.showToast('Sharing is not available here: use .vcf, Email or Copy.');
        else if (result && result.reason === 'share_failed') cardView.showToast('Sharing did not work: use .vcf, Email or Copy.');
        // Android Chrome and desktop browsers refuse .vcf files in the share sheet: the details went as readable text.
        else if (result && result.method === 'native_text') cardView.showToast('This browser cannot share a contact file, so the details went as text. To add the contact, use Save .vcf file.');
    });
    // Copy only on request: the clipboard is outside the app, so a wipe cannot clear it.
    $('copyVcardBtn').addEventListener('click', async () => {
        const result = await egressController.copyVCard();
        if (result.success) cardView.showToast('vCard copied. The clipboard is not cleared when vCGE wipes.');
        else if (result.reason === 'empty') cardView.showToast('Add a contact first.');
        else if (result.reason === 'clipboard_unavailable') cardView.showToast('Copying is not available on this device.');
    });
    // Ready to share, on the 3D Card: on to the Share card (the padlock hand-off follows the deck's signal).
    $('readyToShareBtn').addEventListener('click', () => showCard('share'));
    wireHatches();
    wireFalcon();
}

// ---- Audit trail (telemetry visibility) ------------------------------------------------------------------------

function wireAuditLog() {
    const list = $('auditLog');
    const describe = {
        [Events.EXPORT_DISPATCHED]: (d) => `MOD08 egress: ${d.method}`,
        [Events.EGRESS_BLOCKED]: (d) => `Blocked ${d.api} → ${d.url}`,
        [Events.VAULT_UNLOCKED]: (d) => `Vault unlocked (${d.method})`,
        [Events.VAULT_QUICK_LOCKED]: (d) => `Card${d.scanKept ? ' and scan' : ''} hidden behind the PIN (${d.reason})`,
        [Events.VAULT_UNLOCK_METHOD_CHANGED]: (d) => d.change,
        [Events.VAULT_WIPED]: (d) => `Vault wiped${d.reason && d.reason !== 'wipe button' ? ` (${d.reason})` : ''}`,
        [Events.OCR_TEXT_EXTRACTED]: (d) => `OCR text extracted${d.icons ? ` (${d.icons} icon${d.icons === 1 ? '' : 's'} recognised)` : ''}`,
        [Events.MEMORY_PURGED]: (d) => `RAM purged (${d.reason})`
    };
    Object.entries(describe).forEach(([event, fmt]) => {
        globalEventBus.subscribe(event, (data) => {
            const li = document.createElement('li');
            li.textContent = `${new Date().toLocaleTimeString()}  ${fmt(data || {})}`;
            list.prepend(li);
            while (list.children.length > 8) list.lastChild.remove();
        });
    });
}

// ---- Boot ------------------------------------------------------------------------------------------------------

function boot() {
    maskSecretInputs();
    initSettings(document, { hasContacts: () => hasWork() || !vaultStore.isEmpty(), restart: startFresh, previewSound: (level) => playLockChime(readyClick(), level) });   // the one saved entry: hand, colour-blind mode, theme, font, look
    initRangeFill(document);   // the premium sliders' filled track (premium.css)
    initSettingLocks(document);   // Settings sliders locked until their padlock is tapped (raven575 21:46 UTC 2026-12-10; sliders and dials only, 17:54 UTC 2026-12-15)
    // MOD01's deck talks to the other modules only through these hooks (and the CARD_CHANGED signal on the bus).
    useDeck({
        toast: (message) => cardView.showToast(message),
        wipe: () => wipeVault(),
        cancel: () => wipeSession('cancel'),
        showQr: () => cardView.setFlipped(true),
        showFront: () => cardView.setFlipped(false),
        startOver: startFresh    // START OVER opens vCGE afresh the way a wipe does (a reload hangs WebKit on the second)
    });
    cardView.init();
    lockHandoff.init();      // follows the deck's CARD_CHANGED signal
    wipeDialog.init();
    wireAuditLog();
    purgeStartupResidue();
    wireIntake();
    wireEgress();
    $('vaultForm').addEventListener('submit', submitPin);
    $('vaultPin').addEventListener('input', onPinInput);
    $('vaultBiometricBtn').addEventListener('click', unlockWithBiometric);
    $('vaultPin').addEventListener('focus', keepPinInView);
    $('vaultStartOverBtn').addEventListener('click', wipeVault);
    $('lockVaultBtn').addEventListener('click', () => { if (sessionPin.isSet()) quickLock('Lock button'); });
    $('vaultLockNowBtn').addEventListener('click', () => { if (sessionPin.isSet()) { closeSheet('vaultPage'); quickLock('Lock button'); lockedFromVault = true; } });
    $('quickSetupForm').addEventListener('submit', saveSessionPin);
    $('sessionPinInput').addEventListener('input', syncSetupFace);
    drawGhosts();   // raven575's hand-drawn Ghost on the lock screen and PIN setup (CRTV-0149)
    $('quickSetupSkipBtn').addEventListener('click', closeQuickSetup);
    $('setSessionPinBtn').addEventListener('click', openQuickSetup);
    $('pinSwitch').addEventListener('click', togglePin);
    $('biometricSwitch').addEventListener('click', toggleBiometric);
    $('wipeVaultBtn').addEventListener('click', wipeVault);
    $('vaultTimerKeepBtn').addEventListener('click', () => { markActivity(); updateTimerStrip(); });
    $('leaveStayBtn').addEventListener('click', stayOnPage);
    $('leaveConfirmBtn').addEventListener('click', leavePage);
    $('clearFormBtn').addEventListener('click', () => cardView.changeWithUndo('Form cleared.', () => cardView.clear()));
    // Reloaded while on the guard entry (a reload keeps the entry and its state): it is still in place, so the guard is
    // armed without adding another. Entries no longer pile up one per reload; WebKit crashed on a reload after a
    // second guard entry had been added (browser matrix, 2026-10-18; inferred from its log, not proven).
    // Started fresh on the guard entry after a wipe (?guard, wipeDialog.js startFresh): Firefox drops the state on
    // location.replace, so it is put back here, and the mark comes off the address.
    const freshUrl = new URL(location.href);
    if (freshUrl.searchParams.has('guard')) {
        freshUrl.searchParams.delete('guard');
        history.replaceState({ vcgeLeaveGuard: true }, '', freshUrl.href);
    }
    if (history.state && history.state.vcgeLeaveGuard) leaveGuardArmed = true;
    window.addEventListener('popstate', onPopState);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisibilityChange);
    ['pointerdown', 'pointerup', 'keydown', 'input'].forEach(type => document.addEventListener(type, onActivity, true));
    setInterval(() => { updatePurgeCountdown(); checkHiddenDeadline(); checkResetDeadline(); }, 1000);
    // The Vault page's wipe minutes follow Settings at once, not on the next tick.
    new MutationObserver(updatePurgeCountdown).observe(document.documentElement, { attributes: true, attributeFilter: ['data-wipe'] });
    refresh();
    setVaultIndicator();
    updatePurgeCountdown();
    wireQuickScan();
    biometricAvailable().then(ok => { biometricSupported = ok; setVaultIndicator(); });
}

// The ZIP code -> town table (about 0.6 MB, the app's own file) loads the first time the reader has started and is
// reading, so it never slows the page's start or the reader's own start-up (Firefox CI, PR #59: loading it while the
// reader was starting held the reader's start past 60 s). The read takes seconds, so the table is in by the review;
// a card read before it arrives keeps its town as read. Nothing leaves the device.
let zipTownsLoad = null;
function loadZipTowns() {
    if (zipTownsLoad) return;
    zipTownsLoad = import('./vendor/zip-towns/zipTowns.js')
        .then(m => formMapper.setZipTowns(parseZipTowns(m.ZIP_TOWNS)))
        .catch(e => { zipTownsLoad = null; console.warn('[vCGE] ZIP town table not loaded:', e && e.message); });
}

boot();
