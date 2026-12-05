/**
 * vCard Generator Engine (vCGE)
 * Copyright (c) 2026 raven575, Herd of Helpers (claude) & gemini
 *
 * Repository: https://github.com/real-raven575/vCGE-Master
 * This source code is licensed under the MIT License found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * vCGE-MOD04: the handwriting reader (Handwritten mode). The photo is cut into lines here (handwritingLines.js) and the
 * AccuScan model reads each line in its own worker (handwritingWorker.js). The worker and its files (about 16 MB) load
 * only the first time Handwritten is used, so card scans never pay for them, and are stopped on every wipe and idle
 * purge like the Tesseract reader, so nothing from a photo outlives them.
 */
import { grayFromDataUrl } from './iconDetector.js';
import { cleanPage, findHandwritingLines, padBox, prepareLine, isReadableLine } from './handwritingLines.js';

const MODULE_ID = 'vCGE-MOD04';
const workerUrl = () => new URL('src/modules/mod04-ocr/handwritingWorker.js', document.baseURI).href;

let worker = null, ready = null, nextId = 1;
const waiting = new Map();

function stopWaiting(message) {
    for (const { reject } of waiting.values()) reject(new Error(message));
    waiting.clear();
}

/** Stops the handwriting reader (shutdownOCREngine calls it on every wipe and idle purge); the next Handwritten scan starts a fresh one. */
export function shutdownHandwritingReader() {
    const w = worker;
    worker = null;
    ready = null;
    stopWaiting('the handwriting reader was stopped');
    if (w) w.terminate();
}

function within(promise, ms, what) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} took longer than ${Math.round(ms / 1000)} s`)), ms); })])
        .finally(() => clearTimeout(timer));
}

function startReader(timeoutMs) {
    if (ready) return ready;
    const w = new Worker(workerUrl(), { type: 'module' });
    worker = w;
    ready = within(new Promise((resolve, reject) => {
        w.onmessage = (event) => {
            const msg = event.data || {};
            if (msg.type === 'ready') return resolve(w);
            const job = msg.id !== undefined && waiting.get(msg.id);
            if (msg.type === 'error' && !job) return reject(new Error(msg.message));
            if (!job) return;
            waiting.delete(msg.id);
            if (msg.type === 'error') job.reject(new Error(msg.message));
            else job.resolve(msg.lines);
        };
        w.onerror = (event) => { const m = (event && event.message) || 'the handwriting reader stopped'; reject(new Error(m)); stopWaiting(m); };
        w.postMessage({ type: 'start', base: document.baseURI });
    }), timeoutMs, 'starting the handwriting reader');
    // A reader that failed to start is not kept: the next Handwritten scan tries a fresh one.
    ready.catch(() => { if (worker === w) shutdownHandwritingReader(); });
    return ready;
}

function readLines(w, lines, timeoutMs) {
    const id = nextId++;
    const job = new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
    w.postMessage({ type: 'read', id, lines }, lines.map(l => l.data.buffer));
    return within(job, timeoutMs, 'reading the handwriting').finally(() => waiting.delete(id));
}

/**
 * Reads the handwriting in a prepared photo (a data URL, as ocrWorker.js prepares it). Returns { lines, boxes } with
 * lines [{ text, confidence }] in reading order and boxes [{ text, confidence, bbox }] in the photo's pixels, or null
 * when no line of writing was found or none read as text. `onStarting(0)` is called when the reader has to load first, `onReading()` when it reads.
 * Rejects when the reader cannot start or read in time; the caller then falls back to the Tesseract reader.
 */
export async function readHandwriting(processedImage, { startTimeoutMs, readTimeoutMs, onStarting = () => {}, onReading = () => {} }) {
    const { gray: photo, width, height } = await grayFromDataUrl(processedImage);
    // Ruled lines, margins and page edges are painted out first, in the copy the lines are read from too
    const { gray, ink } = cleanPage(photo, width, height);
    const found = findHandwritingLines(gray, width, height, ink).map(box => padBox(box, width, height));
    const prepared = found.map(box => ({ box, input: prepareLine(gray, width, height, box) })).filter(p => p.input);
    if (!prepared.length) return null;
    if (!ready) onStarting(0);
    const w = await startReader(startTimeoutMs);
    onReading();
    const read = await readLines(w, prepared.map(p => p.input), readTimeoutMs);
    const lines = [], boxes = [];
    read.forEach((r, i) => {
        if (!r || !isReadableLine(r.text)) return;
        lines.push({ text: r.text, confidence: r.confidence });
        boxes.push({ text: r.text, confidence: r.confidence, bbox: prepared[i].box });
    });
    console.log(`[${MODULE_ID}] Handwriting reader: ${found.length} lines found, ${lines.length} read`);
    return lines.length ? { lines, boxes } : null;
}
