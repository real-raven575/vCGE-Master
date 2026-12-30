/**
 * vCGE-MOD03: Active Camera & Acquisition Subsystem (Iris)
 * Created by raven575, Herd of Helpers (claude) & gemini
 * Target: camera.js (Modular ES Implementation)
 *
 * The Capture card (0.8 redo R2, Creative's CRTV-0020 mock-up): the viewfinder first, with corner brackets marking a
 * business-card frame that turns with the phone and turn green while a card sits in it (a light look at the live picture
 * every WATCH_MS, in memory only, the card finder's own maths); a hint over the picture; zoom chips (.5x, 1x, 2x) that ease
 * into each change, and a pinch for anything between; under it the shutter, a red ring that turns green with the corners,
 * which sinks and fills green when pressed, with a quiet click for each shot (the one sound in vCGE); Photo (upload) and
 * Flip camera either side. While the camera is off the shutter starts it. The shot is exactly what the viewfinder showed (the visible window of
 * the sensor frame, zoom included), never the whole frame. The photo is handed to the crop editor on this card; the
 * bus only ever gets a signal. Messages to the person go through the `toast` hook main.js hands in (Shell's toast).
 */
import { globalEventBus, Events } from '../../share/eventBus.js';
import { isShelved } from '../mod01-shell/edition.js';
import { visibleSourceRect, cardFrameRect, tween, nextSeen, steadyRun, smoothQuad, STEADY_LOOKS, chipFor, quadToView, quadOrientation, outlinePoints, cardReach, quadLongSide } from './viewfinder.js';
import { tipSeen, rememberTipSeen, optionalSoundLevel } from '../mod01-shell/settings.js';
import { SMALL_SIDE } from './cardFinder.js';
import { findCard } from './cardEdges.js';
import { CHIPS, hintChip, edgeArrows, sharpRing, countInDots } from './guides.js';
import { readyClick, playShutterClick } from './shutterClick.js';
import { playLockChime, playPaperSlide } from './cameraSounds.js';
import { isPhotoUrl, toPhotoUrl, releasePhotoUrl } from './photoUrl.js';
import {
    BURST_MS, SCORE_WIDTH, KEEP, WASH_LEVEL, toLuma, sharpness, glareShare, glareIn, cardBox, frameScore, keepBest,
    alignShift, pickAligned, medianBlend, shouldBlend, meanLuma, glareAdvice,
} from './smartBurst.js';

// A web page cannot claim the camera for itself, so the camera is turned off and the user told whenever another app
// shows up: it holds the camera (start fails), takes it away mid-scan (the feed ends or stays muted), or sits in front of
// it as a virtual camera (software that sees every frame before any app does).
const CAMERA_IN_USE_ERRORS = ['NotReadableError', 'TrackStartError'];
const VIRTUAL_CAMERA = /\b(obs|manycam|snap camera|xsplit|virtual|droidcam|camo|mmhmm|ndi|splitcam|vcam|youcam|e2esoft)\b/i;
const MUTE_GRACE_MS = 1000;   // a feed muted this long while the app is in view counts as cut off
const PICKER_GRACE_MS = 5000; // after Upload opens the photo picker, a mute is the picker's (as main.js EXTERNAL_APP_GRACE_MS)
const IN_USE_MESSAGE = 'Another app is using or watching your camera, so vCGE turned it off. Close the other app and try again, or upload a photo instead.';
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const ZOOM_EASE_MS = 320;      // the fader eases into each change rather than snapping
export const SHUTTER_POP_MS = 420;    // the shutter pops back up after a press, at the 3D Card's pace (mod06 SPIN_MS)
export const IRIS_WINK_MS = 700;     // one wink when Iris is tapped on the empty Capture card (camera.css iris-wink)
export const ZOOM_MAX = 4;            // the most the fader or a pinch zooms, the camera's own zoom or the digital one
                                      // (raven575, 2026-10-24: a phone's 8x was too close to help)
export const FIRST_FRAME_WAIT_MS = 1500;   // how long a shutter press waits for the camera's first picture
export const FRAME_WAIT_MS = 120;     // Smart burst: the longest it waits for the next camera frame before it looks anyway
export const WATCH_MS = 250;          // how often the live picture is looked at for a card (the outline follows it; the corners and the shutter turn green)
export const TIP_MS = 6000;           // how long the one-time shutter tip stays in the hint
export const HINT_LOOKING = 'Fit the card inside the corners';
export const HINT_FOUND = 'Hold still, then tap the shutter';
export const HINT_BURST = 'Hold still…';
export const HINT_TIP = 'Green shutter = card found';
export const HINT_AUTO = 'Hold still: the photo takes itself';
export const HINT_CLOSER = 'Move closer: fill the corners with the card';
export const HINT_SHAPE = 'Fit just the card in the corners';
export const HINT_FAINT = 'Faint edges: a darker surface under the card helps';

// The page's element by id, or null where there is no page (the unit tests build the camera from stand-ins)
const byId = (id) => (typeof document !== 'undefined' ? document.getElementById(id) : null);

export class VCGEActiveCamera {
    constructor(config = {}) {
        this.videoEl = config.videoEl || byId('cameraStream');
        this.canvasEl = config.canvasEl || byId('captureCanvas');
        this.zoomSlider = config.zoomSlider || byId('zoomSlider');
        this.zoomDisplay = config.zoomDisplay || byId('zoomDisplay');
        this.viewfinderArea = config.viewfinderArea || byId('viewfinderArea');
        this.cardFrame = config.cardFrame || byId('cardFrame');
        this.shutter = config.shutter || byId('captureBtn');
        this.reviewPanel = config.reviewPanel || byId('captureReview');
        this.reviewImage = config.reviewImage || byId('reviewImage');
        this.eventLog = config.eventLog || byId('eventLog');
        this.cameraPanel = config.cameraPanel || byId('cameraPanel');
        this.toast = typeof config.toast === 'function' ? config.toast : () => {};
        this.irisPeek = config.irisPeek || byId('capIris');
        this.uploadInput = config.uploadInput || byId('imageUpload');
        this.zoomChips = Array.from(config.zoomChips || (byId('zoomChips') ? byId('zoomChips').querySelectorAll('[data-zoom]') : []));
        this.hint = config.hint || byId('camHint');
        this.shutterLabel = config.shutterLabel || byId('shutLbl');
        this.startButton = config.startButton || byId('startCameraBtn');
        this.lightButton = config.lightButton || byId('lightBtn');
        this.outline = config.outline || byId('scanOutline');
        // Creative's live guides (HQ-0481 g4/g5, guides.js)
        this.chip = config.chip || byId('camChip');
        this.chipWord = config.chipWord || byId('camChipWord');
        this.arrows = config.arrows || byId('edgeArrows');
        this.countIn = config.countIn || byId('countIn');
        this.ring = config.ring || byId('sharpRing');
        this.sharp = null;            // the sharpness ring's last few looks (guides.js sharpRing)
        this.glare = 0;               // the share of the card blown out to white in the last look
        this.scanButton = config.scanButton || byId('scanBtn');

        this.currentFacingMode = config.facingMode || 'environment';
        this.activeStream = null;
        this.zoomMode = 'css';        // 'hardware' when the camera zooms itself, else a CSS scale of the preview
        this.currentZoom = 1.0;       // the zoom in effect right now (eases towards targetZoom)
        this.targetZoom = 1.0;
        this.stopZoomTween = null;
        this.zoomInFlight = false;    // a zoom request the camera has not finished yet
        this.queuedZoom = null;       // the newest zoom asked for meanwhile (only the newest is sent)
        this.stopShutterTween = null;
        this.capturedImageDataUrl = null;
        this.lastSource = null;       // 'camera' or 'upload': what Retake goes back to
        this.shot = null;             // how the photo was made, numbers only, for the read report (HQ-0479 m1/m2, photoMeter.js)
        this.lensCount = 0;           // how many cameras the device offers (a count only: never a name or id, Vault HQ-0481)
        this.waitingForFrame = false; // a shutter press is waiting for the camera's first picture
        this.starting = false;        // the camera has been asked for and has not answered yet
        this.pickerOpenUntil = 0;     // the photo picker was opened: a mute until then is the picker's, not another app's
        this.watchTimer = null;       // the look for a card in the live picture
        this.watchCanvas = null;
        this.seen = { found: false, run: 0 };
        this.bursting = false;        // a Smart burst is running: more presses wait for it
        this.hasLight = false;        // the camera has a light (torch) the page may turn on
        this.lightOn = false;
        this.wantLight = false;       // the person turned the light on: it comes back on when the camera opens again (Retake)
        this.liveQuad = null;         // Scan mode: the card's corners last seen, in viewfinder pixels
        this.smooth = null;           // steady corners: the last few looks and the outline shown (viewfinder.js smoothQuad)
        this.guessQuad = null;        // a guess from the printing alone (faint edges), in viewfinder pixels: amber, never found
        this.cardShape = null;        // 'card', 'square' or 'other' (cardEdges.js), and whether all four edges are clearly seen
        this.cardSure = false;
        this.frameTurn = null;        // the way the card in view is held ('landscape' or 'portrait'), which the frame follows
        this.scanNext = false;        // the shot being taken came from Scan: it is cropped to the card and read at once
        this.watchQuad = null;        // the card's corners on the last look ({quad, w, h}), for the burst to score the card only
        this.reach = { dpi: 0, fill: 0, close: false };   // how close the card is (cardReach): the corners go green only when close
        this.autoScan = false;        // Quick Scan: Scan goes off by itself once the card holds still (steadyRun)
        this.steady = { quad: null, run: 0 };
        this.tipUntil = 0;            // the one-time shutter tip shows in the hint until then

        this.initListeners();
    }

    reducedMotion() {
        return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }

    async initCamera() {
        if (this.activeStream) {
            this.activeStream.getTracks().forEach(track => track.stop());
        }
        if (this.cameraPanel) this.cameraPanel.classList.remove('hidden');
        readyClick();                                       // the press that opens the camera readies its sounds
        this.layoutFrame();
        this.starting = true;

        try {
            const constraints = {
                video: {
                    facingMode: { ideal: this.currentFacingMode },
                    width: { ideal: 1920 },
                    height: { ideal: 1080 }
                },
                audio: false
            };

            this.activeStream = await navigator.mediaDevices.getUserMedia(constraints);
            this.starting = false;
            if (this.videoEl) {
                this.videoEl.srcObject = this.activeStream;
            }
            this.logEvent(`Camera stream established (${this.currentFacingMode} mode) - Zero disk cache policy enforced.`);

            const track = this.activeStream.getVideoTracks()[0];
            if (track && VIRTUAL_CAMERA.test(track.label || '')) {
                this.blockCamera(`virtual camera "${track.label}"`);
                return;
            }
            this.watchTrack(track);
            this.setupZoom(track);
            this.setupLight(track);
            this.countLenses();
            if (!tipSeen()) { this.tipUntil = Date.now() + TIP_MS; rememberTipSeen(); }
            this.startWatch();
        } catch (err) {
            this.starting = false;
            if (err && CAMERA_IN_USE_ERRORS.includes(err.name)) this.blockCamera('the camera is held by another app');
            else {
                this.stopCamera();
                if (this.cameraPanel) this.cameraPanel.classList.add('hidden');
                this.logEvent(`Camera access unavailable: ${err.message}. Tap Photo to choose a picture instead.`);
                this.toast('The camera is not available here. Tap Photo to choose a picture instead.');
            }
        }
    }

    // The camera's own zoom when it has one (the fader takes its range, up to ZOOM_MAX), otherwise a digital zoom of the
    // preview.
    setupZoom(track) {
        const capabilities = track && track.getCapabilities ? track.getCapabilities() : {};
        const zoom = capabilities && capabilities.zoom;
        this.zoomMode = zoom && Math.min(zoom.max, ZOOM_MAX) > zoom.min && 'applyConstraints' in track ? 'hardware' : 'css';
        this.zoomInFlight = false; this.queuedZoom = null;
        if (this.zoomSlider) {
            if (this.zoomMode === 'hardware') {
                this.zoomSlider.min = zoom.min; this.zoomSlider.max = Math.min(zoom.max, ZOOM_MAX); this.zoomSlider.step = zoom.step || 0.1;
            } else {
                this.zoomSlider.min = 1; this.zoomSlider.max = ZOOM_MAX; this.zoomSlider.step = 0.1;
            }
            this.zoomSlider.value = this.zoomSlider.min;
        }
        this.currentZoom = this.targetZoom = Number(this.zoomSlider ? this.zoomSlider.min : 1) || 1;
        this.applyZoom(this.currentZoom);
    }

    // Another app taking the camera ends our feed (or mutes it, on some phones); stopping it ourselves fires neither.
    watchTrack(track) {
        if (!track) return;
        const isCurrent = () => !!this.activeStream && this.activeStream.getVideoTracks()[0] === track;
        track.addEventListener('ended', () => {
            if (isCurrent()) this.blockCamera('the camera was taken by another app');
        });
        track.addEventListener('mute', () => {
            setTimeout(() => {
                if (isCurrent() && track.muted && document.visibilityState === 'visible' && Date.now() >= this.pickerOpenUntil) this.blockCamera('the camera feed was cut off');
            }, MUTE_GRACE_MS);
        });
    }

    blockCamera(reason) {
        this.stopCamera();
        if (this.cameraPanel) this.cameraPanel.classList.add('hidden');
        this.logEvent(`Camera turned off: ${reason}.`);
        this.showInUseNotice();
    }

    // The pop-up is built here on first use, so the camera module needs nothing from the page markup.
    showInUseNotice() {
        let notice = document.getElementById('cameraInUseModal');
        if (!notice) {
            notice = document.createElement('div');
            notice.id = 'cameraInUseModal';
            notice.className = 'hidden fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4';
            const box = document.createElement('div');
            box.className = 'bg-white dark:bg-slate-900 rounded-2xl p-6 max-w-sm w-full space-y-3 shadow-2xl';
            box.setAttribute('role', 'alertdialog');
            box.setAttribute('aria-labelledby', 'cameraInUseTitle');
            box.setAttribute('aria-describedby', 'cameraInUseMessage');
            const title = document.createElement('h2');
            title.id = 'cameraInUseTitle';
            title.className = 'text-lg font-bold';
            title.textContent = 'Camera turned off';
            const message = document.createElement('p');
            message.id = 'cameraInUseMessage';
            message.className = 'text-xs text-slate-500 dark:text-slate-400';
            message.textContent = IN_USE_MESSAGE;
            const row = document.createElement('div');
            row.className = 'flex justify-end';
            const ok = document.createElement('button');
            ok.id = 'cameraInUseOkBtn';
            ok.type = 'button';
            ok.className = 'px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-500 text-slate-950 font-semibold text-sm transition';
            ok.textContent = 'OK';
            ok.addEventListener('click', () => notice.classList.add('hidden'));
            row.append(ok);
            box.append(title, message, row);
            notice.append(box);
            document.body.append(notice);
        }
        notice.classList.remove('hidden');
        document.getElementById('cameraInUseOkBtn').focus();
    }

    initListeners() {
        if (this.zoomSlider) {
            this.zoomSlider.addEventListener('input', (e) => this.zoomTo(parseFloat(e.target.value)));
        }
        this.zoomChips.forEach(chip => chip.addEventListener('click', () => this.pickZoom(chip.dataset.zoom)));
        this.wirePinch();
        if (this.shutter) {
            // Sinks on the press, pops back (with the shared overshoot) on the release; the shot is taken on the click.
            this.shutter.addEventListener('pointerdown', () => this.pressShutter(true));
            ['pointerup', 'pointercancel', 'pointerleave'].forEach(t => this.shutter.addEventListener(t, () => this.pressShutter(false)));
        }
        if (this.uploadInput) {
            // Upload turns the camera off before the picker opens. Left running, the picker pauses the feed while the page
            // is still in view (Android Chrome), which read as another app taking the camera: the viewfinder closed and the
            // in-use notice popped up under the picker. A feed we stop ourselves sends no mute or ended event.
            this.uploadInput.addEventListener('click', () => { this.pickerOpenUntil = Date.now() + PICKER_GRACE_MS; this.closeCamera(); });
        }
        if (this.scanButton) this.scanButton.addEventListener('click', () => this.scan());
        if (this.lightButton) {
            this.lightButton.addEventListener('click', () => { this.wantLight = !this.lightOn; this.setLight(this.wantLight); });
        }
        if (this.irisPeek) {
            // A hidden delight: one slow wink per tap, never repeated on its own, and skipped under reduce motion.
            this.irisPeek.addEventListener('click', () => this.wink());
        }
        if (this.viewfinderArea && typeof ResizeObserver !== 'undefined') {
            new ResizeObserver(() => this.layoutFrame()).observe(this.viewfinderArea);
        }
        window.addEventListener('resize', () => this.layoutFrame());
    }

    // The card frame: a 3.5 : 2 guide that fills most of the viewfinder, landscape or upright to match it.
    layoutFrame() {
        if (!this.viewfinderArea || !this.cardFrame) return;
        const w = this.viewfinderArea.clientWidth, h = this.viewfinderArea.clientHeight;
        const r = cardFrameRect(w, h, this.frameTurn);
        if (!r.width) return;
        this.cardFrame.style.left = `${r.x}px`;
        this.cardFrame.style.top = `${r.y}px`;
        this.cardFrame.style.width = `${r.width}px`;
        this.cardFrame.style.height = `${r.height}px`;
        this.cardFrame.dataset.orientation = r.orientation;
    }

    // The fader sets a target; the zoom in effect eases there over ZOOM_EASE_MS (at once under reduce motion).
    zoomTo(value) {
        const target = Number(value);
        if (!Number.isFinite(target)) return;
        this.targetZoom = target;
        this.markZoomChips();
        if (this.stopZoomTween) this.stopZoomTween();
        this.stopZoomTween = tween(this.currentZoom, target, ZOOM_EASE_MS, (z) => this.applyZoom(z), { instant: this.reducedMotion() });
    }

    // A zoom chip: the zoom it names, kept inside what this camera can do (a camera that cannot go wider than 1x stays at
    // 1x for .5x), set on the slider that holds the zoom's value and eased into as before.
    pickZoom(value) {
        const min = Number(this.zoomSlider ? this.zoomSlider.min : 1) || 1, max = Number(this.zoomSlider ? this.zoomSlider.max : ZOOM_MAX) || ZOOM_MAX;
        const z = Math.min(max, Math.max(min, Number(value) || 1));
        if (this.zoomSlider) this.zoomSlider.value = String(z);
        this.zoomTo(z);
    }

    // The chip for the zoom being asked for shows pressed; a pinch to a zoom between them leaves none pressed.
    markZoomChips() {
        const at = chipFor(this.targetZoom, this.zoomChips.map(c => Number(c.dataset.zoom)));
        this.zoomChips.forEach((chip, i) => chip.setAttribute('aria-pressed', String(i === at)));
    }

    // A pinch follows the fingers: the zoom changes at once, and the fader moves with it.
    setZoomNow(value) {
        const min = Number(this.zoomSlider ? this.zoomSlider.min : 1) || 1, max = Number(this.zoomSlider ? this.zoomSlider.max : ZOOM_MAX) || ZOOM_MAX;
        const z = Math.min(max, Math.max(min, Number(value) || min));
        if (this.stopZoomTween) { this.stopZoomTween(); this.stopZoomTween = null; }
        this.targetZoom = z;
        if (this.zoomSlider) this.zoomSlider.value = String(z);
        this.applyZoom(z);
    }

    applyZoom(z) {
        this.currentZoom = z;
        if (this.zoomDisplay) this.zoomDisplay.textContent = `${z.toFixed(1)}x`;
        this.markZoomChips();
        const track = this.activeStream ? this.activeStream.getVideoTracks()[0] : null;
        if (this.zoomMode === 'hardware' && track) {
            this.sendHardwareZoom(track, z);
            if (this.videoEl) this.videoEl.style.transform = '';
        } else if (this.videoEl) {
            this.videoEl.style.transform = z > 1 ? `scale(${z})` : '';
        }
    }

    // The camera's own zoom takes a moment per change. A request for every step of the ease (or of a pinch) piled up,
    // and they finished out of order: the picture jumped back and forth and could stop at an old zoom (raven575, Chrome
    // on Android, 2026-10-24). So one request at a time, and while it runs only the newest zoom is kept, sent next: the
    // last zoom asked for is always the last one the camera gets.
    sendHardwareZoom(track, z) {
        this.queuedZoom = z;
        if (this.zoomInFlight) return;
        // A camera stopped or restarted meanwhile has its own requests (setupZoom starts them afresh): leave them be
        const current = () => !!this.activeStream && this.activeStream.getVideoTracks()[0] === track;
        const next = () => {
            if (!current()) return;
            const want = this.queuedZoom;
            this.queuedZoom = null;
            this.zoomInFlight = want !== null;
            if (want === null) return;
            track.applyConstraints({ advanced: [{ zoom: want }] }).then(next, () => {
                if (!current()) return;
                this.zoomInFlight = false; this.queuedZoom = null;
                this.zoomMode = 'css'; this.applyZoom(this.currentZoom);
            });
        };
        next();
    }

    // Pinch on the viewfinder zooms the camera, not the page (raven575, 2026-10-24: the page zoomed instead). Two fingers
    // scale the zoom they started from; past the fader's ends the pinch starts again from there, so turning back zooms
    // back at once. A finger that moves before the second lands is taken by Chrome as a scroll (its pointer is cancelled,
    // and the second finger gets none), so that pinch is followed from the touches. Presses on the fader or the shutter
    // are theirs.
    wirePinch() {
        const area = this.viewfinderArea;
        if (!area) return;
        const points = new Map();
        let start = null, touchPinch = false;
        const span = (p) => Math.max(1, Math.hypot(p[1].x - p[0].x, p[1].y - p[0].y));
        const begin = (p) => { start = p.length >= 2 ? { zoom: this.targetZoom, dist: span(p) } : null; };
        const pinchTo = (p) => {
            if (!start || !this.activeStream) return;
            const want = start.zoom * span(p) / start.dist;
            this.setZoomNow(want);
            if (want !== this.targetZoom) begin(p);
        };
        const own = (e) => !e.target.closest || !e.target.closest('.r2-zoom, button, input, label');
        area.addEventListener('pointerdown', (e) => {
            if (e.pointerType === 'mouse' || !own(e)) return;
            touchPinch = false;
            points.set(e.pointerId, { x: e.clientX, y: e.clientY });
            begin(Array.from(points.values()));
        });
        area.addEventListener('pointermove', (e) => {
            if (!points.has(e.pointerId) || touchPinch) return;
            points.set(e.pointerId, { x: e.clientX, y: e.clientY });
            const p = Array.from(points.values());
            if (p.length >= 2) pinchTo(p);
        });
        ['pointerup', 'pointercancel'].forEach(t => area.addEventListener(t, (e) => { if (points.delete(e.pointerId)) begin(Array.from(points.values())); }));
        const touchPoints = (e) => [e.touches[0], e.touches[1]].map(t => ({ x: t.clientX, y: t.clientY }));
        area.addEventListener('touchstart', (e) => {
            if (e.touches.length !== 2 || points.size >= 2 || !own(e)) return;
            touchPinch = true;
            begin(touchPoints(e));
        }, { passive: true });
        area.addEventListener('touchmove', (e) => { if (touchPinch && e.touches.length >= 2 && points.size < 2) pinchTo(touchPoints(e)); }, { passive: true });
        ['touchend', 'touchcancel'].forEach(t => area.addEventListener(t, (e) => { if (touchPinch && e.touches.length < 2) { touchPinch = false; start = null; } }, { passive: true }));
        // A trackpad pinch arrives as a wheel with Ctrl held; Safari's own pinch events must not zoom the page
        area.addEventListener('wheel', (e) => {
            if (!e.ctrlKey || !this.activeStream) return;
            e.preventDefault();
            this.setZoomNow(this.targetZoom * Math.exp(-e.deltaY / 100));
        }, { passive: false });
        ['gesturestart', 'gesturechange'].forEach(t => area.addEventListener(t, (e) => e.preventDefault()));
    }

    wink() {
        if (!this.irisPeek || this.reducedMotion() || isShelved() || this.irisPeek.classList.contains('wink')) return;
        this.irisPeek.classList.add('wink');
        setTimeout(() => this.irisPeek.classList.remove('wink'), IRIS_WINK_MS);
    }

    pressShutter(down) {
        if (!this.shutter) return;
        if (down) {
            if (this.stopShutterTween) this.stopShutterTween();
            this.shutter.dataset.pressed = '1';
            readyClick();   // the press is what lets the click's sound start
            this.shutter.style.transform = 'scale(0.9)';
            return;
        }
        // A release while pressed starts the pop; a later pointerleave (the viewfinder closing) must not cut it short.
        if (this.shutter.dataset.pressed !== '1') return;
        delete this.shutter.dataset.pressed;
        if (this.stopShutterTween) this.stopShutterTween();
        this.stopShutterTween = tween(0.9, 1, SHUTTER_POP_MS, (s) => { this.shutter.style.transform = s === 1 ? '' : `scale(${s})`; }, { instant: this.reducedMotion() });
    }

    // Looks at the live picture every WATCH_MS for a card (cardFinder.js on a small copy of what the viewfinder shows, drawn
    // into a canvas of its own that is emptied straight after). Two looks in a row must agree before the corners and the
    // shutter change colour, so they never flicker.
    startWatch() {
        this.stopWatch();
        this.watchTimer = setInterval(() => this.lookForCard(), WATCH_MS);
    }

    lookForCard() {
        const v = this.videoEl;
        if (!this.activeStream || this.bursting || !v || !v.videoWidth || !v.videoHeight || typeof document === 'undefined') return;
        try {
            const viewW = this.viewfinderArea ? this.viewfinderArea.clientWidth : v.videoWidth;
            const viewH = this.viewfinderArea ? this.viewfinderArea.clientHeight : v.videoHeight;
            const r = visibleSourceRect(viewW, viewH, v.videoWidth, v.videoHeight, this.zoomMode === 'css' ? this.currentZoom : 1);
            const scale = Math.min(1, SMALL_SIDE / Math.max(r.width, r.height));
            const w = Math.max(1, Math.round(r.width * scale)), h = Math.max(1, Math.round(r.height * scale));
            const c = this.watchCanvas || (this.watchCanvas = document.createElement('canvas'));
            c.width = w; c.height = h;
            const ctx = c.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(v, r.x, r.y, r.width, r.height, 0, 0, w, h);
            const pixels = ctx.getImageData(0, 0, w, h);
            const card = findCard(pixels, { estimate: true });
            c.width = c.height = 0;                         // no copy of the picture is kept
            // A guess from the printing alone (faint edges) is shown amber and never counts as found
            const quad = card && card.how !== 'print' ? card.quad : null;
            this.guessQuad = card && card.how === 'print' ? quadToView(card.quad, w, h, viewW, viewH) : null;
            if (quad) { this.cardShape = card.shape; this.cardSure = card.sure; }
            this.seen = nextSeen(this.seen, !!quad);
            // Scan mode: the outline follows the card, steadied over the last few looks (smoothQuad: no jumping); a look
            // that misses keeps the last outline while the card still counts as found (no flicker), and the frame turns to
            // the way the card is held
            if (quad) {
                this.smooth = smoothQuad(this.smooth, quad, w, h);
                this.liveQuad = quadToView(this.smooth.shown, w, h, viewW, viewH);
                this.watchQuad = { quad: this.smooth.shown, w, h };
            }
            if (!this.seen.found) { this.liveQuad = null; this.watchQuad = null; this.smooth = null; this.cardShape = null; this.cardSure = false; }
            // Shine on the card and how sharp it is, inside the card's own box (smartBurst.js), for the chips and the ring
            const box = this.seen.found && this.watchQuad ? cardBox(this.watchQuad.quad, w, h, w, h) : null;
            this.glare = box ? glareIn(pixels.data, w, box) : 0;
            this.sharp = sharpRing(this.sharp, box ? sharpness(pixels.data, w, h, box) : null);
            // Close enough to read: the card's size in video pixels (dots per inch across it), or how much of the corners it fills
            if (this.seen.found && this.liveQuad) {
                const frame = cardFrameRect(viewW, viewH, this.frameTurn);
                const fill = quadLongSide(this.liveQuad) / Math.max(1, frame.width, frame.height);
                this.reach = cardReach(this.watchQuad.quad, w, r.width, fill, this.reach.close);
            } else if (!this.seen.found) this.reach = { dpi: 0, fill: 0, close: false };
            if (this.seen.found && quad) {
                const turn = quadOrientation(quad);
                if (turn !== this.frameTurn) { this.frameTurn = turn; this.layoutFrame(); }
            }
            this.steady = steadyRun(this.steady, this.seen.found ? quad : null, w, h);
            this.showFound(this.seen.found);
            // The shot takes itself only for a business card's shape whose four edges are all clearly seen (raven575, 12-28)
            if (this.autoScan && this.reach.close && this.cardSure && this.cardShape === 'card' && this.steady.run >= STEADY_LOOKS) { this.steady = { quad: null, run: 0 }; this.scan(); }
        } catch {
            // A picture that cannot be read this time (a camera mid-switch) is simply looked at again next time
        }
    }

    stopWatch() {
        if (this.watchTimer !== null) { clearInterval(this.watchTimer); this.watchTimer = null; }
        if (this.watchCanvas) { this.watchCanvas.width = this.watchCanvas.height = 0; }
        this.seen = { found: false, run: 0 };
        this.steady = { quad: null, run: 0 };
        this.liveQuad = null;
        this.watchQuad = null;
        this.smooth = null;
        this.guessQuad = null;
        this.cardShape = null;
        this.cardSure = false;
        this.sharp = null;
        this.glare = 0;
        this.reach = { dpi: 0, fill: 0, close: false };
        this.wasNear = false;
        if (this.frameTurn) { this.frameTurn = null; this.layoutFrame(); }
        this.showFound(false);
    }

    // Green corners and a green shutter while a card is in view and close enough to read; a card seen but too far keeps
    // the corners amber (.far) and says "Move closer". The hint and the shutter's label say the same in words.
    showFound(on) {
        // Something four-sided but not a card's shape (a card with the hand holding it, a phone, a book) stays amber
        const odd = on && this.cardShape === 'other';
        const near = on && this.reach.close && !odd, far = on && !near;
        // The lock chime (HQ-0479 g11): once as the card locks in, again only after it was lost or too far
        if (near && !this.wasNear) playLockChime(readyClick(), optionalSoundLevel());
        this.wasNear = near;
        if (this.viewfinderArea) {
            this.viewfinderArea.classList[near ? 'add' : 'remove']('found');
            this.viewfinderArea.classList[far ? 'add' : 'remove']('far');
        }
        if (this.shutter) this.shutter.classList[near ? 'add' : 'remove']('ready');
        if (this.hint) this.hint.textContent = odd ? HINT_SHAPE : far ? HINT_CLOSER : !on && this.guessQuad ? HINT_FAINT : on ? (this.autoScan ? HINT_AUTO : HINT_FOUND) : (Date.now() < this.tipUntil ? HINT_TIP : HINT_LOOKING);
        if (this.outline) {
            const guess = !on && !!this.guessQuad;
            const pts = on && this.liveQuad ? outlinePoints(this.liveQuad) : guess ? outlinePoints(this.guessQuad) : '';
            const poly = this.outline.querySelector ? this.outline.querySelector('polygon') : null;
            if (poly) poly.setAttribute('points', pts);
            if (this.outline.classList) this.outline.classList[guess ? 'add' : 'remove']('guess');
            if (pts) this.outline.classList.remove('hidden'); else this.outline.classList.add('hidden');
        }
        if (this.scanButton) { if (on && !this.bursting) this.scanButton.classList.remove('hidden'); else this.scanButton.classList.add('hidden'); }
        this.showGuides(on, near);
        if (this.shutterLabel) this.shutterLabel.textContent = near ? 'Card found' : odd ? 'Not a card shape' : far ? 'Move closer' : (this.activeStream ? 'Looking…' : 'Camera off');
    }

    // Creative's live guides (HQ-0481 g4/g5): one chip, the edge arrows, the 3-dot count-in (Quick Scan) and the
    // sharpness ring. Nothing shows while the card is not in view, and the ring is left alone during a burst (its hold ring).
    showGuides(on, near) {
        const live = on && !this.bursting && !!this.activeStream;
        const chip = live ? hintChip({ found: true, close: this.reach.close, shape: this.cardShape, quad: this.liveQuad, glare: this.glare, steady: this.steady ? this.steady.run : 0 }) : null;
        if (this.chip) {
            if (chip) { this.chip.dataset.chip = chip; if (this.chipWord) this.chipWord.textContent = CHIPS[chip]; this.chip.classList.remove('hidden'); }
            else { this.chip.classList.add('hidden'); delete this.chip.dataset.chip; }
        }
        const viewW = this.viewfinderArea ? this.viewfinderArea.clientWidth : 0, viewH = this.viewfinderArea ? this.viewfinderArea.clientHeight : 0;
        const sides = live && this.liveQuad ? edgeArrows(this.liveQuad, viewW, viewH) : [];
        if (this.arrows) {
            this.arrows.classList[sides.length ? 'remove' : 'add']('hidden');
            if (this.arrows.querySelectorAll) this.arrows.querySelectorAll('.edge-arrow').forEach(a => a.classList[sides.includes(a.dataset.edge) ? 'remove' : 'add']('hidden'));
        }
        const dots = live && this.autoScan && near && this.cardSure && this.cardShape === 'card' ? countInDots(this.steady ? this.steady.run : 0, STEADY_LOOKS) : 0;
        if (this.countIn) {
            this.countIn.classList[dots ? 'remove' : 'add']('hidden');
            if (this.countIn.querySelectorAll) this.countIn.querySelectorAll('i').forEach((d, i) => d.classList[i < dots ? 'add' : 'remove']('on'));
        }
        if (this.ring && !this.bursting) this.ring.dataset.level = live && this.sharp && this.sharp.level ? this.sharp.level : '';
    }

    // The burst's hold ring (HQ-0481 g5): one sweep over the burst, then a check as the photo is made
    holdRing(state) {
        if (!this.ring) return;
        if (state === 'hold') {
            this.ring.classList.remove('sweep');
            this.ring.dataset.level = 'hold';
            void this.ring.getBoundingClientRect?.();       // start the sweep from empty
            this.ring.classList.add('sweep');
        } else {
            this.ring.classList.remove('sweep');
            this.ring.dataset.level = state === 'done' ? 'done' : '';
            // the check stays a moment, then the ring is clear for the next look
            if (state === 'done') setTimeout(() => { if (this.ring.dataset.level === 'done') this.ring.dataset.level = ''; }, 900);
        }
    }

    stopCamera() {
        if (this.stopZoomTween) { this.stopZoomTween(); this.stopZoomTween = null; }
        this.queuedZoom = null;
        if (this.activeStream) {
            this.activeStream.getTracks().forEach(track => track.stop());
            this.activeStream = null;
        }
        this.stopWatch();
        this.lightOn = false;                               // a stopped camera's light is off
        this.hasLight = false;
        if (this.lightButton) { this.lightButton.classList.add('hidden'); this.lightButton.setAttribute('aria-pressed', 'false'); }
        if (this.videoEl) { this.videoEl.srcObject = null; this.videoEl.style.transform = ''; }
    }

    // The light (raven575, 22:16 UTC 11-10): a button over the viewfinder, shown only when the camera has a torch the
    // page may switch. It comes back on when the camera opens again if the person had it on.
    setupLight(track) {
        let caps = {};
        try { caps = track && typeof track.getCapabilities === 'function' ? track.getCapabilities() || {} : {}; } catch (e) { caps = {}; }
        this.hasLight = !!caps.torch;
        this.lightOn = false;
        if (this.lightButton) {
            if (this.hasLight) this.lightButton.classList.remove('hidden'); else this.lightButton.classList.add('hidden');
            this.lightButton.setAttribute('aria-pressed', 'false');
        }
        if (this.hasLight && this.wantLight) this.setLight(true);
    }

    async setLight(on) {
        const track = this.activeStream && this.activeStream.getVideoTracks()[0];
        if (!track || !this.hasLight) return false;
        try {
            await track.applyConstraints({ advanced: [{ torch: !!on }] });
            this.lightOn = !!on;
        } catch (e) {
            this.toast(on ? 'The light would not turn on.' : 'The light would not turn off.');
        }
        if (this.lightButton) this.lightButton.setAttribute('aria-pressed', String(this.lightOn));
        return this.lightOn === !!on;
    }

    closeCamera() {
        this.stopCamera();
        if (this.cameraPanel) this.cameraPanel.classList.add('hidden');
    }

    switchCamera() {
        this.currentFacingMode = this.currentFacingMode === 'environment' ? 'user' : 'environment';
        this.initCamera();
    }

    // Upload: the standard image picker; anything that is not an image, or is over 10 MB, is turned away with a toast.
    handleGalleryUpload(file) {
        if (!file) return;
        if (!/^image\//.test(file.type || '')) {
            this.toast('That file is not a photo. Choose an image file.');
            return;
        }
        if (file.size > MAX_UPLOAD_BYTES) {
            this.toast('That photo is over 10 MB. Choose a smaller one.');
            return;
        }
        this.lastSource = 'upload';
        this.shot = { source: 'upload' };
        // The photo is held as binary (a blob: URL, HQ-0479 f1), never as text: its bytes go into a Blob of our own
        file.arrayBuffer().then(bytes => {
            this.publishCapture(URL.createObjectURL(new Blob([bytes], { type: file.type })), 'GALLERY_IMPORT');
        }).catch(() => this.toast('That photo could not be opened. Choose another.'));
    }

    // The shot is the window of the sensor frame the viewfinder showed (object-fit: cover plus the digital zoom), so
    // what is on the screen is what is read. With the camera's own zoom the frame already is the zoomed view.
    // The first picture can come a moment after the viewfinder opens: a press before it waits for it instead of taking a
    // black photo, and says so if none comes.
    captureFrame() {
        // The camera is off: the shutter starts it (as Start the camera does), and the next press takes the shot
        if (!this.activeStream) { if (!this.starting && this.startButton) this.startButton.click(); return; }
        if (!this.canvasEl || !this.videoEl) return;
        const video = this.videoEl;
        if (video.videoWidth && video.videoHeight) { this.takeShot(); return; }
        if (this.waitingForFrame) return;
        this.waitingForFrame = true;
        let timer = null;
        const done = (gotFrame) => {
            video.removeEventListener('loadeddata', onFrame);
            video.removeEventListener('resize', onFrame);
            clearTimeout(timer);
            this.waitingForFrame = false;
            if (!this.activeStream) return;                 // the camera was closed meanwhile (Close, a lock, a wipe)
            if (gotFrame) this.takeShot();
            else this.toast('The camera is still starting. Try again in a moment.');
        };
        const onFrame = () => { if (video.videoWidth && video.videoHeight) done(true); };
        video.addEventListener('loadeddata', onFrame);
        video.addEventListener('resize', onFrame);
        timer = setTimeout(() => done(false), FIRST_FRAME_WAIT_MS);
    }

    // How many cameras the device offers, for the read report (HQ-0479 m1): only the count is kept, never a name or id.
    countLenses() {
        const md = navigator.mediaDevices;
        if (!md || typeof md.enumerateDevices !== 'function') return;
        md.enumerateDevices().then(list => { this.lensCount = list.filter(d => d.kind === 'videoinput').length; }).catch(() => {});
    }

    // Scan (raven575, 23:50 UTC 11-16, like a phone's own scanner): shown while a card is in the outline. The same Smart
    // burst as the shutter; the photo is then cropped and straightened to the card and read at once (main.js), and Back to
    // photo on the Read card opens the corners to adjust.
    scan() {
        if (!this.activeStream || this.bursting || !this.seen.found) return;
        this.scanNext = true;
        this.captureFrame();
        if (!this.bursting) this.scanNext = false;          // no shot started (no picture yet): an ordinary press later stays ordinary
    }

    // Smart burst (CAM-0028, raven575 03:32 UTC 11-13: put the new camera in the app). The press watches the camera for
    // BURST_MS: every frame of the same visible window is scored on a small copy and the best KEEP are held; the sharpest
    // becomes the photo, blended with the others only when it shows shine. One click at the press; more presses wait.
    // If the camera closes meanwhile (Close, a lock, a wipe) everything is dropped and no photo is made.
    takeShot() {
        if (this.bursting) return;
        this.bursting = true;
        playShutterClick();
        this.holdRing('hold');
        if (this.hint) this.hint.textContent = HINT_BURST;
        const video = this.videoEl;
        const videoW = video.videoWidth || 1280, videoH = video.videoHeight || 720;
        const viewW = this.viewfinderArea ? this.viewfinderArea.clientWidth : videoW;
        const viewH = this.viewfinderArea ? this.viewfinderArea.clientHeight : videoH;
        const r = visibleSourceRect(viewW, viewH, videoW, videoH, this.zoomMode === 'css' ? this.currentZoom : 1);
        const doc = this.canvasEl.ownerDocument || document;
        const scale = Math.min(1, SCORE_WIDTH / r.width);
        const sw = Math.max(3, Math.round(r.width * scale)), sh = Math.max(3, Math.round(r.height * scale));
        const small = doc.createElement('canvas');
        small.width = sw; small.height = sh;
        const sctx = small.getContext('2d', { willReadFrequently: true });
        // Score only the card (HQ-0479 s1): the box around the corners the watch last saw, on the score copy's scale
        const box = this.seen.found && this.watchQuad ? cardBox(this.watchQuad.quad, this.watchQuad.w, this.watchQuad.h, sw, sh) : null;
        let kept = [];
        const spare = [];                                   // canvases of dropped frames, reused for the next frame
        let frames = 0;
        const started = performance.now();
        const watchDpi = this.seen.found && this.reach ? this.reach.dpi : null;   // how close the watch saw the card at the press
        const free = () => {
            for (const c of [...kept.map(k => k.full), ...spare, small]) c.width = c.height = 0;
            kept = []; spare.length = 0;
            this.bursting = false;
            this.scanNext = false;
            this.holdRing(null);
        };
        const grab = () => {
            if (!this.activeStream) { free(); return; }
            try {
                const full = spare.pop() || doc.createElement('canvas');
                full.width = r.width; full.height = r.height;
                full.getContext('2d').drawImage(video, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
                sctx.drawImage(full, 0, 0, sw, sh);
                const px = sctx.getImageData(0, 0, sw, sh).data;
                const glare = glareIn(px, sw, box);
                frames++;
                const { dropped } = keepBest(kept, { full, px, glare, score: frameScore(sharpness(px, sw, sh, box), glare) }, KEEP);
                if (dropped) spare.push(dropped.full);
            } catch (e) {
                free();
                this.logEvent(`Smart burst stopped: ${e.message}`);
                this.toast('The photo could not be taken. Try again.');
                return;
            }
            if (performance.now() - started >= BURST_MS) finish(); else next();
        };
        // The next camera frame (requestVideoFrameCallback), or a short wait where there is none or no frame comes
        const next = () => {
            let done = false, timer = null;
            const go = () => { if (done) return; done = true; clearTimeout(timer); grab(); };
            timer = setTimeout(go, FRAME_WAIT_MS);
            if (typeof video.requestVideoFrameCallback === 'function') video.requestVideoFrameCallback(go);
        };
        const finish = () => {
            const best = kept[0];
            let used = 1;                                   // frames in the photo: 1, or how many were blended
            const ctx = this.canvasEl.getContext('2d');
            this.canvasEl.width = r.width;
            this.canvasEl.height = r.height;
            if (shouldBlend(best.glare, kept.length) && sw >= 64 && sh >= 64) {
                const ref = toLuma(best.px, sw, sh);
                const shifts = kept.map((f, i) => (i === 0 ? { ref: true, dx: 0, dy: 0, err: 0 } : alignShift(ref, toLuma(f.px, sw, sh), sw, sh)));
                const use = pickAligned(shifts);
                const k = r.width / sw;
                const chosen = kept.map((f, i) => ({ f, s: shifts[i] })).filter((_, i) => use[i]);
                if (shouldBlend(best.glare, chosen.length)) {
                    const data = medianBlend(chosen.map(({ f, s }) => ({
                        data: f.full.getContext('2d').getImageData(0, 0, r.width, r.height).data, dx: Math.round(s.dx * k), dy: Math.round(s.dy * k),
                    })), r.width, r.height);
                    ctx.putImageData(new ImageData(data, r.width, r.height), 0, 0);
                    used = chosen.length;
                }
            }
            if (used === 1) ctx.drawImage(best.full, 0, 0);
            const advice = glareAdvice(best.glare, this.lightOn, meanLuma(best.px), this.hasLight, glareShare(best.px, WASH_LEVEL));
            this.capturedImageDataUrl = this.canvasEl.toDataURL('image/png');
            this.canvasEl.width = this.canvasEl.height = 0;     // no second copy of the photo left in the canvas
            const scan = this.scanNext;
            this.shot = { source: 'camera', frames, blended: used, burstMs: performance.now() - started, watchDpi, lenses: this.lensCount };
            free();
            this.lastSource = 'camera';
            this.closeCamera();                                 // the shot is taken; Retake opens the camera again
            this.holdRing('done');
            playPaperSlide(readyClick(), optionalSoundLevel());   // the photo slides onto the crop step (HQ-0479 g11)
            this.publishCapture(this.capturedImageDataUrl, `${scan ? 'SCAN' : 'SMART_BURST'}: ${used > 1 ? `${used} frames blended of ${frames}` : `best of ${frames} frames`}`, { scan });
            if (advice) this.toast(advice.kind === 'light-on' || advice.kind === 'light-off' ? `${advice.text} Tap Retake, then the light button.` : advice.text);
        };
        grab();
    }

    // The captured image stays in memory and is handed only to the crop editor; the bus gets a signal, never the photo.
    publishCapture(dataUrl, sourceMode, { scan = false } = {}) {
        this.logEvent(`Image captured (${sourceMode}). ${scan ? 'Cropping to the card and reading it.' : 'Check the crop, then press OK.'}`);
        globalEventBus.publish(Events.IMAGE_CAPTURED, { sourceMode, scan, timestamp: Date.now() });
        this.openReview(dataUrl);
    }

    // The photo is held as a blob: URL (photoUrl.js); the one it replaces is let go of.
    openReview(src) {
        const url = toPhotoUrl(src);
        if (!isPhotoUrl(url)) return;                       // only this page's own pictures: a blob: URL or a data: image
        const old = this.reviewImage ? this.reviewImage.getAttribute('src') : null;
        if (old && old !== url) releasePhotoUrl(old);
        if (this.capturedImageDataUrl && this.capturedImageDataUrl !== url && this.capturedImageDataUrl !== old) releasePhotoUrl(this.capturedImageDataUrl);
        this.capturedImageDataUrl = url;
        if (this.reviewImage) this.reviewImage.src = url;
        if (this.reviewPanel) this.reviewPanel.classList.remove('hidden');
    }

    // Drops the photo: the review closes and the card goes back to Take or Upload.
    discardPhoto() {
        const old = this.reviewImage ? this.reviewImage.getAttribute('src') : null;
        releasePhotoUrl(old);
        if (this.capturedImageDataUrl !== old) releasePhotoUrl(this.capturedImageDataUrl);
        this.capturedImageDataUrl = null;
        this.lastSource = null;
        this.shot = null;
        if (this.reviewImage) this.reviewImage.removeAttribute('src');
        if (this.reviewPanel) this.reviewPanel.classList.add('hidden');
    }

    logEvent(msg) {
        if (this.eventLog) this.eventLog.innerText = `> ${msg}`;
    }
}
