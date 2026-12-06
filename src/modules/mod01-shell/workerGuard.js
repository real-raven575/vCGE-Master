/**
 * vCGE-MOD01: network lock for the OCR worker
 * Created by raven575, Herd of Helpers (claude) & gemini
 *
 * A worker has its own fetch and XMLHttpRequest, which the page's interceptor (shell.js) cannot reach, and on a web
 * server the page's CSP meta tag does not apply inside it either. MOD04 starts Tesseract through this classic worker
 * script: it installs the same same-origin rule, then loads the real Tesseract worker named after the '#'.
 * (A fragment, not a query string, so no server or Tauri asset lookup ever sees it.)
 */
(() => {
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
        console.warn(`[Gatekeeper BLOCK] ${api} to ${target} blocked in the OCR worker: direct network egress is not permitted.`);
        return new Error('vCGE Gatekeeper: network egress blocked');
    };

    // The reading model is pinned by its sha256 (Team Vault's idea, HQ-0427): a swapped or damaged file is refused and
    // the reader does not start. A new model (Glyph's own, once raven575 ships it) comes with its new fingerprint here;
    // the unit tests check this matches the bundled file. Where the browser gives no hashing (a plain-http page that is
    // not localhost) the check cannot run and says so.
    const MODEL_FILE = /\/eng\.traineddata\.gz$/;
    const MODEL_SHA256 = '45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91';
    const hex = (buf) => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
    const checkModel = async (response) => {
        const subtle = self.crypto && self.crypto.subtle;
        if (!subtle) { console.warn('[Gatekeeper] No hashing here: the reading model\'s fingerprint was not checked.'); return response; }
        const sum = hex(await subtle.digest('SHA-256', await response.clone().arrayBuffer()));
        if (sum !== MODEL_SHA256) throw new Error(`vCGE Gatekeeper: the reading model does not match its pinned fingerprint (${sum.slice(0, 12)}...)`);
        return response;
    };

    const nativeFetch = self.fetch;
    self.fetch = function (input, init) {
        const url = input instanceof Request ? input.url : String(input);
        if (!isSameOrigin(url)) return Promise.reject(new TypeError(block('fetch', url).message));
        const got = nativeFetch.call(this, input, init);
        return MODEL_FILE.test(new URL(url, here).pathname) ? got.then(r => (r && r.ok ? checkModel(r) : r)) : got;
    };

    const nativeOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        if (!isSameOrigin(url)) throw block('XMLHttpRequest', url);
        return nativeOpen.call(this, method, url, ...rest);
    };

    const nativeImportScripts = self.importScripts.bind(self);
    self.importScripts = (...urls) => {
        const bad = urls.find(u => !isSameOrigin(u));
        if (bad !== undefined) throw block('importScripts', bad);
        return nativeImportScripts(...urls);
    };

    if (self.WebSocket) self.WebSocket = function (url) { throw block('WebSocket', url); };
    if (self.EventSource) self.EventSource = function (url) { throw block('EventSource', url); };

    const worker = decodeURIComponent(here.hash.slice(1));
    if (!worker || !isSameOrigin(worker)) throw block('importScripts', worker || '(no worker script)');
    self.importScripts(new URL(worker, here).href);
})();
