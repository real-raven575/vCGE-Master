// vCGE app wrappers (Windows, macOS, Linux, Android): checks of the wrapper files themselves, in Node (`npm run test:wrappers`).
// The app inside every wrapper is the same web build; these checks guard what each wrapper adds around it:
// no internet, no extra permissions, the pinned Tauri versions (DESKTOP DEPENDENCIES LOCK), the vCGE icons.
import { readFileSync, existsSync, readdirSync } from 'node:fs';

const ROOT = new URL('..', import.meta.url).pathname;
const read = (p) => readFileSync(ROOT + p, 'utf8');
const ANDROID = 'src-tauri/gen/android/app/src/';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; process.stdout.write(`FAIL ${name} ${detail}\n`); }
};
const permissions = (xml) => [...xml.matchAll(/<uses-permission\s+android:name="([^"]+)"/g)].map(m => m[1]);

// --- Android ---
{
  const main = read(ANDROID + 'main/AndroidManifest.xml');
  const perms = permissions(main);
  ok('Android: release manifest asks for no internet', !perms.includes('android.permission.INTERNET'), perms.join(','));
  // USE_BIOMETRIC (raven575 tap 15:18 UTC 2026-11-18, "Build fingerprint unlock into the Android app"): an install-time
  // permission to show Android's own fingerprint prompt; the app never sees the fingerprint itself
  ok('Android: CAMERA and USE_BIOMETRIC are the only permissions',
    perms.length === 2 && perms[0] === 'android.permission.CAMERA' && perms[1] === 'android.permission.USE_BIOMETRIC', perms.join(','));
  ok('Android: a phone without a camera can still install it',
    /android:name="android\.hardware\.camera"\s+android:required="false"/.test(main));
  ok('Android: no app backup of settings', /android:allowBackup="false"/.test(main));
  ok('Android: cleartext traffic comes from the build type', /android:usesCleartextTraffic="\$\{usesCleartextTraffic\}"/.test(main));

  const debug = permissions(read(ANDROID + 'debug/AndroidManifest.xml'));
  ok('Android: only debug builds add INTERNET (dev server), nothing else',
    debug.length === 1 && debug[0] === 'android.permission.INTERNET', debug.join(','));
  ok('Android: no other build type adds permissions',
    ['release', 'profile'].every(t => !existsSync(ROOT + ANDROID + t + '/AndroidManifest.xml')));

  // raven575's phone run (2026-11-14): the top of the app was under the status bar, and Save .vcf added no contact
  const activity = read(ANDROID + 'main/java/app/vcge/vcge/MainActivity.kt');
  ok('Android: the app is padded clear of the status bar, navigation bar and camera cut-out (edge to edge draws under them)',
    /enableEdgeToEdge\(\)/.test(activity) && /setOnApplyWindowInsetsListener/.test(activity)
      && /Type\.systemBars\(\)\s+or\s+WindowInsetsCompat\.Type\.displayCutout\(\)/.test(activity) && /setPadding\(bars\.left,\s*bars\.top,\s*bars\.right/.test(activity));
  ok('Android: the open keyboard pads the bottom too, so a field being typed in stays in view', /Type\.ime\(\)/.test(activity) && /maxOf\(bars\.bottom,\s*keyboard\.bottom\)/.test(activity));
  ok('Android: Save .vcf hands the card to Contacts (vcgeAndroid.addContact opens a text/x-vcard through the FileProvider)',
    /addJavascriptInterface\(ContactBridge\(\),\s*"vcgeAndroid"\)/.test(activity) && /@JavascriptInterface\s+fun addContact\(vcard: String, fileName: String\): Boolean/.test(activity)
      && /Intent\.ACTION_VIEW/.test(activity) && /"text\/x-vcard"/.test(activity) && /FileProvider\.getUriForFile/.test(activity) && /FLAG_GRANT_READ_URI_PERMISSION/.test(activity));
  ok('Android: the handed-over card is kept only in the app cache and deleted on return to vCGE and at start',
    /File\(cacheDir,\s*"contact"\)/.test(activity) && /override fun onResume\(\)\s*\{\s*super\.onResume\(\)\s*clearContactFiles\(\)/.test(activity)
      && (activity.match(/clearContactFiles\(\)/g) || []).length >= 5);
  // raven575's second phone run (2026-11-14 22:2x UTC): Email, Text message, Share, Save QR image and Print failed in the WebView
  ok('Android: Email and Text message open the phone\'s apps (SENDTO mailto:/smsto:), never a link in the WebView',
    /fun email\(subject: String, body: String\): Boolean/.test(activity) && /ACTION_SENDTO,\s*Uri\.parse\("mailto:"\)/.test(activity) && /EXTRA_SUBJECT/.test(activity)
      && /fun sms\(body: String\): Boolean/.test(activity) && /ACTION_SENDTO,\s*Uri\.parse\("smsto:"\)\)\.putExtra\("sms_body"/.test(activity));
  ok('Android: Share hands the .vcf to the share menu through the FileProvider, with read permission',
    /fun shareContact\(vcard: String, fileName: String, title: String\): Boolean/.test(activity) && /Intent\.ACTION_SEND\)/.test(activity)
      && /EXTRA_STREAM/.test(activity) && /Intent\.createChooser/.test(activity) && /File\(cacheDir,\s*"share"\)/.test(activity));
  ok('Android: shared cards are cleared at start and before the next share (not on return: the app may still be reading)',
    /clearContactFiles\(\)\s*clearShareFiles\(\)/.test(activity) && !/onResume\(\)\s*\{[^}]*clearShareFiles/.test(activity));
  ok('Android: Save QR image writes the PNG to Downloads through MediaStore (no storage permission), Android 10 and later',
    /fun savePng\(base64: String, fileName: String\): Boolean/.test(activity) && /MediaStore\.Downloads\.EXTERNAL_CONTENT_URI/.test(activity)
      && /VERSION_CODES\.Q/.test(activity) && /IS_PENDING, 0/.test(activity) && !/WRITE_EXTERNAL_STORAGE/.test(main));
  ok('Android: Print opens Android\'s print screen for the page on the UI thread, named by the page',
    /fun print\(jobName: String\): Boolean/.test(activity) && /runOnUiThread/.test(activity) && /PrintManager/.test(activity) && /createPrintDocumentAdapter\(name\)/.test(activity));
  // Play 0.8.1 phone test (raven575, 2026-12-01): Attach vCard under Email and Text opened the share menu, not the app
  ok('Android: Email with the .vcf opens a mail app by name (no selector, which Android 14+ refuses), else a list of only mail apps',
    /fun emailFile\(vcard: String, fileName: String, subject: String, body: String\): Boolean/.test(activity)
      && !/selector\s*=/.test(activity)
      && /openIn\(fileApps\(Uri\.parse\("mailto:"\), send\), send, "Email with"\)/.test(activity));
  ok('Android: Text with the .vcf opens the default messaging app by name, else a list of only messaging apps',
    /fun smsFile\(vcard: String, fileName: String, body: String\): Boolean/.test(activity)
      && /fileApps\(Uri\.parse\("smsto:"\), send\)/.test(activity) && /getDefaultSmsPackage/.test(activity)
      && /openIn\(defaultApp\.ifEmpty \{ apps \}, send, "Text with"\)/.test(activity));
  ok('Android: attach targets are apps that answer the link AND take a .vcf through Send, one Send screen per app',
    /queryIntentActivities\(Intent\(Intent\.ACTION_SENDTO, link\), 0\)/.test(activity) && /queryIntentActivities\(send, 0\)/.test(activity)
      && /it\.exported && it\.packageName in linkApps/.test(activity) && /distinctBy \{ it\.packageName \}/.test(activity));
  ok('Android: one app opens straight away; several get a pick list of only those apps (EXTRA_INITIAL_INTENTS)',
    /if \(apps\.size == 1\) return launch\(first\)/.test(activity) && /EXTRA_INITIAL_INTENTS, rest/.test(activity));
  ok('Android: the full share menu opens for Attach only when no app of that kind takes a .vcf, and its title says so',
    /launch\(Intent\.createChooser\(send, "No email app takes the card\. Send it with"\)\)/.test(activity)
      && /launch\(Intent\.createChooser\(send, "No messaging app takes the card\. Send it with"\)\)/.test(activity));
  const queries = (main.match(/<queries>[\s\S]*?<\/queries>/) || [''])[0];
  ok('Android: <queries> lets vCGE see mail apps, messaging apps and apps that take a .vcf (Android 11+ hides them otherwise)',
    /SENDTO" \/>\s*<data android:scheme="mailto"/.test(queries) && /SENDTO" \/>\s*<data android:scheme="smsto"/.test(queries)
      && /action\.SEND" \/>\s*<data android:mimeType="text\/x-vcard"/.test(queries));
  ok('Android: <queries> adds no permission (the release manifest still asks only for CAMERA)',
    !/uses-permission/.test(queries) && !/QUERY_ALL_PACKAGES/.test(main));
  // raven575's Android run (2026-11-16): a PIN was set but no fingerprint option showed (the WebView has no WebAuthn)
  ok('Android: fingerprint unlock signs with a session key in the Android Keystore that needs a strong biometric each time',
    /fun fingerprintSetUp\(\): String/.test(activity) && /"AndroidKeyStore"/.test(activity) && /setUserAuthenticationRequired\(true\)/.test(activity)
      && /setInvalidatedByBiometricEnrollment\(true\)/.test(activity) && /AUTH_BIOMETRIC_STRONG/.test(activity) && /ECGenParameterSpec\("secp256r1"\)/.test(activity));
  ok('Android: the signature is made only inside the fingerprint prompt\'s CryptoObject, with "Use PIN" as the way out',
    /fun fingerprintSign\(id: String, challenge: String, title: String\): Boolean/.test(activity) && /BiometricPrompt\.CryptoObject\(signer\)/.test(activity)
      && /result\.cryptoObject\?\.signature/.test(activity) && /setNegativeButtonText\("Use PIN"\)/.test(activity) && /Authenticators\.BIOMETRIC_STRONG/.test(activity));
  ok('Android: the fingerprint prompt is made in onCreate and the session key is deleted at every start and on clear',
    /deleteFingerprintKey\(\)\s*fingerprintPrompt = BiometricPrompt\(this/.test(activity) && /fun fingerprintClear\(\)\s*\{\s*deleteFingerprintKey\(\)/.test(activity));
  ok('Android: the answer goes back to the page with only an id, a status word and the signature',
    /window\.__vcgeFingerprintDone\('\$safeId', '\$status', '\$signature'\)/.test(activity) && /replace\(Regex\("\[\^A-Za-z0-9_-\]"\), ""\)/.test(activity));
  // Regression guard (raven575's Play run 0.8.1, 2026-12-01: "the biometric lock is missing again"; the bridge from
  // 2026-11-18 sat in an unmerged branch, so Play builds shipped without it): every bridge call that biometric.js needs
  // must be a @JavascriptInterface in MainActivity, or nativeFingerprint() finds no bridge and the Vault hides the row.
  {
    const bio = read('src/modules/mod02-vault/biometric.js');
    const needed = (bio.match(/\[('fingerprint\w+'(?:,\s*'fingerprint\w+')*)\]\.every/) || ['', ''])[1].match(/fingerprint\w+/g) || [];
    const exposed = [...activity.matchAll(/@JavascriptInterface\s+fun (fingerprint\w+)\(/g)].map(m => m[1]);
    ok('Android: every fingerprint call biometric.js looks for is exposed by the app (the Vault shows "Face or fingerprint")',
      needed.length === 4 && needed.every(f => exposed.includes(f)), `needed ${needed.join(',')} exposed ${exposed.join(',')}`);
    ok('Android: biometricAvailable() asks the app bridge before WebAuthn (the WebView has none)',
      /export async function biometricAvailable\(bridge = nativeFingerprint\(\)\)/.test(bio) && /bridge\.fingerprintStatus\(\) === 'ok'/.test(bio));
  }
  ok('Android: the bridge still never loads a page or opens a web link (no ACTION_VIEW on http)', !/https?:\/\//.test(activity.replace(/\/\/.*$/gm, '')));
  // Quick Scan (raven575, 2026-11-24): long-press shortcut, home-screen widget and pulldown tile all open MainActivity with
  // one action; the page asks once (quickLaunch) or hears vcge-quick-scan; the hand-off is the phone's own Create contact.
  const quick = read(ANDROID + 'main/java/app/vcge/vcge/QuickScan.kt');
  const shortcuts = read(ANDROID + 'main/res/xml/shortcuts.xml');
  const widgetInfo = read(ANDROID + 'main/res/xml/quick_scan_widget_info.xml');
  ok('Android Quick Scan: the long-press shortcut opens MainActivity with the Quick Scan action',
    /android:action="app\.vcge\.vcge\.QUICK_SCAN"/.test(shortcuts) && /android:targetClass="app\.vcge\.vcge\.MainActivity"/.test(shortcuts)
      && /<meta-data android:name="android\.app\.shortcuts" android:resource="@xml\/shortcuts"/.test(main)
      && /<action android:name="app\.vcge\.vcge\.QUICK_SCAN" \/>/.test(main) && /QUICK_SCAN_ACTION = "app\.vcge\.vcge\.QUICK_SCAN"/.test(quick));
  ok('Android Quick Scan: the widget is one button that opens Quick Scan, never on a timer',
    /<receiver\s+android:name="\.QuickScanWidget"/.test(main) && /android\.appwidget\.provider/.test(main) && /android:updatePeriodMillis="0"/.test(widgetInfo)
      && /setOnClickPendingIntent\(R\.id\.quick_scan_button,\s*quickScanPendingIntent\(context\)\)/.test(quick) && /PendingIntent\.FLAG_IMMUTABLE/.test(quick));
  ok('Android Quick Scan: the pulldown tile is bound only by the system and asks for the unlock on a locked phone',
    /android:name="\.QuickScanTile"\s+[^>]*android:permission="android\.permission\.BIND_QUICK_SETTINGS_TILE"/.test(main)
      && /if \(isLocked\) unlockAndRun \{ open\(\) \} else open\(\)/.test(quick));
  ok('Android Quick Scan: the page is told once at start, or at once when vCGE is already open',
    /quickPending = intent\?\.action == QUICK_SCAN_ACTION/.test(activity) && /fun quickLaunch\(\): Boolean/.test(activity)
      && /override fun onNewIntent\(intent: Intent\)/.test(activity) && /dispatchEvent\(new Event\('vcge-quick-scan'\)\)/.test(activity));
  ok('Android Quick Scan: the hand-off opens the phone\'s own Create contact screen (ACTION_INSERT, no contacts permission)',
    /fun newContact\(json: String\): Boolean/.test(activity) && /Intent\(ContactsContract\.Intents\.Insert\.ACTION\)\.setType\(ContactsContract\.RawContacts\.CONTENT_TYPE\)/.test(activity)
      && /ContactsContract\.Intents\.Insert\.DATA/.test(activity) && !/READ_CONTACTS|WRITE_CONTACTS/.test(main));
  ok('Android Quick Scan: the widget\'s colours are fixed in the app (vCGE teal, the phone\'s own colours on Android 12+), no saved setting',
    existsSync(ROOT + ANDROID + 'main/res/values-v31/quick_scan_colors.xml') && !/SharedPreferences|getSharedPreferences|dataStore/.test(quick));
  const paths = read(ANDROID + 'main/res/xml/file_paths.xml');
  ok('Android: the FileProvider shares the app cache, where the card is written', /<cache-path\s+name="[^"]+"\s+path="\."/.test(paths) && /\$\{applicationId\}\.fileprovider/.test(main));
  const gradle = read('src-tauri/gen/android/app/build.gradle.kts');
  ok('Android: release builds refuse cleartext traffic', /defaultConfig\s*\{[^}]*usesCleartextTraffic"\]\s*=\s*"false"/.test(gradle));
  ok('Android: package id matches the desktop identifier', /applicationId\s*=\s*"app\.vcge\.vcge"/.test(gradle));
  ok('Android: the fingerprint prompt comes from androidx.biometric 1.1.0 (stable)', /implementation\("androidx\.biometric:biometric:1\.1\.0"\)/.test(gradle));
  ok('Android: no signing key or password in the repo', !/storePassword|keyPassword|storeFile/.test(gradle));

  for (const d of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
    ok(`Android: vCGE launcher icons at ${d}`, ['ic_launcher', 'ic_launcher_round', 'ic_launcher_foreground']
      .every(n => existsSync(`${ROOT}${ANDROID}main/res/mipmap-${d}/${n}.png`)));
  }
  ok('Android: the default Tauri launcher art is gone', !existsSync(ROOT + ANDROID + 'main/res/drawable-v24/ic_launcher_foreground.xml'));
  ok('Android: app name is vCGE', /<string name="app_name">"?vCGE"?<\/string>/.test(read(ANDROID + 'main/res/values/strings.xml')));
}

// --- Desktop + Android shared Tauri config ---
{
  const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
  const csp = conf.app.security.csp;
  ok('Tauri: CSP default-src is self', /(^|;)\s*default-src 'self'\s*(;|$)/.test(csp), csp);
  ok('Tauri: CSP connects only to self and the app bridge',
    /connect-src 'self' ipc: http:\/\/ipc\.localhost;/.test(csp), csp);
  ok('Tauri: CSP names no outside site', !/https:\/\/|wss?:/.test(csp), csp);
  ok('Tauri: the app loads the bundled web build', conf.build.frontendDist === '../dist' && conf.build.beforeBuildCommand === 'npm run build');
  ok('Tauri: one window, no remote URL', conf.app.windows.length === 1 && !conf.app.windows[0].url);
  ok('Tauri: installers for every desktop system', conf.bundle.active === true && conf.bundle.targets === 'all');

  const cap = JSON.parse(read('src-tauri/capabilities/default.json'));
  ok('Tauri: only the three app permissions (old key delete, Quick Scan start-up question, close window)',
    JSON.stringify(cap.permissions) === JSON.stringify(['allow-delete-device-secret', 'allow-quick-launch', 'core:window:allow-close']), JSON.stringify(cap.permissions));
  ok('Tauri: no plugins that reach out (http, updater, shell, opener)',
    !/tauri-plugin-(http|updater|shell|opener|websocket|upload)/.test(read('src-tauri/Cargo.toml')));
}

// --- Quick Scan on the desktop (raven575, 2026-11-24): a Start menu entry (Windows) and a right-click action (Linux) ---
{
  const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
  const nsh = read('src-tauri/' + conf.bundle.windows.nsis.installerHooks);
  const desktop = read('src-tauri/' + conf.bundle.linux.deb.desktopTemplate);
  const lib = read('src-tauri/src/lib.rs');
  const caps = JSON.parse(read('src-tauri/capabilities/default.json'));
  ok('Desktop Quick Scan: the Windows installer adds "vCGE Quick Scan" to the Start menu with --quick-scan, and removes it on uninstall',
    /NSIS_HOOK_POSTINSTALL[\s\S]*CreateShortcut "\$SMPROGRAMS\\vCGE Quick Scan\.lnk" "\$INSTDIR\\\$\{MAINBINARYNAME\}\.exe" "--quick-scan"/.test(nsh)
      && /NSIS_HOOK_POSTUNINSTALL[\s\S]*Delete "\$SMPROGRAMS\\vCGE Quick Scan\.lnk"/.test(nsh));
  ok('Desktop Quick Scan: the Linux menu entry has a Quick Scan action (deb and rpm)',
    conf.bundle.linux.rpm.desktopTemplate === conf.bundle.linux.deb.desktopTemplate && /Actions=quick-scan;/.test(desktop) && /\[Desktop Action quick-scan\]\s+Name=Quick Scan\s+Exec=\{\{exec\}\} --quick-scan/.test(desktop));
  ok('Desktop Quick Scan: the page may ask quick_launch (declared and allowed), and it answers true only once',
    /commands\(&\["delete_device_secret", "quick_launch"\]\)/.test(read('src-tauri/build.rs')) && caps.permissions.includes('allow-quick-launch')
      && /fn quick_launch\(\) -> bool \{\s*QUICK_SCAN\.swap\(false, Ordering::SeqCst\)/.test(lib));
}

// --- macOS: the camera reason the bundler merges into vCGE.app (macOS stops an app that opens the camera without one) ---
{
  const plist = read('src-tauri/Info.plist');
  ok('macOS: Info.plist gives a camera reason', /<key>NSCameraUsageDescription<\/key>\s*<string>[^<]{20,}<\/string>/.test(plist));
  ok('macOS: Info.plist opens no network exceptions', !/NSAppTransportSecurity|NSAllowsArbitraryLoads/.test(plist));
}

// --- DESKTOP DEPENDENCIES LOCK (raven575 2026-10-25): Tauri stays where it is ---
{
  const cargo = read('src-tauri/Cargo.toml');
  ok('Lock: tauri pinned =2.12.0', /tauri = \{ version = "=2\.12\.0"/.test(cargo));
  ok('Lock: tauri-build pinned =2.7.0', /tauri-build = \{ version = "=2\.7\.0"/.test(cargo));
  const pkg = JSON.parse(read('package.json'));
  ok('Lock: Tauri CLI pinned 2.12.0', pkg.devDependencies['@tauri-apps/cli'] === '2.12.0');
  const lock = read('src-tauri/Cargo.lock');
  ok('Lock: glib stays on 0.18.5', /name = "glib"\nversion = "0\.18\.5"/.test(lock));
  ok('Lock: Cargo.lock still has tauri 2.12.0', /name = "tauri"\nversion = "2\.12\.0"/.test(lock));
}

// --- Versions agree, so every wrapper says the same version ---
{
  const v = JSON.parse(read('package.json')).version;
  ok('Version: tauri.conf.json matches package.json', JSON.parse(read('src-tauri/tauri.conf.json')).version === v);
  ok('Version: Cargo.toml matches package.json', read('src-tauri/Cargo.toml').split(/\r?\n/).includes(`version = "${v}"`));
  ok('Version: Cargo.lock and package-lock.json match package.json',
    read('src-tauri/Cargo.lock').includes(`name = "vcge"\nversion = "${v}"`) && JSON.parse(read('package-lock.json')).version === v
      && JSON.parse(read('package-lock.json')).packages[''].version === v);
}

// Version stamp (raven575 card 19:37 UTC 2026-12-31: 0.MMM.BB = milestone, then build). The repo holds the milestone
// with build 0; every CI build stamps its run number, so each update shows a new version (0.8.883, not 0.8.1 forever).
{
  const { stampedVersion, stamp, FILES } = await import(ROOT + 'scripts/stamp-version.mjs');
  const v = JSON.parse(read('package.json')).version;
  ok('Stamp: the repo holds only the milestone (build part 0)', /^\d+\.\d+\.0$/.test(v), v);
  ok('Stamp: milestone 0.8 + build 883 = 0.8.883', stampedVersion('0.8.0', 883) === '0.8.883' && stampedVersion('0.9.0', '7') === '0.9.7');
  let bad = 0;
  for (const [ver, b] of [['0.8', 5], ['0.8.0', 0], ['0.8.0', 'abc'], ['0.8.0', 65536], ['0.8.0', undefined]]) { try { stampedVersion(ver, b); } catch { bad++; } }
  ok('Stamp: a bad version or build number stops the build', bad === 5);
  // Stamp a copy of the real files in memory: all five agree afterwards, and nothing else in them changed
  const mem = Object.fromEntries(Object.keys(FILES).map(f => [ROOT + f, read(f)]));
  const fakeFs = { existsSync: (p) => p in mem, readFileSync: (p) => mem[p], writeFileSync: (p, t) => { mem[p] = t; } };
  const out = stamp(ROOT, 883, fakeFs);
  const want = v.replace(/\.0$/, '.883');
  const lockJ = JSON.parse(mem[ROOT + 'package-lock.json']);
  ok('Stamp: package.json, package-lock.json, tauri.conf.json, Cargo.toml and Cargo.lock all get the stamped version',
    out === want && JSON.parse(mem[ROOT + 'package.json']).version === want && lockJ.version === want && lockJ.packages[''].version === want
      && JSON.parse(mem[ROOT + 'src-tauri/tauri.conf.json']).version === want
      && mem[ROOT + 'src-tauri/Cargo.toml'].split(/\r?\n/).includes(`version = "${want}"`)
      && mem[ROOT + 'src-tauri/Cargo.lock'].includes(`name = "vcge"\nversion = "${want}"`), out);
  ok('Stamp: only the version lines change',
    Object.keys(FILES).every(f => mem[ROOT + f].split('\n').filter((l, i) => l !== read(f).split('\n')[i]).length <= 2));
  const sparse = { existsSync: (p) => p.endsWith('tauri.conf.json'), readFileSync: () => read('src-tauri/tauri.conf.json'), writeFileSync() {} };
  ok('Stamp: a sparse checkout with only tauri.conf.json still stamps', stamp(ROOT, 9, sparse) === v.replace(/\.0$/, '.9'));
  // Every CI job that builds or names an app file stamps first, with the same run number Play uses as the version code
  const ci = read('.github/workflows/ci.yml');
  const job = (name) => ci.split(/\n  (?=[a-z-]+:\n)/).find(j => j.startsWith(name + ':')) || '';
  const STAMP = 'node scripts/stamp-version.mjs "${{ github.run_number }}"';
  for (const [name, before] of [['desktop', 'cargo test --locked'], ['android', 'npx tauri android build --apk'], ['play-sign', 'node scripts/play-upload.mjs']]) {
    const j = job(name);
    ok(`Stamp: CI job ${name} stamps the version before it builds or uploads`, j.includes(STAMP) && j.indexOf(STAMP) < j.indexOf(before));
  }
  ok('Stamp: the Play job checks out the stamp script', /sparse-checkout: \|[\s\S]*scripts\/stamp-version\.mjs/.test(job('play-sign')));
  const rel = read('.github/workflows/release.yml');
  ok('Stamp: store release names use the stamped version (milestone + run number), not the repo\'s build 0',
    rel.includes('cut -d. -f1,2') && /version=\$\(cut -d\. -f1,2 version\.txt\)\.\$\(jq -r \.run_number run\.json\)/.test(rel));
}

// Download names (raven575, 2026-11-15): version, platform letter and build number on every test download
{
  const { downloadName, buildTag } = await import('../scripts/name-downloads.mjs');
  ok('Downloads: Tauri installer names become vCGE-<version>-<platform><build>, keeping the chip and kind',
    downloadName('vCGE_0.8.1_x64-setup.exe', '0.8.1', 'W', 417) === 'vCGE-0.8.1-W417_x64-setup.exe'
      && downloadName('vCGE_0.8.1_x64_en-US.msi', '0.8.1', 'W', 417) === 'vCGE-0.8.1-W417_x64_en-US.msi'
      && downloadName('vCGE_0.8.1_aarch64.dmg', '0.8.1', 'M', 417) === 'vCGE-0.8.1-M417_aarch64.dmg'
      && downloadName('vCGE_0.8.1_amd64.deb', '0.8.1', 'L', 417) === 'vCGE-0.8.1-L417_amd64.deb');
  ok('Downloads: another file gets the tag and keeps its ending; a named file is left alone',
    downloadName('vcge.AppImage', '0.8.1', 'L', 9) === 'vCGE-0.8.1-L9.AppImage' && downloadName('vCGE-0.8.1-L9_amd64.deb', '0.8.1', 'L', 9) === 'vCGE-0.8.1-L9_amd64.deb');
  let bad = 0;
  for (const [p, b] of [['X', 1], ['W', 'abc']]) { try { buildTag('0.8.1', p, b); } catch (e) { bad++; } }
  ok('Downloads: only the letters A, I, W, L, M and a whole build number are taken', bad === 2 && buildTag('0.8.1', 'I', 3) === '0.8.1-I3');
  const ci = read('.github/workflows/ci.yml');
  ok('Downloads: CI names the desktop installers and the APK, and the artifacts carry the same tag (${P}: bash read $P418 as one unset name)',
    /name-downloads\.mjs src-tauri\/target\/release\/bundle "\$P" "\$\{\{ github\.run_number \}\}"/.test(ci) && /Windows\) P=W ;; macOS\) P=M ;; \*\) P=L/.test(ci)
      && /name: vCGE-\$\{\{ steps\.names\.outputs\.tag \}\}/.test(ci) && /echo "tag=[^\n]*-\$\{P\}\$\{\{ github\.run_number \}\}" >> "\$GITHUB_OUTPUT"/.test(ci) && /-A\$\{\{ github\.run_number \}\}/.test(ci) && /--out "apk\/vCGE-\$TAG\.apk"/.test(ci) && /name: vCGE-\$\{\{ env\.APK_TAG \}\}/.test(ci));
}

// --- CI: browser install survives a slow package mirror (2026-11-23) ---
{
  const ci = read('.github/workflows/ci.yml');
  const sh = read('scripts/install-browser.sh');
  ok('CI: every browser job installs through the retrying script, with room for its three tries',
    /run: bash scripts\/install-browser\.sh \$\{\{ matrix\.install \}\}\n\s+timeout-minutes: 50/.test(ci) && !/playwright install --with-deps \$\{\{ matrix/.test(ci));
  ok('CI: the install script retries apt, limits each try, tidies apt between tries and falls back to archive.ubuntu.com',
    /Acquire::Retries/.test(sh) && /Acquire::http::Timeout/.test(sh) && /timeout --kill-after=20s "\$LIMIT"/.test(sh)
      && /dpkg --configure -a/.test(sh) && /archive\.ubuntu\.com/.test(sh) && /exit 1\s*$/.test(sh));
  ok('CI: the install script never skips or filters tests', !/test:e2e|--grep|SKIP|skip/i.test(sh.replace(/^#.*$/gm, '')));
}

// --- CI: faster, steadier checks at $0 (raven575 tap 02:22 UTC 2026-12-06, "Yes, fixes 1 to 4") ---
{
  const ci = read('.github/workflows/ci.yml');
  const legs = [...ci.matchAll(/^\s+- \{ name: ([^,]+), browser: (\w+),[^\n]*?(?:pass: (\w+))? \}$/gm)].map(m => ({ name: m[1], browser: m[2], pass: m[3] }));
  const split = (n) => legs.filter(l => l.name.startsWith(n + ' (')).map(l => l.pass).sort().join(',');
  ok('CI: pushes run CI only on main (branches run once, through their pull request); PRs and the Run button still run it',
    /push:\n\s+branches: \['main'\]\n\s+pull_request:\n\s+workflow_dispatch:/.test(ci) && !/claude\/\*\*/.test(ci.replace(/^\s*#.*$/gm, '')));
  ok('CI: WebKit and iPhone each run both passes, as two side-by-side jobs', split('WebKit') === 'build,source' && split('iPhone') === 'build,source', JSON.stringify(legs));
  ok('CI: every other browser leg still runs both passes, and each pass step only skips on the other split leg',
    legs.filter(l => !l.pass).length >= 5 && /if: matrix\.pass != 'build'\n\s+run: npm run test:e2e/.test(ci) && /if: matrix\.pass != 'source'\n\s+run: \|\n\s+npm run build\n\s+SERVE_DIR=dist npm run test:e2e/.test(ci));
  const rr = read('.github/workflows/rerun-once.yml');
  ok('CI: a failed CI run gets its failed jobs re-run once, never twice, and the robot runs no branch code',
    /workflows: \[CI\]/.test(rr) && /conclusion == 'failure' && github\.event\.workflow_run\.run_attempt == 1/.test(rr)
      && /rerun-failed-jobs/.test(rr) && !/actions\/checkout|npm |--grep|skip/i.test(rr.replace(/^\s*#.*$/gm, '')) && /permissions:\n\s+actions: write\n\n/.test(rr));
  const dep = read('.github/dependabot.yml');
  ok('CI: Dependabot updates GitHub Actions only, never Cargo or npm (DESKTOP DEPENDENCIES LOCK)',
    [...dep.matchAll(/package-ecosystem: (\S+)/g)].map(m => m[1]).join() === 'github-actions');
}

// --- App stores: listing text (store/listing.json) and the privacy policy (PRIVACY.md) ---
{
  const listing = JSON.parse(read('store/listing.json'));
  const play = listing.googlePlay, ms = listing.microsoftStore;
  // Google Play limits: title 30, short description 80, full description 4000. Microsoft Store: short description
  // 100 (shown on Xbox and in search), description 10000, each feature 200, at most 20 features and 7 search terms.
  ok('Store: Google Play text fits its limits',
    play.title.length <= 30 && play.shortDescription.length <= 80 && play.fullDescription.length <= 4000,
    `${play.title.length}/${play.shortDescription.length}/${play.fullDescription.length}`);
  ok('Store: Microsoft Store text fits its limits',
    ms.shortDescription.length <= 100 && ms.description.length <= 10000 && ms.features.length <= 20
      && ms.features.every(f => f.length <= 200) && ms.searchTerms.length <= 7);
  const all = JSON.stringify(listing);
  ok('Store: the tagline leads both descriptions',
    play.fullDescription.startsWith('Scan a card once. Keep the person for good.') && ms.description.startsWith('Scan a card once. Keep the person for good.'));
  ok('Store: no banned wording ("local contact management") and no emoji in the Play title',
    !/local contact management/i.test(all) && !/\p{Extended_Pictographic}/u.test(play.title));
  ok('Store: package name and copyright match the app', read('src-tauri/tauri.conf.json').includes('"identifier": "app.vcge.vcge"')
    && listing.copyright === '© 2026 raven575, Herd of Helpers (claude) & gemini');
  ok('Store: the privacy policy URL names PRIVACY.md, and it exists', /\/PRIVACY\.md$/.test(listing.privacyPolicyUrl) && existsSync(ROOT + 'PRIVACY.md'));
  // The policy promises "camera only, no internet": hold it to the Android manifest it describes.
  const policy = read('PRIVACY.md');
  const perms = permissions(read(ANDROID + 'main/AndroidManifest.xml'));
  ok('Store: the privacy policy says no internet, names camera and fingerprint, and the manifest agrees',
    /does not even ask for the internet permission/.test(policy) && /No other permissions/.test(policy)
      && /\*\*Camera\*\*/.test(policy) && /\*\*Fingerprint or face\*\*/.test(policy)
      && perms.length === 2 && perms[0] === 'android.permission.CAMERA' && perms[1] === 'android.permission.USE_BIOMETRIC');
  // Google Play wants the policy inside the app too: Settings carries a built-in copy (no internet needed).
  const inApp = (/<details id="settingsPrivacy"[\s\S]*?<\/details>/.exec(read('index.html')) || [''])[0];
  const heads = [...policy.matchAll(/^## (.+)$/gm)].map(m => m[1]);
  const date = (/\*\*Effective:\*\* (\d{4}-\d{2}-\d{2})/.exec(policy) || [])[1];
  ok('Store: Settings has the privacy policy with the same headings and date as PRIVACY.md',
    heads.length >= 5 && !!date && inApp.includes(`Effective ${date}`) && heads.every(h => inApp.includes(`<h3>${h}</h3>`)));
  ok('Store: the in-app policy stays in English in every screen language and its heading says so in Spanish',
    /<div class="vcge-privacy-body" lang="en" translate="no">/.test(inApp) && read('src/modules/mod01-shell/lang/es.js').includes("'Privacy policy': 'Política de privacidad (en inglés)'"));
}

// --- Open-source licences and proof of origin (2026-11-22 IP check, raven575's yes) ---
{
  const notices = read('THIRD_PARTY_NOTICES.md');
  const bundled = notices.slice(0, notices.indexOf('"QR Code" is a registered trademark'));
  const parts = [...bundled.matchAll(/^\| \[([^\]]+)\]/gm)].map(m => m[1]);
  const inApp = (/<details id="settingsLicences"[\s\S]*?<\/details>/.exec(read('index.html')) || [''])[0];
  // The npm data package for the reading model is named by its file in the app
  const shown = (name) => inApp.includes(/^@tesseract\.js-data\/(\w+)$/.test(name) ? `${name.split('/')[1]}.traineddata` : name);
  ok('Licences: Settings names every bundled part from THIRD_PARTY_NOTICES.md', parts.length >= 19 && parts.every(shown), JSON.stringify(parts.filter(p => !shown(p))));
  ok('Licences: the in-app list stays in English, names the MIT licence, AndroidX and the QR Code trademark, and its heading says so in Spanish',
    /<div class="vcge-privacy-body" lang="en" translate="no">/.test(inApp) && /under the MIT licence/.test(inApp) && /AndroidX/.test(inApp)
      && /QR Code" is a registered trademark of DENSO WAVE/.test(inApp)
      && read('src/modules/mod01-shell/lang/es.js').includes("'Open-source licences': 'Licencias de código abierto (en inglés)'"));
  // Every bundled font has its OFL licence beside it, and the build copies those licences and the notices into the app
  const fonts = readdirSync(ROOT + 'src/vendor/fonts');
  const families = [...new Set(fonts.filter(f => f.endsWith('.woff2')).map(f => f.replace(/-latin-.*$/, '')))];
  ok('Licences: every bundled font family has its licence file', families.length >= 10 && families.every(f => fonts.includes(`LICENSE-${f}.txt`)), JSON.stringify(families.filter(f => !fonts.includes(`LICENSE-${f}.txt`))));
  const vite = read('vite.config.mjs');
  ok('Licences: the build copies the font licences, THIRD_PARTY_NOTICES.md and LICENSE.md into the app',
    /LICENSE-\.\*\\\.txt/.test(vite) && /dist\/src\/vendor\/fonts/.test(vite) && vite.includes("['THIRD_PARTY_NOTICES.md', 'LICENSE.md']"));
  const prov = existsSync(ROOT + 'PROVENANCE.md') ? read('PROVENANCE.md') : '';
  const vendorDirs = readdirSync(ROOT + 'src/vendor');
  ok('Provenance: PROVENANCE.md names every src/vendor folder, the trained models and the v0 import',
    vendorDirs.length >= 6 && vendorDirs.every(d => prov.includes(`src/vendor/${d}/`)) && /eng\.traineddata/.test(prov) && /archive\/v0-gemini-import/.test(prov),
    JSON.stringify(vendorDirs.filter(d => !prov.includes(`src/vendor/${d}/`))));
}

// --- App stores: the Microsoft Store MSIX and the Google Play bundle ---
{
  const { msixVersion, manifest } = await import('../scripts/make-msix.mjs');
  ok('MSIX: version gets four parts ending in 0 (Store rule)', msixVersion('0.8.1') === '0.8.1.0' && msixVersion('1.0.0') === '1.0.0.0');
  let bad = 0;
  for (const v of ['0.8', '0.8.1.2', '1.70000.0', 'x']) { try { msixVersion(v); } catch (e) { bad++; } }
  ok('MSIX: a version the Store would refuse stops the build', bad === 4);
  const template = read('store/msix/AppxManifest.template.xml');
  const identity = JSON.parse(read('store/msix/identity.json'));
  const out = manifest(template, identity, JSON.parse(read('src-tauri/tauri.conf.json')).version);
  ok('MSIX: the manifest is filled in, with no value left over', !/\{\{/.test(out) && out.includes(`Name="${identity.identityName}"`) && out.includes(`Version="${JSON.parse(read('src-tauri/tauri.conf.json')).version}.0"`));
  const caps = [...out.matchAll(/Capability Name="([^"]+)"/g)].map(m => m[1]).sort();
  ok('MSIX: capabilities are the desktop app and the webcam only (no internetClient)',
    caps.join(',') === 'runFullTrust,webcam' && !/internetClient/.test(template), caps.join(','));
  ok('MSIX: it starts the same vcge.exe the installers ship', /Executable="vcge\.exe" EntryPoint="Windows\.FullTrustApplication"/.test(out));
  let refused = 0;
  try { manifest(template, { ...identity, publisher: 'raven575' }, '0.8.1'); } catch (e) { refused++; }
  try { manifest(template + '{{OOPS}}', identity, '0.8.1'); } catch (e) { refused++; }
  ok('MSIX: a publisher without CN= or an unknown value stops the build', refused === 2);
  ok('MSIX: its tile logos exist', ['StoreLogo.png', 'Square150x150Logo.png', 'Square44x44Logo.png'].every(f => existsSync(ROOT + 'src-tauri/icons/' + f)));
  const ci = read('.github/workflows/ci.yml');
  ok('MSIX: CI packs it on Windows and test-installs a signed copy',
    /node scripts\/make-msix\.mjs/.test(ci) && /Add-AppxPackage -Path \$signed/.test(ci) && /Remove-AppxPackage/.test(ci));
  ok('Play: CI builds the App Bundle and fails it if it asks for INTERNET or misses a chip',
    /npx tauri android build --aab/.test(ci) && /bundle asks for INTERNET/.test(ci) && /bundle is missing a chip/.test(ci));
  const sign = ci.slice(ci.indexOf('  play-sign:'));
  ok('Play: the upload key lives only in the protected play-upload environment (main only, never a pull request)',
    /environment: play-upload/.test(sign) && /if: github\.ref == 'refs\/heads\/main' && github\.event_name != 'pull_request'/.test(sign)
      && ci.split('secrets.PLAY_UPLOAD').length - 1 === 3 && ci.indexOf('secrets.PLAY_UPLOAD') > ci.indexOf('  play-sign:'));
  ok('Play: the key file is deleted however the signing step ends', /trap 'rm -f "\$RUNNER_TEMP\/upload\.jks"' EXIT/.test(sign));
  ok('Play: every CI build gets a higher version code (the run number)',
    /VCGE_VERSION_CODE: \$\{\{ github\.run_number \}\}/.test(ci)
      && /System\.getenv\("VCGE_VERSION_CODE"\)\?\.toIntOrNull\(\)/.test(read('src-tauri/gen/android/app/build.gradle.kts')));
}

// --- Play auto-upload (scripts/play-upload.mjs, raven575 ask 2026-12-07): testing tracks only, draft only, key never printed ---
{
  const { checkTrack, readServiceAccount, nextReleases, upload, makeAssertion } = await import(ROOT + 'scripts/play-upload.mjs');
  const { generateKeyPairSync, createVerify } = await import('node:crypto');
  const ci = read('.github/workflows/ci.yml');
  const sign = ci.slice(ci.indexOf('  play-sign:'));
  ok('Play upload: runs only inside the protected play-sign job, after the signed .aab is saved as an artifact',
    /node scripts\/play-upload\.mjs aab\/\*\.aab alpha/.test(sign) && sign.indexOf('play-upload.mjs aab') > sign.indexOf('name: vCGE-play-A')
      && ci.split('secrets.PLAY_SERVICE_ACCOUNT_JSON').length - 1 === 1 && ci.indexOf('secrets.PLAY_SERVICE_ACCOUNT_JSON') > ci.indexOf('  play-sign:'));
  ok('Play upload: no third-party upload action', !/uses: .*(upload-google-play|r0adkll|fastlane)/i.test(ci));
  let refused = 0;
  for (const t of ['production', 'Production', '', 'alpha2']) { try { checkTrack(t); } catch { refused++; } }
  ok('Play upload: production (and any unknown track) is refused', refused === 4 && checkTrack('alpha') === 'alpha');
  refused = 0;
  for (const t of ['', 'nope', '{}', '{"type":"user"}']) { try { readServiceAccount(t); } catch { refused++; } }
  ok('Play upload: a missing or wrong key stops before any network call', refused === 4);
  const live = { status: 'completed', versionCodes: ['501'] };
  const rel = nextReleases({ releases: [live, { status: 'draft', versionCodes: ['600'] }] }, 700, 'A700');
  ok('Play upload: the live release is kept, an old draft is replaced, the new release is a draft',
    rel.length === 2 && rel[0] === live && rel[1].status === 'draft' && rel[1].versionCodes[0] === '700');

  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const sa = { type: 'service_account', client_email: 'ci@vcge-play.iam.gserviceaccount.com', private_key: pem };
  const [h, b, sig] = makeAssertion(sa, 1000).split('.');
  const claims = JSON.parse(Buffer.from(b, 'base64url'));
  ok('Play upload: the sign-in token is RS256-signed for the Play scope only',
    createVerify('RSA-SHA256').update(`${h}.${b}`).verify(publicKey, Buffer.from(sig, 'base64url'))
      && claims.scope === 'https://www.googleapis.com/auth/androidpublisher' && claims.exp - claims.iat === 3600);

  const calls = [], logs = [];
  const fake = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body });
    const reply = url.includes('oauth2') ? { access_token: 't' } : url.endsWith('/edits') ? { id: 'e1' }
      : url.includes('/bundles') ? { versionCode: 777 } : url.includes('/tracks/') && !init.method ? { track: 'alpha', releases: [live] } : {};
    return { ok: true, status: 200, text: async () => JSON.stringify(reply) };
  };
  await upload({ aab: 'x.aab', saJson: JSON.stringify(sa), fetch: fake, readFile: () => Buffer.from('aab'), log: (m) => logs.push(m) });
  const put = calls.find(c => c.method === 'PUT');
  const sent = JSON.parse(put.body);
  ok('Play upload: opens an edit, uploads, sets the alpha track, then saves the edit (in that order)',
    calls.map(c => c.method + ' ' + c.url.replace(/^https:\/\/[^/]+/, '').replace(/\?.*$/, '')).join('|') ===
      'POST /token|POST /androidpublisher/v3/applications/app.vcge.vcge/edits|POST /upload/androidpublisher/v3/applications/app.vcge.vcge/edits/e1/bundles'
      + '|GET /androidpublisher/v3/applications/app.vcge.vcge/edits/e1/tracks/alpha|PUT /androidpublisher/v3/applications/app.vcge.vcge/edits/e1/tracks/alpha'
      + '|POST /androidpublisher/v3/applications/app.vcge.vcge/edits/e1:commit', calls.map(c => c.url).join(' '));
  ok('Play upload: the track keeps the live release and adds draft 777', sent.track === 'alpha' && sent.releases.length === 2
    && sent.releases[1].status === 'draft' && sent.releases[1].versionCodes[0] === '777');
  ok('Play upload: never calls the testers API or production', !calls.some(c => /testers|production/.test(c.url)));
  ok('Play upload: the key never appears in what it prints or sends outside the signed token',
    !logs.join('').includes('PRIVATE KEY') && !calls.some(c => String(c.body).includes('PRIVATE KEY')));
  const { readNotes, NOTES_DIR } = await import(ROOT + 'scripts/play-upload.mjs');
  const real = readNotes(ROOT + NOTES_DIR);
  ok('Play notes: the repo has en-US release notes within Play\'s 500 characters',
    real.some(n => n.language === 'en-US') && real.every(n => [...n.text].length <= 500), real.map(n => n.language + ':' + [...n.text].length).join(' '));
  ok('Play notes: CI checks out the notes folder with the upload script', /sparse-checkout: \|\n\s+scripts\/play-upload\.mjs\n\s+store\/play-release-notes\/\n\s+src-tauri\/tauri\.conf\.json/.test(sign));
  const fakeDir = (files) => ({ exists: () => true, list: () => Object.keys(files), read: (f) => files[f.split('/').pop()] });
  let bad = 0;
  for (const files of [{ 'en-US.txt': 'x'.repeat(501) }, { 'en-US.txt': '  ' }, { 'english.txt': 'hi' }]) { try { readNotes('d', fakeDir(files)); } catch { bad++; } }
  ok('Play notes: over 500 characters, empty, or a badly named file stops the upload', bad === 3);
  ok('Play notes: no notes folder means an upload without notes', readNotes('d', { exists: () => false }).length === 0);
  const { releaseName, appVersion } = await import(ROOT + 'scripts/play-upload.mjs');
  const v = JSON.parse(read('src-tauri/tauri.conf.json')).version;
  ok('Play name: releases are named like raven575\'s, "775 (0.8.1)", from the app version',
    releaseName(775, '0.8.1') === '775 (0.8.1)' && appVersion((f) => read(f)) === v);
  calls.length = 0;
  await upload({ aab: 'x.aab', saJson: JSON.stringify(sa), fetch: fake, readFile: () => Buffer.from('aab'), log() {},
    notes: [{ language: 'en-US', text: 'New: things' }], versionName: '0.8.1' });
  const withNotes = JSON.parse(calls.find(c => c.method === 'PUT').body).releases[1];
  ok('Play notes: the draft release carries the notes; the live release is left as it was',
    withNotes.name === '777 (0.8.1)' && withNotes.releaseNotes?.[0]?.language === 'en-US' && withNotes.releaseNotes[0].text === 'New: things'
      && !JSON.parse(calls.find(c => c.method === 'PUT').body).releases[0].releaseNotes);
  let failed = '';
  try { await upload({ aab: 'x', saJson: JSON.stringify(sa), readFile: () => Buffer.from(''), log() {},
    fetch: async () => ({ ok: false, status: 403, text: async () => '{"error":"denied"}' }) }); } catch (e) { failed = e.message; }
  ok('Play upload: a Google refusal fails the step with the reason', /Sign-in failed: HTTP 403/.test(failed));
}

// --- Tester welcome page (site/testers, public site only) ---
{
  const page = read('site/testers/index.html');
  const pages = read('.github/workflows/pages.yml');
  const vite = read('vite.config.mjs');
  ok('Testers page: published by the Pages workflow after the build, and never copied into the app bundles',
    /run: cp -r site\/testers dist\/testers/.test(pages) && pages.indexOf('cp -r site/testers') > pages.indexOf('npm run build') && !/site\/testers|'site'/.test(vite));
  ok('Testers page: no scripts, and its own CSP loads nothing from another site',
    !/<script/i.test(page) && /default-src 'none'; style-src 'self'; img-src 'self'/.test(page));
  const srcs = [...page.matchAll(/\s(?:src|href)="([^"]+)"/g)].map(m => m[1]);
  const away = srcs.filter(u => /^https?:/.test(u));
  ok('Testers page: the only outside links are the tester group, the Play testing link, the web beta and its Quick Scan page',
    JSON.stringify([...away].sort()) === JSON.stringify(['https://groups.google.com/g/vcge-testers', 'https://play.google.com/apps/testing/app.vcge.vcge', 'https://real-raven575.github.io/vCGE-Master/', 'https://real-raven575.github.io/vCGE-Master/quick.html']), away.join(' '));
  // The same folder is mirrored at herdofhelpers.com/vcge/testers/ (HQ-0366/0367), so every file it uses sits inside it.
  const local = srcs.filter(u => !/^https?:/.test(u) && u !== '../' && u !== 'code/');
  ok('Testers page: every local file it uses is inside its own folder, so it works on any host',
    local.length >= 4 && local.every(u => !u.includes('/') && existsSync(ROOT + 'site/testers/' + u)), local.join(' '));
  const css = read('site/testers/testers.css');
  ok('Testers page: buttons keep white text above 4.5:1 (Creative HQ-0366 contrast fix)',
    /\.btn\{[^}]*background:#c2412d/.test(css) && /\.btn:hover,\.btn:focus-visible\{background:#a5362a\}/.test(css));
  ok('Testers page: the banner has alt text naming the group', /class="banner"[^>]*alt="[^"]*groups\.google\.com\/g\/vcge-testers/.test(page.replace(/\n\s*/g, ' ')));
  ok('Testers page: no tagline until the trademark check (CASH-0053), and never "local contact management"',
    !/Never Lose Contact|Keep the person for good|local contact management/i.test(page));
  // Round two of the closed test (Play asked for 14 more days on 12-16): the page says so and asks for feedback in words only.
  ok('Testers page: round two note names the new end date and asks testers to Update and report in the group',
    /Round two is on/.test(page) && /December 30/.test(page) && /<b>Update<\/b>/.test(page) && /tester group|in the group/.test(page));
  // Tester update page (raven575 14:43 UTC 11-23): same rules, plus a share image for link previews.
  const upd = read('site/testers/update.html');
  ok('Tester update: no scripts, and the same CSP that loads nothing from another site',
    !/<script/i.test(upd) && /default-src 'none'; style-src 'self'; img-src 'self'/.test(upd));
  const usrcs = [...upd.matchAll(/\s(?:src|href)="([^"]+)"/g)].map(m => m[1]);
  ok('Tester update: the only outside link is the Play testing link',
    JSON.stringify(usrcs.filter(u => /^https?:/.test(u))) === JSON.stringify(['https://play.google.com/apps/testing/app.vcge.vcge']));
  ok('Tester update: every local file it uses is inside the testers folder',
    usrcs.filter(u => !/^https?:/.test(u)).every(u => !u.includes('/') && existsSync(ROOT + 'site/testers/' + u)));
  ok('Tester update: link previews show the share image, and the tester page links to the update',
    /property="og:image" content="https:\/\/real-raven575\.github\.io\/vCGE-Master\/testers\/update-share\.png"/.test(upd) && /href="update\.html"/.test(page));
  ok('Tester update: no tagline (CASH-0053), no "local contact management", and no promise the app never goes online',
    !/Never Lose Contact|Keep the person for good|local contact management|never goes online/i.test(upd));

  // The free-code guide (raven575 "Send and post", 2026-11-23): same CSP, no scripts, Herd header and banner from the folder above.
  const guide = read('site/testers/code/index.html');
  ok('Code guide: linked from the testers page', /href="code\/">Got your code\? How to use it</.test(page));
  ok('Code guide: no scripts, no inline styles, and the same CSP as the testers page',
    !/<script|\sstyle=|<style/i.test(guide) && /default-src 'none'; style-src 'self'; img-src 'self'/.test(guide));
  ok('Code guide: no var() in SVG attributes (colours come from classes in code.css)', !/="var\(--/.test(guide));
  const gLinks = [...guide.matchAll(/\s(?:src|href)="([^"]+)"/g)].map(m => m[1]);
  const gAway = [...new Set(gLinks.filter(u => /^https?:/.test(u)))].sort();
  ok('Code guide: the only outside links are Play redeem, the vCGE Play page and the web beta',
    JSON.stringify(gAway) === JSON.stringify(['https://play.google.com/redeem', 'https://play.google.com/store/apps/details?id=app.vcge.vcge', 'https://real-raven575.github.io/vCGE-Master/']), gAway.join(' '));
  const gLocal = gLinks.filter(u => !/^https?:/.test(u) && u !== '../');
  ok('Code guide: every local file it uses is in the testers folder', gLocal.every(u => existsSync(ROOT + 'site/testers/code/' + u)), gLocal.join(' '));
  const gCss = read('site/testers/code/code.css');
  ok('Code guide: system fonts only (nothing downloaded), and no draft banner', !/@import|@font-face|url\(\s*['"]?https?:/i.test(gCss) && !/Draft for/.test(guide));
}

// --- Terms of Service page (site/terms, public site only; raven575 14:53 UTC 2026-11-29 for the Play trader form) ---
{
  const terms = read('site/terms/index.html');
  const pages = read('.github/workflows/pages.yml');
  const vite = read('vite.config.mjs');
  const listing = JSON.parse(read('store/listing.json'));
  ok('Terms page: published by the Pages workflow after the build, never inside the app bundles, and named in listing.json',
    /run: cp -r site\/terms dist\/terms/.test(pages) && pages.indexOf('cp -r site/terms') > pages.indexOf('npm run build') && !/site\/terms/.test(vite)
      && listing.termsOfServiceUrl === 'https://real-raven575.github.io/vCGE-Master/terms/');
  ok('Terms page: no scripts, no inline styles, and a CSP that loads nothing from another site',
    !/<script|\sstyle=|<style/i.test(terms) && /default-src 'none'; style-src 'self'; img-src 'self'/.test(terms));
  const tLinks = [...terms.matchAll(/\s(?:src|href)="([^"]+)"/g)].map(m => m[1]);
  const tAway = [...new Set(tLinks.filter(u => /^https?:/.test(u)))].sort();
  ok('Terms page: the only outside links are the privacy policy, the licence and the issues page',
    JSON.stringify(tAway) === JSON.stringify(['https://github.com/real-raven575/vCGE-Master/blob/main/LICENSE.md', 'https://github.com/real-raven575/vCGE-Master/blob/main/PRIVACY.md', 'https://github.com/real-raven575/vCGE-Master/issues']), tAway.join(' '));
  ok('Terms page: every local file it uses is inside its own folder, so it works on any host',
    tLinks.filter(u => !/^https?:/.test(u) && u !== '../').every(u => !u.includes('/') && existsSync(ROOT + 'site/terms/' + u)));
  ok('Terms page: matches the app (no internet, $0.99 store price, publisher, copyright), no tagline (CASH-0053), never "local contact management"',
    /does not connect to the internet/.test(terms) && /\$0\.99 USD/.test(terms) && /<b>Publisher:<\/b> raven575/.test(terms)
      && terms.includes('&copy; 2026 raven575, Herd of Helpers (claude) &amp; gemini')
      && !/Never Lose Contact|Keep the person for good|local contact management/i.test(terms));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
