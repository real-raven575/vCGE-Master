/**
 * vCard Generator Engine (vCGE)
 * Copyright (c) 2026 raven575, Herd of Helpers (claude) & gemini
 *
 * Repository: https://github.com/real-raven575/vCGE-Master
 * This source code is licensed under the MIT License found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * vCGE-MOD04: the handwriting reader's worker (a module worker, started only when the user presses Handwritten).
 * It runs the AccuScan line model (MIT, src/vendor/accuscan/model.onnx) with ONNX Runtime Web (MIT,
 * src/vendor/onnxruntime), both bundled: nothing is fetched from anywhere but the app itself.
 *
 * Like MOD01's workerGuard.js for the Tesseract worker, it first locks its own network: a worker has its own fetch,
 * which the page's lock cannot reach, and the page's CSP meta tag does not apply inside it. The engine is imported only
 * after the lock is in place. The model is pinned by its sha256 (Team Vault's idea, HQ-0427): a swapped or damaged file
 * is refused and the reader does not start.
 *
 * Messages in: { type: 'start', base } (the app's base URL), then { type: 'read', id, lines: [{ data, width }] }.
 * Messages out: { type: 'ready' }, { type: 'read', id, lines: [{ text, confidence }] }, or { type: 'error', id?, message }.
 */
import { ctcDecode, LINE_HEIGHT } from './handwritingLines.js';

export const MODEL_SHA256 = '7ecd20c5721f8ee3b16ac89f252915a0d219d348e9f3747230debf661a1386f0';

const here = new URL(self.location.href);
const isSameOrigin = (url) => {
    try {
        const u = new URL(url, here);
        return u.protocol === here.protocol && u.host === here.host;
    } catch (e) { return false; }
};
const block = (api, url) => {
    let target = 'invalid URL';
    try { const u = new URL(url, here); target = `${u.protocol}//${u.host}`; } catch (e) { /* keep the label */ }
    console.warn(`[Gatekeeper BLOCK] ${api} to ${target} blocked in the handwriting worker: direct network egress is not permitted.`);
    return new Error('vCGE Gatekeeper: network egress blocked');
};
const nativeFetch = self.fetch;
self.fetch = function (input, init) {
    const url = input instanceof Request ? input.url : String(input);
    if (!isSameOrigin(url)) return Promise.reject(new TypeError(block('fetch', url).message));
    return nativeFetch.call(this, input, init);
};
if (self.XMLHttpRequest) {
    const nativeOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        if (!isSameOrigin(url)) throw block('XMLHttpRequest', url);
        return nativeOpen.call(this, method, url, ...rest);
    };
}
if (self.WebSocket) self.WebSocket = function (url) { throw block('WebSocket', url); };
if (self.EventSource) self.EventSource = function (url) { throw block('EventSource', url); };

const hex = (buf) => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
let ort = null, session = null;

async function start(base) {
    const vendor = (file) => new URL(`src/vendor/${file}`, base).href;
    if (!isSameOrigin(vendor(''))) throw block('import', vendor(''));
    ort = await import(vendor('onnxruntime/ort.wasm.min.mjs'));
    ort.env.wasm.wasmPaths = vendor('onnxruntime/');
    ort.env.wasm.numThreads = 1;     // no SharedArrayBuffer needed, so no special page headers
    ort.env.wasm.proxy = false;      // already in a worker
    const response = await self.fetch(vendor('accuscan/model.onnx'));
    if (!response.ok) throw new Error(`the handwriting model could not be loaded (${response.status})`);
    const bytes = await response.arrayBuffer();
    const subtle = self.crypto && self.crypto.subtle;
    if (subtle) {
        const sum = hex(await subtle.digest('SHA-256', bytes));
        if (sum !== MODEL_SHA256) throw new Error(`vCGE Gatekeeper: the handwriting model does not match its pinned fingerprint (${sum.slice(0, 12)}...)`);
    } else {
        console.warn('[Gatekeeper] No hashing here: the handwriting model\'s fingerprint was not checked.');
    }
    session = await ort.InferenceSession.create(new Uint8Array(bytes), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
}

async function read(lines) {
    const out = [];
    for (const { data, width } of lines) {
        const result = await session.run({ image: new ort.Tensor('float32', data, [1, 1, LINE_HEIGHT, width]) });
        const probs = result[session.outputNames[0]];
        const [frames, , classes] = probs.dims;
        out.push(ctcDecode(probs.data, frames, classes));
        for (const t of Object.values(result)) if (t && typeof t.dispose === 'function') t.dispose();
    }
    return out;
}

self.onmessage = async (event) => {
    const msg = event.data || {};
    try {
        if (msg.type === 'start') {
            await start(msg.base);
            self.postMessage({ type: 'ready' });
        } else if (msg.type === 'read') {
            if (!session) throw new Error('the handwriting reader has not started');
            self.postMessage({ type: 'read', id: msg.id, lines: await read(msg.lines || []) });
        }
    } catch (error) {
        self.postMessage({ type: 'error', id: msg.id, message: String(error && error.message || error) });
    }
};
