// Vite build for vCGE: bundles index.html + src/main.js (ES modules, CSS, fonts) into dist/ for Tauri.
// src/vendor/ and MOD01's two classic lock scripts are copied verbatim: the classic vendor scripts, the Tesseract
// worker/core/model and the lock scripts are loaded at runtime by URL, not imported, so Vite must not rename or bundle them.
import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

const copyVendor = {
    name: 'vcge-copy-vendor',
    apply: 'build',
    closeBundle() {
        // Fonts are referenced from CSS, so Vite already emits them (hashed) into dist/assets/.
        fs.cpSync(path.resolve('src/vendor'), path.resolve('dist/src/vendor'), {
            recursive: true,
            filter: (src) => !src.includes(`${path.sep}vendor${path.sep}fonts`)
        });
        // The font files themselves were emitted from CSS above, but their OFL licences must travel with them (OFL 1.1 §2),
        // and the notices and vCGE's own licence go at the top of the app (Apache-2.0 §4, BSD). 2026-11-22 IP check.
        fs.mkdirSync(path.resolve('dist/src/vendor/fonts'), { recursive: true });
        fs.readdirSync(path.resolve('src/vendor/fonts')).filter(f => /^LICENSE-.*\.txt$/.test(f)).forEach(f => fs.copyFileSync(
            path.resolve('src/vendor/fonts', f), path.resolve('dist/src/vendor/fonts', f)));
        ['THIRD_PARTY_NOTICES.md', 'LICENSE.md'].forEach(file => fs.copyFileSync(path.resolve(file), path.resolve('dist', file)));
        // MOD01's classic scripts (network lock, OCR worker lock, browser gate) and the bundled "cannot run in this
        // browser" page are loaded by URL too (index.html, the OCR worker, the gate), not imported.
        fs.mkdirSync(path.resolve('dist/src/modules/mod01-shell'), { recursive: true });
        ['netLock.js', 'workerGuard.js', 'browserGate.js'].forEach(file => fs.copyFileSync(
            path.resolve('src/modules/mod01-shell', file), path.resolve('dist/src/modules/mod01-shell', file)));
        fs.cpSync(path.resolve('src/modules/mod01-shell/unsupported'), path.resolve('dist/src/modules/mod01-shell/unsupported'), { recursive: true });
        // MOD04's handwriting reader worker (Handwritten mode) is started by URL too, with the line helpers it imports.
        fs.mkdirSync(path.resolve('dist/src/modules/mod04-ocr'), { recursive: true });
        ['handwritingWorker.js', 'handwritingLines.js'].forEach(file => fs.copyFileSync(
            path.resolve('src/modules/mod04-ocr', file), path.resolve('dist/src/modules/mod04-ocr', file)));
        // The logo (src/assets/brand): the Welcome card and the Thank You page draw it by URL at runtime, so it keeps its path.
        fs.cpSync(path.resolve('src/assets'), path.resolve('dist/src/assets'), { recursive: true });
        // Quick Scan's iPhone home-screen page (quick.html): no script, so it is copied as it is, next to index.html.
        fs.copyFileSync(path.resolve('quick.html'), path.resolve('dist/quick.html'));
        // The printable practice cards (Creative HQ-0481 m5): no script either, copied as it is.
        fs.copyFileSync(path.resolve('practice-cards.html'), path.resolve('dist/practice-cards.html'));
    }
};

// MOD01's browser gate loads the app itself, so index.html has no script tag for src/main.js, only
// <meta name="vcge-app" content="src/main.js">. For the build that meta becomes the module tag Vite bundles from, and
// Vite's tag for the bundle becomes the meta again, now naming the bundle: the browser never fetches it before the gate.
const APP_META = '<meta name="vcge-app" content="src/main.js">';
const gateEntry = {
    name: 'vcge-gate-entry',
    apply: 'build',
    transformIndexHtml: {
        order: 'pre',
        handler(html) {
            if (html.split(APP_META).length !== 2) throw new Error('index.html must name the app once: ' + APP_META);
            return html.replace(APP_META, '<script type="module" src="src/main.js"></script>');
        }
    }
};
const gateEntryOut = {
    name: 'vcge-gate-entry-out',
    apply: 'build',
    enforce: 'post',
    transformIndexHtml: {
        order: 'post',
        handler(html) {
            const tags = html.match(/<script type="module"[^>]*><\/script>/g) || [];
            const src = tags.length === 1 && /\ssrc="(\.\/assets\/[\w-]+\.js)"/.exec(tags[0]);
            if (!src || /rel="modulepreload"/.test(html)) throw new Error('expected exactly one bundled module tag and no preloads, got: ' + tags.join(' '));
            return html.replace(tags[0], `<meta name="vcge-app" content="${src[1]}">`);
        }
    }
};

export default defineConfig({
    base: './',
    clearScreen: false,
    plugins: [gateEntry, gateEntryOut, copyVendor],
    server: { port: 1420, strictPort: true },
    build: {
        outDir: 'dist',
        emptyOutDir: true,
        target: 'es2021',
        // Never inline fonts (the CSP allows font-src 'self' only), the icon sprite (a <use> needs a real URL)
        // or the app icon and wordmark art (every edition loads them from their own bundled file) as data: URLs
        assetsInlineLimit: (file) => (/\.(woff2|svg)$/.test(file) || /[\\/]assets[\\/](brand|maker)[\\/]/.test(file) ? false : undefined)
    }
});
