// vCGE unit tests: pure-logic modules in Node 18+ (`npm test`). No browser needed.
import { createRequire } from 'node:module';
const R = new URL('../src', import.meta.url).pathname;
const require = createRequire(import.meta.url);
globalThis.window = globalThis;
const store = new Map();
globalThis.localStorage = {
  getItem: k => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: k => store.delete(k),
  clear: () => store.clear(),
};

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('PASS', name); }
  // FAIL lines go straight to stdout: some sections silence console.log, and a failure must always name itself
  else { fail++; process.stdout.write(`FAIL ${name} ${detail}\n`); }
};

const share = await import(`${R}/share/index.js`);
ok('share barrel exports its public API', ['globalEventBus','EventBus','Events','CONTACT_FIELDS','CONTACT_LIST_FIELDS','escapeVCardText','createEmptyContact','normalizeContact','validateContact','ContactSchemaVersion','CryptoUtils','RegexMatchers','formatVCard','PHONE_TYPES','REGIONS','COUNTRIES','splitStreetUnit','websiteTypeFor'].every(k => k in share));

// EventBus
{
  const bus = new share.EventBus(); let got = null;
  const off = bus.subscribe('x', d => got = d);
  bus.publish('x', 42); ok('EventBus publish delivers', got === 42);
  off(); got = null; bus.publish('x', 1); ok('EventBus unsubscribe works', got === null);
  bus.subscribe('y', () => { throw new Error('boom'); }); let second = false;
  bus.subscribe('y', () => second = true);
  const origErr = console.error; console.error = () => {};
  bus.publish('y'); console.error = origErr;
  ok('EventBus isolates throwing listener', second);
}

// Schema
{
  const c = share.createEmptyContact();
  ok('createEmptyContact has uuid id', typeof c.id === 'string' && c.id.length > 10);
  ok('validateContact rejects empty names', !share.validateContact(c).isValid);
  ok('validateContact accepts valid', share.validateContact({ ...c, firstName: 'A', lastName: 'B', emails: [{ type: 'work', value: 'a@b.co' }] }).isValid);
  ok('validateContact flags bad email', share.validateContact({ ...c, firstName: 'A', lastName: 'B', emails: [{ type: 'work', value: 'nope' }] }).errors.length === 1);
}

// vCard formatter (share)
{
  const v = share.formatVCard({ firstName: 'Jane', lastName: 'Doe', organization: 'Acme', emails: [{ type: 'work', value: 'j@a.com' }] });
  ok('formatVCard BEGIN/END/VERSION', v.startsWith('BEGIN:VCARD\r\nVERSION:3.0') && v.endsWith('END:VCARD'));
  ok('formatVCard N field', v.includes('N:Doe;Jane;;;'));
  const esc = share.formatVCard({ firstName: 'A', lastName: 'B', organization: 'Smith, Jones; Co' });
  ok('formatVCard escapes , and ; (RFC 2426)', esc.includes('ORG:Smith\\, Jones\\; Co'), JSON.stringify(esc.split('\n').find(l => l.startsWith('ORG'))));
  const crlf = share.formatVCard({ firstName: 'A', lastName: 'B' });
  ok('formatVCard uses CRLF line endings (RFC 2425)', crlf.includes('\r\n'));
}

// RegexMatchers (shared constants) + one canonical schema
{
  ok('RegexMatchers no longer duplicates OCR parsing', typeof share.RegexMatchers.parseOCRText === 'undefined' && share.RegexMatchers.email instanceof RegExp);
  const c = share.createEmptyContact();
  ok('schema has every CONTACT_FIELD', share.CONTACT_FIELDS.every(f => f in c));
  ok('formatVCard PHOTO type follows data URL', share.formatVCard({ firstName: 'A', lastName: 'B', avatarBase64: 'data:image/png;base64,AAAA' }).includes('PHOTO;TYPE=PNG;ENCODING=b:AAAA'));
  ok('formatVCard leaves out a photo contact apps cannot read (SVG)', !share.formatVCard({ firstName: 'A', lastName: 'B', avatarBase64: 'data:image/svg+xml;base64,PHN2Zz4=' }).includes('PHOTO'));
  ok('formatVCard writes a JPEG photo', share.formatVCard({ firstName: 'A', lastName: 'B', avatarBase64: 'data:image/jpeg;base64,/9j/' }).includes('PHOTO;TYPE=JPEG;ENCODING=b:/9j/'));
}

// Richer contact fields: typed lists, name parts, units, regions (schema 3.1)
{
  const c = share.createEmptyContact();
  ok('empty contact has typed lists, work address, default country', share.CONTACT_LIST_FIELDS.every(f => Array.isArray(c[f]) && !c[f].length) && c.addressType === 'work' && c.country === 'United States');
  const old = { firstName: 'Ann', lastName: 'Lee', phoneWork: '+1 (555) 201-0001', phoneMobile: '+1 (555) 201-0002', email: 'ann@lee.co', website: 'lee.co', street: '1 Main St', country: 'United States' };
  const n = share.normalizeContact(old);
  ok('schema 3.0 card converted: single fields become typed rows', JSON.stringify(n.phones) === JSON.stringify([{ type: 'work', value: '+1 (555) 201-0001' }, { type: 'mobile', value: '+1 (555) 201-0002' }])
    && JSON.stringify(n.emails) === JSON.stringify([{ type: 'work', value: 'ann@lee.co' }]) && JSON.stringify(n.websites) === JSON.stringify([{ type: 'work', value: 'lee.co' }]), JSON.stringify(n));
  ok('converted card drops the old keys and keeps the rest', !('phoneWork' in n) && !('email' in n) && !('website' in n) && n.street === '1 Main St' && n.firstName === 'Ann' && n.middleName === '' && n.addressType === 'work');
  ok('normalize is idempotent and drops empty rows', JSON.stringify(share.normalizeContact(n)) === JSON.stringify(n) && share.normalizeContact({ phones: [{ type: 'work', value: ' ' }] }).phones.length === 0);

  const v = share.formatVCard({ namePrefix: 'Dr.', firstName: 'Jane', middleName: 'Q.', lastName: 'Roe', nameSuffix: 'PhD',
    phones: [{ type: 'mobile', value: '+1 555 0101' }, { type: 'work', value: '+1 555 0102' }, { type: 'workFax', value: '+1 555 0103' }, { type: 'home', value: '+1 555 0104' }, { type: 'main', value: '+1 555 0105' }, { type: 'pager', value: '+1 555 0106' }],
    emails: [{ type: 'work', value: 'jane@roe.co' }, { type: 'personal', value: 'jane@gmail.com' }],
    websites: [{ type: 'work', value: 'https://roe.co' }, { type: 'personal', value: 'https://jane.me' }, { type: 'linkedin', value: 'https://linkedin.com/in/jane' }, { type: 'x', value: 'https://x.com/jane' }, { type: 'blog', value: 'https://blog.roe.co' }],
    addressType: 'home', street: '100 Queen Street West', unitType: 'Suite', unitNumber: '300', city: 'Toronto', state: 'ON', zip: 'M5H 2N2', country: 'Canada' }).split('\r\n');
  ok('vCard N and FN carry prefix, middle name and suffix', v.includes('N:Roe;Jane;Q.;Dr.;PhD') && v.includes('FN:Dr. Jane Q. Roe\\, PhD'), v.slice(2, 4).join(' | '));
  ok('vCard phone types', ['TEL;TYPE=CELL,VOICE:+1 555 0101', 'TEL;TYPE=WORK,VOICE:+1 555 0102', 'TEL;TYPE=WORK,FAX:+1 555 0103', 'TEL;TYPE=HOME,VOICE:+1 555 0104', 'TEL;TYPE=MAIN:+1 555 0105', 'TEL;TYPE=PAGER:+1 555 0106'].every(l => v.includes(l)), v.filter(l => l.startsWith('TEL')).join(' | '));
  ok('vCard email types', v.includes('EMAIL;TYPE=INTERNET,WORK:jane@roe.co') && v.includes('EMAIL;TYPE=INTERNET,HOME:jane@gmail.com'));
  ok('vCard websites: work/home URL types, plain URL otherwise', v.includes('URL;TYPE=WORK:https://roe.co') && v.includes('URL;TYPE=HOME:https://jane.me') && v.includes('URL:https://blog.roe.co'));
  ok('vCard social profiles: X-SOCIALPROFILE plus URL', v.includes('X-SOCIALPROFILE;TYPE=linkedin:https://linkedin.com/in/jane') && v.includes('URL:https://linkedin.com/in/jane') && v.includes('X-SOCIALPROFILE;TYPE=twitter:https://x.com/jane'));
  ok('vCard address: type, unit joined to the street, region and country', v.includes('ADR;TYPE=HOME:;;100 Queen Street West\\, Suite 300;Toronto;ON;M5H 2N2;Canada'), v.find(l => l.startsWith('ADR')));
  const box = share.formatVCard({ firstName: 'A', lastName: 'B', addressType: 'other', unitType: 'PO Box', unitNumber: '77', city: 'Boise', state: 'ID', zip: '83701', country: 'United States' });
  ok('vCard PO Box in its own ADR slot; Other address has no type', box.includes('ADR:PO Box 77;;;Boise;ID;83701;United States'), box.split('\r\n').find(l => l.startsWith('ADR')));
  ok('vCard has no ADR when only the default country is set', !share.formatVCard({ firstName: 'A', lastName: 'B', country: 'United States' }).includes('ADR'));

  ok('splitStreetUnit: suite, ordinal floor, #, PO Box, not a street named Unit',
    JSON.stringify(share.splitStreetUnit('500 Howard Street, Ste. 400')) === JSON.stringify({ street: '500 Howard Street', unitType: 'Suite', unitNumber: '400' })
    && share.splitStreetUnit('745 Fifth Avenue, 28th Floor').unitNumber === '28' && share.splitStreetUnit('100 Main St #5B').unitType === 'Unit'
    && share.splitStreetUnit('PO Box 1234').unitType === 'PO Box' && share.splitStreetUnit('100 Unit Road').street === '100 Unit Road');
  ok('websiteTypeFor recognises social hosts only', share.websiteTypeFor('https://www.linkedin.com/in/x') === 'linkedin' && share.websiteTypeFor('twitter.com/x') === 'x' && share.websiteTypeFor('mylinkedin.com') === '' && share.websiteTypeFor('northwind.com') === '');
  ok('region lists: 56 US entries (50 states, DC, 5 territories), 13 Canadian, 32 Mexican, 8 Australian; labels per country',
    share.REGIONS['United States'].regions.length === 56 && share.REGIONS['Canada'].regions.length === 13 && share.REGIONS['Mexico'].regions.length === 32 && share.REGIONS['Australia'].regions.length === 8
    && share.regionLabels('Canada').postalLabel === 'Postal code' && share.regionLabels('United Kingdom').label === 'County (optional)' && share.regionLabels('Germany').label === 'Region');
  ok('every region-list country is in the country list', Object.keys(share.REGIONS).every(c => share.COUNTRIES.includes(c)) && new Set(share.COUNTRIES).size === share.COUNTRIES.length);
}

// CryptoUtils round-trip
{
  let threw = false;
  try { await share.CryptoUtils.encryptVault({ a: 1 }); } catch (e) { threw = true; }
  ok('CryptoUtils refuses to encrypt without a passphrase (no default key)', threw);
  const enc = await share.CryptoUtils.encryptVault({ a: 1 }, 'correct horse');
  const enc2 = await share.CryptoUtils.encryptVault({ a: 1 }, 'correct horse');
  ok('CryptoUtils uses a fresh random salt per encryption', enc.salt.length === 16 && enc.salt.join() !== enc2.salt.join());
  const dec = await share.CryptoUtils.decryptVault(enc, 'correct horse');
  ok('CryptoUtils round-trip', dec && dec.a === 1);
  const origErr = console.error; console.error = () => {};
  const wrong = await share.CryptoUtils.decryptVault(enc, 'other-key');
  const legacyDefault = await share.CryptoUtils.decryptVault(enc);
  console.error = origErr;
  ok('CryptoUtils rejects wrong key', wrong === null);
  ok('CryptoUtils rejects missing passphrase on decrypt', legacyDefault === null);
}

// Temporary vault: memory only, nothing written to storage
{
  const { TemporaryVault, deleteLegacyVault, LEGACY_VAULT_KEY } = await import(`${R}/modules/mod02-vault/vault.js`);
  const before = JSON.stringify(localStorage);
  const v = new TemporaryVault();
  ok('temporary vault starts empty', !v.isHolding() && (await v.release()) === null);
  ok('hold encrypts and keeps the card in memory', await v.hold({ contact: { name: 'Jane' } }) && v.isHolding() && v.key.extractable === false);
  ok('held card is ciphertext, not the plain card', !new TextDecoder().decode(v.sealed.ciphertext).includes('Jane'));
  ok('nothing is written to browser storage', JSON.stringify(localStorage) === before);
  const sealed = v.sealed;
  ok('release returns the card and empties the vault', (await v.release()).contact.name === 'Jane' && !v.isHolding() && v.key === null);
  ok('released ciphertext is zero-filled', new Uint8Array(sealed.ciphertext).every(b => b === 0));
  await v.hold({ contact: { name: 'Again' } });
  const first = v.key;
  await v.hold({ contact: { name: 'Third' } });
  ok('every hold uses a new key', v.key !== first && (await v.release()).contact.name === 'Third');
  await v.hold({ a: 1 });
  ok('wipe drops the key and the ciphertext', v.wipe().status === 'WIPED' && !v.isHolding() && v.key === null && (await v.release()) === null);
  const late = v.hold({ contact: { name: 'Late' } });
  v.wipe();
  ok('a hold that finishes after a wipe is discarded', (await late) === false && !v.isHolding());

  // Vaults saved by older builds are deleted at startup
  ok('no old vault: nothing reported', deleteLegacyVault() === null);
  localStorage.setItem(LEGACY_VAULT_KEY, JSON.stringify({ v: 2, kdf: 'pbkdf2-sha256', ciphertext: [1, 2] }));
  ok('old browser vault deleted (not keychain-bound)', JSON.stringify(deleteLegacyVault()) === '{"keychainBound":false}' && localStorage.getItem(LEGACY_VAULT_KEY) === null);
  localStorage.setItem(LEGACY_VAULT_KEY, JSON.stringify({ v: 2, kdf: 'pbkdf2-sha256+hkdf-device-key' }));
  ok('old desktop vault deleted and reported as keychain-bound', deleteLegacyVault().keychainBound === true && localStorage.getItem(LEGACY_VAULT_KEY) === null);
  localStorage.setItem(LEGACY_VAULT_KEY, 'not json');
  ok('unreadable old vault deleted all the same', deleteLegacyVault().keychainBound === false && localStorage.getItem(LEGACY_VAULT_KEY) === null);
}

// Session PIN (quick unlock after an idle lock)
{
  const { SessionPin, MAX_PIN_ATTEMPTS, PIN_LENGTH, RESET_SECONDS, isValidPin } = await import(`${R}/modules/mod02-vault/sessionPin.js`);
  ok('reset after 7 minutes without activity, PIN is 4 digits', RESET_SECONDS === 420 && PIN_LENGTH === 4);
  {
    const { wipeSecondsFrom } = await import(`${R}/modules/mod02-vault/sessionPin.js`);
    const got = ['7', '10', '15', undefined, '', '0', '20', '99', 'abc', '10.5', '-7'].map(v => wipeSecondsFrom(v)).join();
    ok('wipe time from html[data-wipe]: 7, 10 or 15 minutes; anything else is 7 (never longer than 15)', got === '420,600,900,420,420,420,420,420,420,420,420', got);
  }
  ok('only exactly 4 digits make a PIN', isValidPin('0420') && !isValidPin('123') && !isValidPin('12345') && !isValidPin('12a4') && !isValidPin(' 1234') && !isValidPin(1234));
  const pin = new SessionPin();
  ok('session PIN starts unset', !pin.isSet() && (await pin.verify('1234')).result === 'not_set');
  let short = false; try { await pin.set('12'); } catch (e) { short = e.message === 'PIN_INVALID'; }
  let letters = false; try { await pin.set('abcd'); } catch (e) { letters = e.message === 'PIN_INVALID'; }
  ok('too-short or non-digit PIN refused', short && letters && !pin.isSet());
  await pin.set('2468');
  ok('session PIN stored as a hash, not the PIN', pin.isSet() && !JSON.stringify(Array.from(pin.record.hash)).includes('2468') && pin.record.hash.length === 32);
  ok('right PIN accepted', (await pin.verify('2468')).result === 'ok');
  const w1 = await pin.verify('0000');
  ok('wrong PIN rejected with tries left', w1.result === 'wrong' && w1.attemptsLeft === MAX_PIN_ATTEMPTS - 1);
  ok('right PIN resets the count', (await pin.verify('2468')).result === 'ok' && pin.attempts === 0);
  let last;
  for (let i = 0; i < MAX_PIN_ATTEMPTS; i++) last = await pin.verify('9999');
  ok(`${MAX_PIN_ATTEMPTS} wrong PINs lock out and forget the PIN`, last.result === 'locked_out' && !pin.isSet() && (await pin.verify('2468')).result === 'not_set');
  await pin.set('1357'); pin.clear();
  ok('clear forgets the PIN', !pin.isSet());
}

// TTL manager
{
  const { TTLMemoryStreamManager } = await import(`${R}/modules/mod02-vault/ttlManager.js`);
  let expired = null; const buf = { name: 'Jane', n: 5 };
  const m = new TTLMemoryStreamManager(1, e => expired = e);
  m.startStream(buf);
  await new Promise(r => setTimeout(r, 1300));
  ok('TTL expires and calls back 3001', expired && expired.code === '3001');
  ok('TTL overwrites string fields', buf.name === '0x000000_WIPED');
  ok('TTL reports 0 remaining once expired', m.getRemainingTime() === 0);

  // Deadline-based: a jump in wall-clock time (throttled background timers) still expires on the next tick.
  const realNow = Date.now; let offset = 0; Date.now = () => realNow() + offset;
  let expired2 = false; const m2 = new TTLMemoryStreamManager(120, () => expired2 = true);
  m2.startStream({ a: 'x' });
  ok('TTL starts at full duration', m2.getRemainingTime() === 120);
  offset = 119500; ok('TTL remaining follows wall clock', m2.getRemainingTime() === 1, m2.getRemainingTime());
  offset = 125000; await new Promise(r => setTimeout(r, 1100));
  Date.now = realNow;
  ok('TTL expires on next tick after a clock jump', expired2);
}

// Biometric unlock: the WebAuthn assertion check (signature, challenge, origin, site, user verified)
{
  const { verifyAssertion, derToRaw, base64url } = await import(`${R}/modules/mod02-vault/biometric.js`);
  const subtle = globalThis.crypto.subtle;
  const keys = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const rawToDer = (raw) => {
    const int = (b) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; b = b.slice(i); if (b[0] & 0x80) b = Uint8Array.of(0, ...b); return Uint8Array.of(0x02, b.length, ...b); };
    const r = int(raw.slice(0, 32)), s = int(raw.slice(32));
    return Uint8Array.of(0x30, r.length + s.length, ...r, ...s);
  };
  const origin = 'https://vcge.app', rpId = 'vcge.app';
  const challenge = globalThis.crypto.getRandomValues(new Uint8Array(32));
  // What a phone's authenticator returns after checking the user's face or fingerprint
  const assertion = async ({ flags = 0x05, site = rpId, ch = challenge, from = origin, type = 'webauthn.get' } = {}) => {
    const authenticatorData = new Uint8Array(37);
    authenticatorData.set(new Uint8Array(await subtle.digest('SHA-256', new TextEncoder().encode(site))), 0);
    authenticatorData[32] = flags;
    const clientDataJSON = new TextEncoder().encode(JSON.stringify({ type, challenge: base64url(ch), origin: from }));
    const signed = new Uint8Array([...authenticatorData, ...new Uint8Array(await subtle.digest('SHA-256', clientDataJSON))]);
    const raw = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, signed));
    return { publicKey: keys.publicKey, algorithm: -7, challenge, origin, rpId, authenticatorData, clientDataJSON, signature: rawToDer(raw) };
  };
  const raw = globalThis.crypto.getRandomValues(new Uint8Array(64)); raw[0] = 0x80; raw[32] = 0;
  ok('DER signature converts back to raw r || s', derToRaw(rawToDer(raw)).every((b, i) => b === raw[i]));
  ok('a genuine biometric assertion is accepted', await verifyAssertion(await assertion()));
  ok('user not verified (no face or fingerprint check) is refused', !(await verifyAssertion(await assertion({ flags: 0x01 }))));
  ok('an old challenge (replay) is refused', !(await verifyAssertion({ ...(await assertion({ ch: new Uint8Array(32) })), challenge })));
  ok('another site or origin is refused', !(await verifyAssertion(await assertion({ site: 'evil.example' }))) && !(await verifyAssertion({ ...(await assertion()), origin: 'https://evil.example' })));
  ok('a registration response is not accepted as an unlock', !(await verifyAssertion(await assertion({ type: 'webauthn.create' }))));
  const other = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  ok('a signature from another credential is refused', !(await verifyAssertion({ ...(await assertion()), publicKey: other.publicKey })));
  const tampered = await assertion(); tampered.signature = tampered.signature.slice(); tampered.signature[10] ^= 1;
  ok('a tampered signature is refused', !(await verifyAssertion(tampered)));

  // The Android app's fingerprint bridge (MainActivity.kt): a fake phone whose secure key signs after a "fingerprint"
  const { BiometricUnlock, biometricAvailable, nativeFingerprint } = await import(`${R}/modules/mod02-vault/biometric.js`);
  const b64 = (bytes) => Buffer.from(bytes).toString('base64');
  const phone = ({ status = 'ok', answer = 'ok', key = keys, flip = false } = {}) => ({
    calls: [], cleared: 0,
    fingerprintStatus() { return status; },
    fingerprintSetUp() { this.calls.push('setUp'); return status === 'ok' ? '' + this.spki : ''; },
    fingerprintSign(id, challenge, title) {
      this.calls.push('sign:' + title);
      setTimeout(async () => {
        if (answer !== 'ok') return window.__vcgeFingerprintDone(id, answer, '');
        const signed = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key.privateKey, Buffer.from(challenge, 'base64')));
        const der = rawToDer(signed); if (flip) der[10] ^= 1;
        window.__vcgeFingerprintDone(id, 'ok', b64(der));
      }, 5);
      return true;
    },
    fingerprintClear() { this.cleared++; }
  });
  const spki = b64(new Uint8Array(await subtle.exportKey('spki', keys.publicKey)));
  const make = (opts) => Object.assign(phone(opts), { spki });
  ok('Android: no bridge on the page in a browser or the desktop app', nativeFingerprint() === null);
  ok('Android: the fingerprint option is offered when the phone has a strong fingerprint set up', await biometricAvailable(make()));
  ok('Android: no fingerprint added in Settings means no option', !(await biometricAvailable(make({ status: 'not-enrolled' }))));
  window.vcgeAndroid = make();
  ok('Android: the page finds the bridge only when all four fingerprint calls are there', nativeFingerprint() === window.vcgeAndroid);
  window.vcgeAndroid = { addContact() {} };
  ok('Android: an older app without the fingerprint calls is not taken for one', nativeFingerprint() === null);
  delete window.vcgeAndroid;
  {
    const bridge = make(), bio = new BiometricUnlock({ bridge });
    await bio.enroll();
    ok('Android: setting up keeps the phone key\'s public half for this session', bio.isEnrolled() && bio.credential.native && bridge.calls.join() === 'setUp');
    ok('Android: a genuine fingerprint signature unlocks', await bio.verify() && bridge.calls[1] === 'sign:Unlock vCGE');
    bio.clear();
    ok('Android: clearing deletes the phone key too', !bio.isEnrolled() && bridge.cleared === 1);
  }
  {
    const bio = new BiometricUnlock({ bridge: make({ answer: 'cancelled' }) }); await bio.enroll();
    ok('Android: "Use PIN" (cancelled) stays locked and says why', !(await bio.verify()) && bio.lastError === 'cancelled' && bio.isEnrolled());
  }
  {
    const bio = new BiometricUnlock({ bridge: make({ answer: 'changed' }) }); await bio.enroll();
    ok('Android: changed fingerprints stay locked and turn fingerprint off', !(await bio.verify()) && /changed/.test(bio.lastError) && !bio.isEnrolled());
  }
  {
    const bio = new BiometricUnlock({ bridge: make({ key: other }) }); await bio.enroll();
    ok('Android: a signature from another key is refused', !(await bio.verify()) && bio.lastError === 'signature not valid');
  }
  {
    const bio = new BiometricUnlock({ bridge: make({ flip: true }) }); await bio.enroll();
    ok('Android: a tampered signature is refused', !(await bio.verify()));
  }
  {
    let threw = false; try { await new BiometricUnlock({ bridge: make({ status: 'none' }) }).enroll(); } catch (e) { threw = e.message === 'BIOMETRIC_UNSUPPORTED'; }
    ok('Android: no key made (no sensor) fails setup cleanly', threw);
  }
}

// Biometric per device (raven575's iPad run, 2026-11-20): one passkey that is replaced, one sheet at a time
{
  const { BiometricUnlock, deviceKind, passkeyProfile, PASSKEY_USER_ID } = await import(`${R}/modules/mod02-vault/biometric.js`);
  const ipadUA = 'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1';
  const ipadDesktopUA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
  ok('biometric: the kind of device is read from the browser (iPad, iPad in desktop mode, Mac, Android, Windows)',
    deviceKind({ userAgent: ipadUA }) === 'apple-mobile' && deviceKind({ userAgent: ipadDesktopUA, platform: 'MacIntel', maxTouchPoints: 5 }) === 'apple-mobile'
    && deviceKind({ userAgent: ipadDesktopUA, platform: 'MacIntel', maxTouchPoints: 0 }) === 'mac'
    && deviceKind({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131.0 Mobile' }) === 'android'
    && deviceKind({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0', platform: 'Win32' }) === 'windows' && deviceKind({}) === 'other');
  const ios = passkeyProfile('apple-mobile'), droid = passkeyProfile('android'), win = passkeyProfile('windows');
  ok('biometric: iPhone and iPad skip the second sheet after enrolling, and get a tip for "More from Chrome"; other devices still confirm once',
    ios.confirmAfterEnroll === false && /More from Chrome/.test(ios.tip) && droid.confirmAfterEnroll && win.confirmAfterEnroll && !droid.tip
    && [ios, droid, win].every(p => p.hints.join() === 'client-device'));
  // A fake device: counts the sheets and records what was asked
  const realCreds = globalThis.navigator.credentials;
  const asked = { create: [], get: 0 };
  let release;
  const fakeCreds = {
    create: async (o) => { asked.create.push(o.publicKey); throw Object.assign(new Error('cancel'), { name: 'NotAllowedError' }); },
    get: () => { asked.get++; return new Promise((_, no) => { release = () => no(Object.assign(new Error('x'), { name: 'NotAllowedError' })); }); }
  };
  Object.defineProperty(globalThis.navigator, 'credentials', { value: fakeCreds, configurable: true });
  const b = new BiometricUnlock({ profile: ios, bridge: null });
  for (let i = 0; i < 2; i++) { try { await b.enroll(); } catch (e) { /* cancelled */ } }
  ok('biometric: every enrolment uses the same account id, so the password manager replaces the vCGE passkey instead of adding one',
    asked.create.length === 2 && asked.create.every(p => p.user.id.length === PASSKEY_USER_ID.length && p.user.id.every((x, i) => x === PASSKEY_USER_ID[i]))
    && String.fromCharCode(...PASSKEY_USER_ID) === 'vcge-session-unlock' && asked.create[0].hints.join() === 'client-device');
  b.credential = { id: new Uint8Array(16), publicKey: null, algorithm: -7 };
  const first = b.verify(), second = b.verify();
  ok('biometric: a second tap while the face or fingerprint sheet is open does not open a second sheet', asked.get === 1 && first === second);
  release();
  ok('biometric: a cancelled check says why and frees the button for the next tap', (await first) === false && b.lastError === 'NotAllowedError' && b.busy === null);
  b.verify(); ok('biometric: after a check ends, the next tap asks the device again', asked.get === 2); release();
  Object.defineProperty(globalThis.navigator, 'credentials', { value: realCreds, configurable: true });
}

// Vault store: the hub every module goes through (memory only, per-module rights, no data in notices)
{
  const { VaultStore, SLOTS, MODULE_RIGHTS, READINGS } = await import(`${R}/modules/mod02-vault/vaultStore.js`);
  const before = JSON.stringify(localStorage);
  let gesture = false;
  const s = new VaultStore({ isUserGesture: () => gesture });
  ok('vault store has the pipeline slots and starts empty', SLOTS.join() === 'photo,ocr,review,contact,lastScan,undo,logo,reading1,reading2,reading3,logoGuess' && s.isEmpty() && s.state() === 'open');
  const notices = []; s.onChange('contact', n => notices.push(n));
  const contact = { firstName: 'Jane', phones: [{ type: 'work', value: '555' }] };
  s.put('contact', contact);
  contact.firstName = 'Changed';
  const got = s.get('contact'); got.phones[0].value = 'x';
  ok('values are copied in and out (no shared references)', s.get('contact').firstName === 'Jane' && s.get('contact').phones[0].value === '555');
  ok('change notices name the slot and carry no data', notices.length === 1 && JSON.stringify(notices[0]) === '{"slot":"contact"}');
  let unknown = false; try { s.get('passwords'); } catch (e) { unknown = e.message.startsWith('VAULT_UNKNOWN_SLOT'); }
  ok('unknown slots are refused', unknown);

  // Handles: each module reaches only its own slots
  const denied = (fn) => { try { fn(); return false; } catch (e) { return e.message.startsWith('VAULT_DENIED'); } };
  const cam = s.handle('mod03'), ocrH = s.handle('mod04'), qr = s.handle('mod07'), egress = s.handle('mod08');
  cam.put('photo', 'data:image/png;base64,AAA');
  ok('camera writes the photo; OCR reads it', ocrH.get('photo') === 'data:image/png;base64,AAA');
  ok('camera cannot read the photo back or touch the contact', denied(() => cam.get('photo')) && denied(() => cam.put('contact', {})));
  ok('OCR cannot read the contact', denied(() => ocrH.get('contact')));
  ok('QR reads the contact but cannot write it', qr.get('contact').firstName === 'Jane' && denied(() => qr.put('contact', {})));
  ok('egress has no standing read of the contact', denied(() => egress.get('contact')));
  ok('egress reads the contact only during a user gesture', egress.readForShare('contact') === null && ((gesture = true), egress.readForShare('contact').firstName === 'Jane'));
  gesture = false;
  ok('egress cannot share the photo', denied(() => egress.readForShare('photo')));
  // Logo slot (redesign step 3): Export writes the QR centre logo the person wants on the card; the card view reads it.
  const cardH = s.handle('mod06');
  egress.put('logo', '<svg/>');
  ok('egress writes the logo slot; the card view reads it', cardH.get('logo') === '<svg/>' && denied(() => egress.get('logo')) && denied(() => cardH.put('logo', 'x')));
  ok('no other module reaches the logo', denied(() => cam.get('logo')) && denied(() => ocrH.get('logo')) && denied(() => qr.get('logo')));
  // Photo readings (up to three photos of one card): only OCR deposits and retrieves them
  const reading = (n) => ({ lines: [{ text: `Line ${n}`, role: 'name', confidence: 80 + n, unreadable: false }], at: n });
  ok('there are exactly three reading spots', READINGS.join() === 'reading1,reading2,reading3' && !SLOTS.includes('reading4'));
  ok('OCR deposits and retrieves each reading in its own spot', ocrH.put('reading1', reading(1)) && ocrH.put('reading2', reading(2)) && ocrH.put('reading3', reading(3))
    && ocrH.get('reading1').lines[0].text === 'Line 1' && ocrH.get('reading2').lines[0].text === 'Line 2' && ocrH.get('reading3').at === 3);
  ok('no other module can read or write the readings', ['mod03', 'mod05', 'mod06', 'mod07', 'mod08'].every(m => READINGS.every(r => denied(() => s.handle(m).get(r)) && denied(() => s.handle(m).put(r, {})) && denied(() => s.handle(m).clearReadings()))));
  ok('a fourth reading has nowhere to go', (() => { try { ocrH.put('reading4', reading(4)); return false; } catch (e) { return e.message.startsWith('VAULT_DENIED'); } })());
  ocrH.clearReadings();
  ok('clearing the readings empties all three and nothing else', READINGS.every(r => ocrH.get(r) === null) && ocrH.get('photo').endsWith('AAA'));
  let unknownModule = false; try { s.handle('mod99'); } catch (e) { unknownModule = e.message.startsWith('VAULT_UNKNOWN_MODULE'); }
  ok('unknown modules get no handle', unknownModule);
  ok('every module right names a real slot', Object.values(MODULE_RIGHTS).every(r => [...r.read, ...r.write, ...(r.share || [])].every(x => SLOTS.includes(x))));

  // Lock behind the session PIN, unlock, wipe
  ok('lock without a PIN is refused and keeps the card', s.lock() === false && s.get('contact').firstName === 'Jane');
  await s.setPin('2468');
  const states = []; s.onStateChange(e => states.push(e.state));
  ocrH.put('reading1', reading(1)); ocrH.put('reading2', reading(2));
  ok('a held reading counts as something to lose', !s.isEmpty());
  ok('lock seals every slot and empties them', s.lock() === true && s.state() === 'locked' && s.get('contact') === null && s.get('photo') === null && !s.isEmpty());
  ok('nothing goes in while locked', s.put('contact', { firstName: 'X' }) === false);
  ok('a reading is refused while locked (OCR deposits it again after the PIN)', ocrH.put('reading3', reading(3)) === false && ocrH.get('reading1') === null);
  await s.locking;
  ok('the held copy is ciphertext', s.vault.isHolding() && !new TextDecoder().decode(s.vault.sealed.ciphertext).includes('Jane'));
  const wrong = await s.unlock('0000');
  ok('wrong PIN keeps it locked', wrong.result === 'wrong' && s.state() === 'locked');
  const right = await s.unlock('2468');
  ok('right PIN puts every slot back', right.result === 'ok' && s.state() === 'open' && s.get('contact').firstName === 'Jane' && ocrH.get('photo').endsWith('AAA') && !s.vault.isHolding());
  ok('the PIN puts the readings back unchanged, and the next photo is the filled spots plus one', JSON.stringify(ocrH.get('reading1')) === JSON.stringify(reading(1))
    && ocrH.get('reading2').lines[0].confidence === 82 && ocrH.get('reading3') === null && READINGS.filter(r => ocrH.get(r) !== null).length + 1 === 3);
  s.lock(); await s.locking;
  for (let i = 0; i < 5; i++) await s.unlock('9999');
  ok('5 wrong PINs wipe the card and the PIN', s.state() === 'open' && READINGS.every(r => s.get(r) === null) && s.isEmpty() && !s.hasPin() && !s.vault.isHolding());
  await s.setPin('2468'); s.put('contact', { firstName: 'Lost' });
  s.vault.hold = async () => false;   // the seal fails
  s.lock();
  const lost = await s.unlock('2468');
  ok('a failed seal is reported as lost, not as unlocked', lost.result === 'lost' && s.isEmpty());
  delete s.vault.hold;
  // Biometric unlock (the device check is faked here; the real check is tested above and in the browser suite)
  let deviceSays = false;
  s.biometric = { enrolled: true, isEnrolled() { return this.enrolled; }, verify: async () => deviceSays, clear() { this.enrolled = false; } };
  await s.setPin('2468'); s.put('contact', { firstName: 'Bio' }); s.lock(); await s.locking;
  ok('biometric not confirmed keeps it locked', (await s.unlockBiometric()).result === 'not_confirmed' && s.state() === 'locked');
  deviceSays = true;
  ok('confirmed biometric puts the card back', (await s.unlockBiometric()).result === 'ok' && s.get('contact').firstName === 'Bio');
  s.clearPin();
  ok('removing the PIN removes biometric too', !s.biometric.isEnrolled());
  s.put('review', { lines: [] }); READINGS.forEach((r, i) => ocrH.put(r, reading(i + 1))); s.wipe('test');
  ok('wipe empties every slot, the readings too, and forgets the PIN', READINGS.every(r => s.get(r) === null) && s.isEmpty() && !s.hasPin() && states.at(-1) === 'wiped');
  ok('the store writes nothing to browser storage', JSON.stringify(localStorage) === before);
}

// Wipe policy: idle lock or wipe, screen off locks (PIN) or wipes after 30 s (no PIN), 7-minute reset, leaving the page
{
  const { VaultStore } = await import(`${R}/modules/mod02-vault/vaultStore.js`);
  const { WipePolicy } = await import(`${R}/modules/mod02-vault/wipePolicy.js`);
  const makeEnv = () => {
    const env = { t: 1_000_000, hidden: false, handlers: {}, intervals: 0,
      now: () => env.t, isHidden: () => env.hidden,
      on: (target, type, fn) => { env.handlers[type] = fn; }, off: (target, type) => { delete env.handlers[type]; },
      setInterval: () => ++env.intervals, clearInterval: () => {} };
    return env;
  };
  const setup = async (withPin) => {
    const env = makeEnv(), store = new VaultStore();
    if (withPin) await store.setPin('2468');
    const policy = new WipePolicy(store, { env });
    policy.start();
    store.put('contact', { firstName: 'Jane' });
    const reasons = []; store.onStateChange(e => reasons.push(`${e.state}:${e.reason}`));
    return { env, store, policy, reasons };
  };
  const hide = (env) => { env.hidden = true; env.handlers.visibilitychange(); };
  const show = (env) => { env.hidden = false; env.handlers.visibilitychange(); };

  let { env, store, policy, reasons } = await setup(false);
  ok('wipe policy listens for pagehide and visibility, ticks every second', env.handlers.pagehide && env.handlers.visibilitychange && env.intervals === 1);
  env.t += 119_000; policy.tick();
  ok('idle under 2 minutes keeps the card', store.get('contact').firstName === 'Jane' && policy.remaining().idle === 1);
  policy.activity(); env.t += 119_000; policy.tick();
  ok('activity restarts the idle clock', store.get('contact') !== null);
  env.t += 2_000; policy.tick();
  ok('no PIN: 2 minutes idle wipes', store.isEmpty() && reasons.at(-1) === 'wiped:idle');
  env.t += 600_000; reasons.length = 0; policy.tick();
  ok('an empty store is not wiped again until there is activity', reasons.length === 0);

  ({ env, store, policy, reasons } = await setup(false));
  hide(env); env.t += 29_000; show(env);
  ok('no PIN: back in view within 30 s keeps the card', store.get('contact').firstName === 'Jane');
  hide(env); env.t += 31_000; show(env);
  ok('no PIN: 30 s out of view wipes, checked as the page comes back (frozen timers)', store.isEmpty() && reasons.at(-1) === 'wiped:out of view for 30 s');

  ({ env, store, policy, reasons } = await setup(true));
  env.t += 121_000; policy.tick();
  ok('PIN: 2 minutes idle locks instead of wiping', store.state() === 'locked' && policy.remaining().reset === 299);
  env.t += 299_000; policy.tick();
  ok('PIN: 7 minutes after the last activity the locked card is wiped', store.state() === 'open' && store.isEmpty() && reasons.at(-1) === 'wiped:7 minutes without activity');

  ({ env, store, policy, reasons } = await setup(true));
  env.t += 10_000; hide(env);
  ok('PIN: the screen turning off locks at once (nothing on screen when it wakes)', store.state() === 'locked' && reasons.at(-1) === 'locked:lock');
  env.t += 200_000; show(env);
  ok('PIN: the card survives a screen timeout (still locked, not wiped, after 3+ minutes)', store.state() === 'locked' && !store.isEmpty());
  await store.locking; await store.unlock('2468');
  ok('PIN: unlock brings the card back and restarts both clocks', store.get('contact').firstName === 'Jane' && policy.remaining().idle === 120 && policy.remaining().reset === 420);
  hide(env); env.t += 421_000; show(env);
  ok('PIN: 7 minutes out of view (frozen timers) wipes as the page comes back', store.isEmpty() && store.state() === 'open' && reasons.at(-1) === 'wiped:7 minutes without activity');

  ({ env, store, policy, reasons } = await setup(true));
  policy.expectExternalApp(); env.t += 1_000; hide(env);
  ok('the photo picker or share sheet does not lock', store.state() === 'open');
  env.t += 60_000; show(env);
  ok('back from the picker after 60 s: card kept', store.get('contact').firstName === 'Jane');
  env.t += 6_000; hide(env);
  ok('the picker grace ends after 5 s', store.state() === 'locked');

  ({ env, store, policy, reasons } = await setup(true));
  env.handlers.pagehide();
  ok('leaving the page wipes, PIN or not', store.isEmpty() && !store.hasPin() && reasons.at(-1) === 'wiped:left the page');

  policy.stop();
  ok('stop removes the page listeners', !env.handlers.pagehide && !env.handlers.visibilitychange);
}

// Form mapper (single OCR text -> contact mapper)
{
  const { ContactFormMapper } = await import(`${R}/modules/mod05-form/formMapper.js`);
  const fm = new ContactFormMapper();
  // Value of the first list entry of a type, e.g. typed(d, 'phones', 'work').
  const typed = (d, list, type) => ((d[list] || []).find(e => e.type === type) || {}).value;
  ok('formatPhone US 10-digit', fm.formatPhone('4155550199') === '+1 (415) 555-0199');
  ok('formatPhone UK', fm.formatPhone('442071234567', 'UK') === '+44 20 7123 4567', fm.formatPhone('442071234567', 'UK'));
  const d = fm.parseOCRText('Alex Morgan\nVP of Product Design\nApex Innovations\n+1 (415) 555-0199\n(415) 555-0100\nalex.m@apexinnovations.io\nhttps://apexinnovations.io\n500 Howard Street\nSan Francisco, CA 94105');
  ok('mapper uses canonical names', d.jobTitle === 'VP of Product Design' && d.organization === 'Apex Innovations' && d.firstName === 'Alex' && !('org' in d) && !('title' in d), JSON.stringify(d));
  ok('mapper fills work then mobile phone', /555-0199/.test(typed(d, 'phones', 'work')) && /555-0100/.test(typed(d, 'phones', 'mobile')), JSON.stringify(d.phones));
  ok('mapper parses street and City, ST ZIP', d.street === '500 Howard Street' && d.city === 'San Francisco' && d.state === 'CA' && d.zip === '94105', JSON.stringify(d));
  const keys = Object.keys(d);
  const noisy = fm.parseOCRText('Maria Gonzalez\n+1(312)555-0147\n312.555.0100');
  ok('mapper normalises OCR-noisy US phone numbers', typed(noisy, 'phones', 'work') === '+1 (312) 555-0147' && typed(noisy, 'phones', 'mobile') === '+1 (312) 555-0100', JSON.stringify(noisy.phones));
  ok('mapper output keys are all contact fields or typed lists', keys.every(k => share.CONTACT_FIELDS.includes(k) || share.CONTACT_LIST_FIELDS.includes(k)), keys.join());

  // Context clues. Fictional names and numbers; layout and OCR mistakes copied from real phone-photo scans.
  const eq = (got, want) => Object.entries(want).every(([k, v]) => got[k] === v);
  const labelled = fm.parseOCRText('ya O/\n\nYour Technology Partner\nDana Whitlock\nOwner & General Manager\n4120 Lakeshore Road, Suite 21%\nSpringfield, M\\ 49011\nE dwhitlock@BrightPathlT com\nT 616.555.0142\nM 616.555.0187\n\nw BrightPathlT.com/Holland\\');
  ok('labelled card (E/T/M/W): every field mapped despite OCR slips', eq(labelled, {
    firstName: 'Dana', lastName: 'Whitlock', jobTitle: 'Owner & General Manager',
    street: '4120 Lakeshore Road', unitType: 'Suite', unitNumber: '21%', city: 'Springfield', state: 'MI', zip: '49011' })
    && typed(labelled, 'emails', 'work') === 'dwhitlock@BrightPathIT.com' && typed(labelled, 'websites', 'work') === 'BrightPathIT.com/Holland'
    && typed(labelled, 'phones', 'work') === '+1 (616) 555-0142' && typed(labelled, 'phones', 'mobile') === '+1 (616) 555-0187', JSON.stringify(labelled));
  ok('logo debris and tagline are not the company; domain is used instead (its "lT" read as "IT")', labelled.organization === 'BrightPathIT', labelled.organization);

  const office = fm.parseOCRText('Harbor Point Realty\nSam Ortiz\nLicensed Realtor\nTel: (555) 201-3344  Fax: (555) 201-3345\nCell 555.201.9988\nsortiz © harborpointrealty . com\nharborpointrealty.com\n100 Main St\nSuite 300\nAustin Texas 78701');
  ok('name chosen by email match, not first line', office.firstName === 'Sam' && office.lastName === 'Ortiz', JSON.stringify(office));
  ok('company matched to web domain; title from vocabulary', office.organization === 'Harbor Point Realty' && office.jobTitle === 'Licensed Realtor', JSON.stringify(office));
  ok('Tel/Fax on one line: fax kept as Work fax; Cell is mobile', typed(office, 'phones', 'work') === '+1 (555) 201-3344' && typed(office, 'phones', 'workFax') === '+1 (555) 201-3345' && typed(office, 'phones', 'mobile') === '+1 (555) 201-9988', JSON.stringify(office.phones));
  ok('email repaired from "©" and spaces; website without www', typed(office, 'emails', 'work') === 'sortiz@harborpointrealty.com' && typed(office, 'websites', 'work') === 'harborpointrealty.com', JSON.stringify([office.emails, office.websites]));
  ok('two-line street with Suite, full state name without comma', office.street === '100 Main St' && office.unitType === 'Suite' && office.unitNumber === '300' && office.city === 'Austin' && office.state === 'TX' && office.zip === '78701', JSON.stringify(office));

  const oneLine = fm.parseOCRText('Jane Q. Roe\nAttorney at Law\nRoe & Partners LLC\n88 Elm Avenue, Burlington, VT 05401\njaneroe@gmail.com\n(802) 555-0110');
  ok('whole address on one line', oneLine.street === '88 Elm Avenue' && oneLine.city === 'Burlington' && oneLine.state === 'VT' && oneLine.zip === '05401', JSON.stringify(oneLine));
  ok('company by suffix (LLC); personal mail domain not used as company', oneLine.organization === 'Roe & Partners LLC' && oneLine.jobTitle === 'Attorney at Law', JSON.stringify(oneLine));
  ok('three-word name: first, middle, last', oneLine.firstName === 'Jane' && oneLine.middleName === 'Q.' && oneLine.lastName === 'Roe', JSON.stringify(oneLine));
  ok('personal mail provider email typed Personal', typed(oneLine, 'emails', 'personal') === 'janeroe@gmail.com', JSON.stringify(oneLine.emails));

  const noStreetWord = fm.parseOCRText('20\nAlex Kim\n2 rearmiogere\nakim@kimdesign.co');
  ok('a stray number is not taken as a street', noStreetWord.street === '' && noStreetWord.organization === 'kimdesign', JSON.stringify(noStreetWord));
  ok('IL keeps its L; OCR "Ml" repaired to MI', fm.parseOCRText('Chicago, IL 60606').state === 'IL' && fm.parseOCRText('Lansing Ml 48933').state === 'MI');
  const box = fm.parseOCRText('PO Box 1234\nBoise, ID 83701');
  ok('PO Box goes to the unit fields', box.unitType === 'PO Box' && box.unitNumber === '1234' && box.street === '', JSON.stringify(box));

  const intl = fm.parseOCRText('Dr. Jane Q. Roe, PhD\nChief Scientist\nRoe Labs Inc.\n100 Queen Street West\nSuite 300\nToronto, ON M5H 2N2\nTel: (416) 555-0101  Fax: (416) 555-0102\nHome 416-555-0199\njane@roelabs.ca\njane.roe@gmail.com\nlinkedin.com/in/janeroe\nroelabs.ca');
  ok('prefix, middle name and suffix recognised', eq(intl, { namePrefix: 'Dr.', firstName: 'Jane', middleName: 'Q.', lastName: 'Roe', nameSuffix: 'PhD', jobTitle: 'Chief Scientist' }), JSON.stringify(intl));
  ok('Canadian address: province, postal code, country', eq(intl, { street: '100 Queen Street West', unitType: 'Suite', unitNumber: '300', city: 'Toronto', state: 'ON', zip: 'M5H 2N2', country: 'Canada' }), JSON.stringify(intl));
  ok('Home label gives a Home phone', typed(intl, 'phones', 'home') === '+1 (416) 555-0199' && intl.phones.length === 3, JSON.stringify(intl.phones));
  ok('every email kept, typed Work / Personal', typed(intl, 'emails', 'work') === 'jane@roelabs.ca' && typed(intl, 'emails', 'personal') === 'jane.roe@gmail.com');
  ok('social profile typed and not used as the company', typed(intl, 'websites', 'linkedin') === 'linkedin.com/in/janeroe' && typed(intl, 'websites', 'work') === 'roelabs.ca' && intl.organization === 'Roe Labs Inc.', JSON.stringify(intl.websites));
}

// The town from the ZIP code (raven575's iPad run, 2026-11-20: the ZIP read right, the town a letter off). Fictional people.
{
  const fsZ = await import('node:fs');
  const { parseZipTowns, fixTown, townDistance } = await import(`${R}/modules/mod05-form/zipTowns.js`);
  const { ZIP_TOWNS } = await import(`${R}/vendor/zip-towns/zipTowns.js`);
  const { ContactFormMapper } = await import(`${R}/modules/mod05-form/formMapper.js`);
  const table = parseZipTowns(ZIP_TOWNS);
  ok('ZIP towns: the bundled table has every US ZIP code with its town and state', table.size > 40000 && JSON.stringify(table.lookup('62701')) === '{"town":"Springfield","state":"IL"}'
    && table.lookup('10001').town === 'New York' && table.lookup('60606-1234').town === 'Chicago' && table.lookup('00000') === null && table.lookup('abc') === null, table.size);
  ok('ZIP towns: the table ships with its BSD licence, is listed in the notices, and is built by a pinned script',
    /BSD License/.test(fsZ.readFileSync(`${R}/vendor/zip-towns/LICENSE-zipcodes.txt`, 'utf8')) && fsZ.readFileSync(`${R}/../THIRD_PARTY_NOTICES.md`, 'utf8').includes('src/vendor/zip-towns/zipTowns.js')
    && /"zipcodes": "8\.0\.0"/.test(fsZ.readFileSync(`${R}/../package.json`, 'utf8')) && fsZ.existsSync(`${R}/../scripts/zip-towns.mjs`));
  ok('ZIP towns: the table is plain data (no imports, network or storage)', !/^import |fetch\(|localStorage|XMLHttpRequest|https?:\/\//m.test(ZIP_TOWNS) && !/^import /m.test(fsZ.readFileSync(`${R}/vendor/zip-towns/zipTowns.js`, 'utf8')));
  ok('ZIP towns: letters apart ignores capitals', townDistance('SPRINGFELD', 'Springfield') === 1 && townDistance('Chicago', 'chicago') === 0);
  const fix = (city, state, zip) => fixTown(table, { city, state, zip });
  ok('ZIP towns: a town a letter off takes the ZIP\'s spelling (two letters for a long name), all caps stays all caps',
    JSON.stringify(fix('Springfeld', 'IL', '62701')) === '{"town":"Springfield","fixed":true}' && fix('Chicaqo', 'IL', '60606').town === 'Chicago'
    && fix('Sprngfeld', 'IL', '62701').town === 'Springfield' && fix('CHICAG', 'IL', '60606').town === 'CHICAGO');
  ok('ZIP towns: a different town (ZIP codes serve several), another state, an unknown ZIP or a right town is left as read',
    !fix('Riverton', 'IL', '62701').fixed && !fix('Springfeld', 'MO', '62701').fixed && !fix('Springfeld', 'IL', '00000').fixed && !fix('Springfield', 'IL', '62701').fixed && !fixTown(null, { city: 'Springfeld', state: 'IL', zip: '62701' }).fixed);
  const fm = new ContactFormMapper();
  const card = 'Dana Whitlock\nOwner\n4120 Lakeshore Road\nSpringfeld, IL 62701\nT 217.555.0142';
  const before = fm.classifyLines(card).find(l => l.role === 'cityStateZip');
  fm.setZipTowns(table);
  const after = fm.classifyLines(card).find(l => l.role === 'cityStateZip');
  ok('ZIP towns: the review box shows the ZIP\'s town and says so; before the table loads the town stays as read',
    before.text === 'Springfeld, IL 62701' && !before.check && after.text === 'Springfield, IL 62701' && /ZIP 62701[\s\S]*Springfield[\s\S]*"Springfeld"/.test(after.check || ''), JSON.stringify([before, after]));
  const filled = fm.buildFields(fm.classifyLines(card));
  ok('ZIP towns: the corrected town fills the City field', filled.fields.city === 'Springfield' && filled.fields.state === 'IL' && filled.fields.zip === '62701', JSON.stringify(filled.fields));
  const whole = fm.classifyLines('Dana Whitlock\n4120 Lakeshore Road, Springfeld, IL 62701').find(l => l.role === 'address');
  ok('ZIP towns: a whole address on one line gets the town fixed and keeps its street', whole && whole.text === '4120 Lakeshore Road, Springfield, IL 62701', JSON.stringify(whole));
  const stray = fm.classifyLines('Dana Whitlock\nOwner\n4120 Lakeshore Road\nT Springfeld, IL 62701').find(l => l.role === 'cityStateZip');
  ok('ZIP towns: a stray letter before the town is dropped first, then the town is fixed', stray && stray.text === 'Springfield, IL 62701' && /"Springfeld"/.test(stray.check || ''), JSON.stringify(stray));
  const mainJs = fsZ.readFileSync(`${R}/main.js`, 'utf8');
  ok('ZIP towns: main.js loads the table from the app\'s own files once the reader is reading, not during its start-up', /import\('\.\/vendor\/zip-towns\/zipTowns\.js'\)/.test(mainJs) && /status === 'reading'\) loadZipTowns\(\)/.test(mainJs) && !/requestIdleCallback\(load/.test(mainJs));
}

// OCR for the Monday testers (raven575's ask, 2026-11-21): faint lines and mapping slips from the lab's card bench. Fictional people.
{
  const fl = await import(`${R}/modules/mod04-ocr/faintLines.js`);
  const { ContactFormMapper, repairCapitalIT, repairWww, escapeRegExp } = await import(`${R}/modules/mod05-form/formMapper.js`);
  ok('escapeRegExp: every pattern character is taken literally, not only dots', ['a.b', 'St. (Main) [x]', 'a+b*c?^$|{2}\\'].every(t => new RegExp(`^${escapeRegExp(t)}$`).test(t))
    && !new RegExp(`^${escapeRegExp('a.c')}$`).test('abc') && !new RegExp(escapeRegExp('(a|b)')).test('a'));
  // A 400 x 200 card at paper 230: a dark line read at y 40-60, a pale line (200) at y 100-120 nobody read, a dark
  // blade of grass from top to bottom at x 5-8, and a dark band (a coloured stripe) at y 160-200.
  const W = 400, H = 200, gray = new Uint8Array(W * H).fill(230);
  const paint = (x0, y0, x1, y1, v, letters = true) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (!letters || (x % 12) < 7) gray[y * W + x] = v; };
  paint(40, 40, 300, 60, 30); paint(40, 100, 220, 120, 200); paint(5, 0, 8, 160, 40, false); paint(0, 160, 400, 200, 60, false); paint(60, 172, 200, 188, 230);
  const bands = fl.findFaintBands(gray, W, H, [{ x0: 40, y0: 40, x1: 300, y1: 60 }], 20);
  ok('faint lines: a pale line no reading covers is found as one band, the read line, a grass blade and a dark stripe are not',
    bands.length === 1 && bands[0].y0 >= 96 && bands[0].y1 <= 124 && bands[0].x0 >= 36 && bands[0].x0 <= 44 && bands[0].x1 >= 210 && bands[0].x1 <= 226, JSON.stringify(bands));
  const tallBox = fl.findFaintBands(gray, W, H, [{ x0: 40, y0: 40, x1: 300, y1: 60 }, { x0: 0, y0: 0, x1: 300, y1: 130 }], 20);
  ok('faint lines: a reading\'s box much taller than a line (a guess over a logo) does not hide a pale line under it', tallBox.length === 1 && tallBox[0].y0 >= 96, JSON.stringify(tallBox));
  ok('faint lines: none without a usual line height, none on a blank card', fl.findFaintBands(gray, W, H, [], 0).length === 0 && fl.findFaintBands(new Uint8Array(W * H).fill(230), W, H, [], 20).length === 0);
  ok('faint lines: the usual line height is the middle height of the sure lines', fl.usualLineHeight([{ bbox: { y0: 0, y1: 20 }, confidence: 90 }, { bbox: { y0: 0, y1: 30 }, confidence: 80 }, { bbox: { y0: 0, y1: 200 }, confidence: 10 }, { bbox: { y0: 0, y1: 24 }, confidence: 70 }]) === 24);
  ok('faint lines: marks at either end of a strip reading are dropped', fl.trimStripText('\\N ck Zafer |') === 'N ck Zafer' && fl.trimStripText(' "Dana Whitlock" ') === 'Dana Whitlock' && fl.trimStripText('| ~') === '');
  ok('"lT" after a small letter is "IT" in web addresses, emails and companies', repairCapitalIT('nzafer@PeakLogiclT.com') === 'nzafer@PeakLogicIT.com' && repairCapitalIT('PeakLogiclT.com/KalamazooMI') === 'PeakLogicIT.com/KalamazooMI'
    && repairCapitalIT('Salt Lake') === 'Salt Lake' && repairCapitalIT('BoltTech') === 'BoltTech' && repairCapitalIT('lT') === 'lT');
  const fm = new ContactFormMapper();
  const lines = (text) => fm.classifyLines(text);
  const role = (ls, r) => (ls.find(l => l.role === r) || {}).text;
  // The card checks itself (raven575, 2026-11-23: an i read as an l in an email domain bounced a tester invite). Made-up card.
  const line = (ls, r) => ls.find(l => l.role === r) || {};
  const lookL = lines('Dana Quill\nOwner\ndquill@peaklogiclt.com\nT 269.555.0140');
  ok('self-check: an l between consonants in an email domain asks "Did you mean an i here?" with the i spelling as a guess, the text kept as read',
    role(lookL, 'email') === 'dquill@peaklogiclt.com' && /^Did you mean an i here\? "peaklogicit\.com"/.test(line(lookL, 'email').check || '') && JSON.stringify(line(lookL, 'email').guesses) === '["dquill@peaklogicit.com"]', JSON.stringify(lookL));
  const lookW = lines('Dana Quill\nW www.peaklogiclt.com/about');
  ok('self-check: the same in a web address', JSON.stringify(line(lookW, 'website').guesses) === '["www.peaklogicit.com/about"]', JSON.stringify(lookW));
  const one = lines('Dana Quill\nhello@tab1e.studio');
  ok('self-check: a 1 between letters asks whether it is an i or an l', /^Is the 1 here a letter\? "tabie\.studio" or "table\.studio"/.test(line(one, 'email').check || '') && JSON.stringify(line(one, 'email').guesses) === '["hello@tabie.studio","hello@table.studio"]', JSON.stringify(one));
  ok('self-check: ordinary domains are not asked about (worldwide, carlsberg, "ltd", settlement, a capital-IT repair)',
    ['sam@worldwide.com', 'sam@carlsberg.com', 'sam@acmeltd.com', 'sam@settlement.com', 'sam@acme.com'].every(e => !line(lines(`Sam Lee\n${e}`), 'email').check)
    && !line(lines('jdoe@PeakLogiclT.com\nW PeakLogiclT.com'), 'email').check);
  const differ = lines('Dana Quill\ndquill@brightfern.com\nwww.northwindtrails.com');
  ok('self-check: an email domain that is not the card\'s web address is asked about, with the web address\'s domain as a guess',
    /^The email ends in brightfern\.com but the web address is northwindtrails\.com\./.test(line(differ, 'email').check || '') && JSON.stringify(line(differ, 'email').guesses) === '["dquill@northwindtrails.com"]', JSON.stringify(differ));
  ok('self-check: personal mail, the same domain, a mail subdomain and a near miss (fixed from the web address) are not asked about',
    ['dquill@gmail.com\nwww.brightfern.com', 'dquill@brightfern.com\nbrightfern.com', 'dquill@mail.brightfern.com\nbrightfern.com', 'dquill@brightfem.com\nbrightfern.com'].every(t => !line(lines(`Dana Quill\n${t}`), 'email').check));
  const co = lines('Dana Quill\nNorthwind Trials\nwww.northwindtrails.com');
  ok('self-check: a company name a letter or two off the web address is asked about; a matching or far-off one is not',
    /^The company name is close to the card's web address \(northwindtrails\)/.test(line(co, 'organization').check || '')
    && !line(lines('Dana Quill\nNorthwind Trails\nwww.northwindtrails.com'), 'organization').check
    && line(lines('Dana Quill\nNorthwind Trails\nwww.northwindtrails.com'), 'organization').text === 'Northwind Trails', JSON.stringify(co));
  // Font bench quick fixes (2026-11-24), all made-up cards.
  const ww = lines('Rowan Pike\nPike Harbor Supply\nrpike@pikeharbor.com\nw.pikeharbor.com');
  ok('font fix: "w." in front of a web address is "www.", and the email does not take the slip', role(ww, 'website') === 'www.pikeharbor.com' && role(ww, 'email') === 'rpike@pikeharbor.com', JSON.stringify(ww));
  ok('font fix: "ww." and "wow." are "www." too; a plain two-part domain is left alone', repairWww('ww.pikeharbor.com') === 'www.pikeharbor.com' && repairWww('wow.pikeharbor.com') === 'www.pikeharbor.com' && repairWww('w.co') === 'w.co' && repairWww('wade.pikeharbor.com') === 'wade.pikeharbor.com');
  const runA = lines('Rowan Pike\nrowanapikeharbor.com\npikeharbor.com');
  ok('font fix: an email with its @ read as "a" is an email, asked about, the web address kept', role(runA, 'email') === 'rowan@pikeharbor.com' && /@ read as a letter/.test(line(runA, 'email').check || '') && JSON.stringify(line(runA, 'email').guesses) === '["rowan@pikeharbor.com"]' && role(runA, 'website') === 'pikeharbor.com', JSON.stringify(runA));
  const runAn = fm.buildFields(lines('Rowan Pike\nrpikeanpikeharbor.com\nwww.pikeharbor.com')).fields;
  ok('font fix: "an" for the @ fills the email and one web address', runAn.emails[0]?.value === 'rpike@pikeharbor.com' && runAn.websites.length === 1 && runAn.websites[0].value === 'www.pikeharbor.com', JSON.stringify(runAn));
  ok('font fix: a card with an email, or two different web addresses, is not changed',
    !lines('Rowan Pike\nrpike@pikeharbor.com\nshoppikeharbor.com\npikeharbor.com').some(l => /read as a letter/.test(l.check || ''))
    && lines('Rowan Pike\nnorthwind.com\npikeharbor.com').every(l => l.role !== 'email'));
  const csz = (t) => fm.buildFields(lines(`Rowan Pike\n12 Dock Street\n${t}`)).fields;
  ok('font fix: a ZIP with no space after the state, and an O read for a zero, are read', ['IL62701', 'ME o4101'].every((z, i) => { const f = csz(`Springfield, ${z}`); return f.city === 'Springfield' && f.state === ['IL', 'ME'][i] && f.zip === ['62701', '04101'][i]; }), JSON.stringify(csz('Springfield, IL62701')));
  const split = fm.buildFields(lines('Rowan Pike\n12 Dock Street\nSpringfield,\nIL 62701')).fields;
  ok('font fix: a town split from its state and ZIP is joined back', split.city === 'Springfield' && split.state === 'IL' && split.zip === '62701' && split.street === '12 Dock Street', JSON.stringify(split));
  ok('font fix: a name line above "IL 62701" is not joined (no comma)', fm.buildFields(lines('Rowan Pike\nIL 62701')).fields.city !== 'Rowan Pike');
  // Play 695 run (2026-11-24), made-up cards: label words on their own lines, and a low-confidence read.
  const lone = fm.classifyLines([{ text: 'Rowan Pike', icon: null }, { text: 'MAIN', icon: null }, { text: 'MOBILE', icon: null }, { text: 'EMAIL', icon: null },
    { text: '(269) 555-0140', icon: 'fax' }, { text: '(269) 555-0177', icon: null }, { text: 'rpike@pikeharbor.com', icon: null }]);
  ok('695: lone label lines give their labels to the phones in order, over a wrong Fax icon, and are dropped',
    role(lone, 'phoneWork') === '(269) 555-0140' && role(lone, 'phoneMobile') === '(269) 555-0177' && !lone.some(l => /^(MAIN|MOBILE|EMAIL)$/.test(l.text)) && !lone.some(l => l.role === 'phoneFax'), JSON.stringify(lone));
  const ownLabel = fm.classifyLines('Rowan Pike\nMOBILE\nF (269) 555-0140\n(269) 555-0177');
  ok('695: a phone line with its own written label keeps it; the lone label goes to the next unlabelled one',
    role(ownLabel, 'phoneFax') === '(269) 555-0140' && role(ownLabel, 'phoneMobile') === '(269) 555-0177', JSON.stringify(ownLabel));
  const low = fm.classifyLines(['Rowan Pike', 'Harbor Master', '(269) 555-0140', 'rpike@pikeharbor.com', 'www.pikeharbor.com', '12 Dock Street', 'Portage, MI 49024'].map(text => ({ text, icon: null, lowConfidence: true })));
  ok('695: on an unsure photo, lines proven by their shape (phone, email, web, City/State/ZIP) are not flagged; the others are',
    ['phoneWork', 'phone', 'email', 'website', 'cityStateZip'].every(r => !low.some(l => l.role === r && l.check)) && line(low, 'street').check && low.find(l => l.text === 'Rowan Pike').check, JSON.stringify(low.map(l => [l.role, !!l.check])));
  const lowUnsure = fm.classifyLines([{ text: 'rpike@pikeharbor.com', icon: null, lowConfidence: true, unsure: [{ at: 2 }] }]);
  ok('695: a proven line with unsure letters is still flagged', !!line(lowUnsure, 'email').check, JSON.stringify(lowUnsure));
  const peak = lines('Owner & Ceneral Manager\n7950 Lakeview Road\nPortage, MI 49024\nE jdoe@PeakLogiclT.com\nT 269.555.0140\nW PeakLogiclT.com/KalamazooMI');
  ok('mapping: "Ceneral" is General in a title; "lT" is "IT" in the email and web address', role(peak, 'jobTitle') === 'Owner & General Manager' && role(peak, 'email') === 'jdoe@PeakLogicIT.com' && role(peak, 'website') === 'PeakLogicIT.com/KalamazooMI', JSON.stringify(peak));
  const advisor = lines('Technology\nAdvisor\nOwner & General Manager\n7950 Lakeview Road\nPortage, MI 49024\nT 269.555.0140');
  ok('mapping: with no name to sit next to, a title of two title words beats a slogan\'s last word', role(advisor, 'jobTitle') === 'Owner & General Manager', JSON.stringify(advisor));
  const media = fm.buildFields(lines('Aisha Bello\nDesert Bloom Media\n(520) 555-0129\nabello@desertbloom.media\ndesertbloom.media')).fields;
  ok('mapping: newer web endings (.media, .photo, .studio) are web addresses', media.websites.length === 1 && media.websites[0].value === 'desertbloom.media'
    && fm.buildFields(lines('Lucas Moreau\nlucasmoreau.photo')).fields.websites.length === 1, JSON.stringify(media.websites));
  const photo = fm.buildFields(lines('Lucas Moreau Photo\nLucas Moreau\nPhotographer\n(269) 555-0117\nhello@lucasmoreau.photo')).fields;
  const pale = fm.classifyLines([{ text: 'Nick Zarter', unsure: ['Nick', 'Zarter'] }, { text: 'Owner' }, { text: 'nzafer@peaklogic.com' }, { text: 'T 269.555.0140' }]);
  ok('mapping: an unsure surname two letters off the email user name takes its spelling; a sure, right, cut-short or far-off one is left', role(pale, 'name') === 'Nick Zafer'
    && role(fm.classifyLines('Dana Whitlock\ndwhitlock@x.com'), 'name') === 'Dana Whitlock' && role(fm.classifyLines('Dana Whitlock\ninfo@brightfern.com'), 'name') === 'Dana Whitlock'
    && role(fm.classifyLines([{ text: 'Sam Feld', unsure: ['Feld'] }, { text: 'sfield@x.com' }]), 'name') === 'Sam Feld'
    && role(fm.classifyLines([{ text: 'Grace Holloway', unsure: ['Holloway'] }, { text: 'ghollow@x.com' }]), 'name') === 'Grace Holloway'
    && role(fm.classifyLines('Nick Zarter\nnzafer@x.com'), 'name') === 'Nick Zarter', JSON.stringify(pale));
  const bracket = fm.classifyLines('Sam Feld\nsam(@feldhardware.com\nfeldhardware.com');
  ok('mapping: a bracket or bar read against the @ is dropped and the line is the email', role(bracket, 'email') === 'sam@feldhardware.com'
    && fm.buildFields(fm.classifyLines('Jo Doe\njo@|example.com')).fields.emails[0].value === 'jo@example.com', JSON.stringify(bracket));
  ok('mapping: "Lucas Moreau Photo" over "Lucas Moreau" is the company, the shorter line the name', photo.firstName === 'Lucas' && photo.lastName === 'Moreau' && photo.organization === 'Lucas Moreau Photo', JSON.stringify(photo));
}

// OCR review steps: classifyLines (roles) + buildFields (fields from roles)
{
  const { ContactFormMapper, LINE_ROLES, LOW_CONFIDENCE_NOTE } = await import(`${R}/modules/mod05-form/formMapper.js`);
  const fm = new ContactFormMapper();
  const text = 'ya O/\nYour Technology Partner\nDana Whitlock\nOwner & General Manager\n4120 Lakeshore Road, Suite 210\nSpringfield, MI 49011\nE dwhitlock@BrightPathIT.com\nT 616.555.0142\nM 616.555.0187\nW BrightPathIT.com/Holland';
  const lines = fm.classifyLines(text);
  ok('classifyLines gives one role per line, scraps left out ("ya O/": 3 letters on Ignore)', lines.length === 9 && lines.every(l => LINE_ROLES.some(([r]) => r === l.role)), JSON.stringify(lines));
  ok('classifyLines roles for a labelled card', JSON.stringify(lines.map(l => l.role)) === JSON.stringify(['notes', 'name', 'jobTitle', 'street', 'cityStateZip', 'email', 'phoneWork', 'phoneMobile', 'website']), lines.map(l => l.role).join());
  // A real phone photo's misreads (fictional details): "I" read as "\" in the domain, the "/" of the web path read as a
  // space, lowercase "w" label, slogan with a company word ("Technology") and no readable company name (logo only).
  const slips = fm.classifyLines('2OO brightpathlogo\nYour Technology Partner\nDana Whitlock\nOwner & General Manager\n4120 Lakeshore Road, Suite 210\nSpringfield, MI 49011\nE dwhitlock@BrightPath\\T.com\nT 616.555.0142\nM 616.555.0187\nw BrightPath\\T.com Holland');
  ok('misread card: roles (slogan to Notes, email and website found, phone types in the picker)', JSON.stringify(slips.map(l => l.role)) === JSON.stringify(['ignore', 'notes', 'name', 'jobTitle', 'street', 'cityStateZip', 'email', 'phoneWork', 'phoneMobile', 'website']), slips.map(l => l.role).join());
  ok('misread card: review shows the repaired email and web address, without labels', slips[6].text === 'dwhitlock@BrightPathIT.com' && slips[9].text === 'BrightPathIT.com/Holland', slips[6].text + ' | ' + slips[9].text);
  ok('misread card: review shows phone numbers without their T / M labels', slips[7].text === '616.555.0142' && slips[8].text === '616.555.0187', slips[7].text + ' | ' + slips[8].text);
  ok('review keeps the labels of a line with several numbers', fm.classifyLines('T 312.555.1111  M 312.555.2222')[0].text === 'T 312.555.1111 M 312.555.2222');
  // The tester's card: the email domain misread by one letter, the web address read correctly.
  const quill = fm.classifyLines('Dana Quill\nOwner & General Manager\nE dquill@PeaklLogiciT.com\nT 616.555.0140\nw PeakLogicIT.com/KalamazooMI');
  ok('email domain one OCR slip from the web address takes its spelling (review and fields)', quill[2].text === 'dquill@PeakLogicIT.com' && fm.buildFields(quill).fields.emails[0].value === 'dquill@PeakLogicIT.com', quill[2].text);
  ok('a different email domain is left alone', fm.parseOCRText('Jo Smith\njo@acme.co\nacme.com').emails[0].value === 'jo@acme.co' && fm.parseOCRText('Jo Smith\njo@brightpath.com\nnorthwind.com').emails[0].value === 'jo@brightpath.com' && fm.parseOCRText('Jo Smith\njo@gmail.com\ngmail.co').emails[0].value === 'jo@gmail.com');
  // The same card as the OCR reads its photo: capital I and lowercase l are the same bar in its font, so the OCR's
  // second guesses (MOD04 alts) and the card's state settle them.
  const scanned = [
    { text: 'Portage, Ml 49024', alts: [{ at: 10, chars: ['l', '|', 'I', '\\', 'i'] }] },
    { text: 'Dana Quill', alts: [] },
    { text: 'E dquill@PeaklLogic\\T.com', alts: [{ at: 13, chars: ['l', 'L'] }, { at: 14, chars: ['L', 'l'] }] },
    { text: 'w PeakLogiciT.com/Kalamazoom\\', alts: [{ at: 11, chars: ['i', 'I', '!', '|'] }, { at: 27, chars: ['m', 'M'] }, { at: 28, chars: ['\\', 'y', 'l'] }] }
  ];
  const scannedFields = fm.buildFields(fm.classifyLines(scanned)).fields;
  ok('second guesses: PeakLogiciT read with "I" as runner-up becomes PeakLogicIT (company, email, web)', scannedFields.organization === 'PeakLogicIT' && scannedFields.emails[0].value === 'dquill@PeakLogicIT.com' && scannedFields.websites[0].value === 'PeakLogicIT.com/KalamazooMI', JSON.stringify([scannedFields.organization, scannedFields.emails, scannedFields.websites]));
  const noGuesses = fm.buildFields(fm.classifyLines(scanned.map(l => ({ text: l.text })))).fields;
  ok('without second guesses the OCR pick stands (PeakLogiciT)', noGuesses.organization === 'PeakLogiciT', noGuesses.organization);
  ok('second guesses change only web and email addresses', fm.classifyLines([{ text: 'Owner of iTunes Store', alts: [{ at: 9, chars: ['i', 'I'] }] }])[0].text === 'Owner of iTunes Store');
  ok('a second guess without "I" changes nothing', fm.classifyLines([{ text: 'w shopiT.com', alts: [{ at: 6, chars: ['i', 'l'] }] }])[0].text === 'shopiT.com');
  const pathState = (site, place) => fm.buildFields(fm.classifyLines(`Jo Smith\nw ${site}\n${place}`)).fields.websites[0].value;
  ok('a web path ends in the card\'s state code only when its I was read as a bar', pathState('acme.com/Detroitm\\', 'Detroit, MI 48201') === 'acme.com/DetroitMI' && pathState('acme.com/Detroitm\\', 'Austin, TX 73301') === 'acme.com/Detroitm' && pathState('acme.com/email', 'Chicago, IL 60601') === 'acme.com/email', [pathState('acme.com/Detroitm\\', 'Detroit, MI 48201'), pathState('acme.com/Detroitm\\', 'Austin, TX 73301')].join(' | '));
  // Camera reads of the PeakLogic card (2026-10-16): slash read as a bar, email capitals, title vowels, ZIP vs state
  const camera = fm.classifyLines([{ text: 'Dana Quill' }, { text: 'Owner & Ganaral Manager' }, { text: '1200 Maplebridge Road, Suite 405' },
    { text: 'Portage, Mi 42024' }, { text: 'E dquill@PeaklogicIT.com' }, { text: 'W PeakLogicIT.comIKalamazohhy', unsure: ['PeakLogicIT.comIKalamazohhy'] }]);
  const cameraText = (role) => (camera.find(l => l.role === role) || {}).text;
  ok('a "/" read as a bar after the web ending is a "/" again', cameraText('website') === 'PeakLogicIT.com/Kalamazohhy' && fm.classifyLines('w acme.comlDetroit')[0].text === 'acme.com/Detroit' && fm.classifyLines('w acme.com/Detroit')[0].text === 'acme.com/Detroit', cameraText('website'));
  ok('a bar before a lowercase word is left alone', fm.classifyLines('w acme.comIdetroit')[0].text !== 'acme.com/detroit');
  ok('email domain that differs only in capitals takes the web address spelling', cameraText('email') === 'dquill@PeakLogicIT.com' && fm.parseOCRText('Jo Smith\njo@Acme.com\nacme.com').emails[0].value === 'jo@Acme.com' && fm.buildFields([{ text: 'jo@acmetools.com', role: 'email' }, { text: 'AcmeTools.com', role: 'website' }]).fields.emails[0].value === 'jo@acmetools.com', cameraText('email'));
  const titleOf = (t) => fm.classifyLines(`Jo Smith\n${t}`)[1].text;
  ok('job-title vowels read wrong are repaired (Ganaral -> General)', cameraText('jobTitle') === 'Owner & General Manager' && titleOf('SALES DIRACTOR') === 'SALES DIRECTOR', cameraText('jobTitle'));
  ok('a job-title word missing one letter is repaired (Manger -> Manager)', titleOf('Sales Manger') === 'Sales Manager', titleOf('Sales Manger'));
  ok('other title words are left alone (Waiter, Painter, Owners)', titleOf('Head Waiter & Painter Manager') === 'Head Waiter & Painter Manager' && titleOf('Owners Manager') === 'Owners Manager', titleOf('Head Waiter & Painter Manager'));
  ok('filled values are what the review box shows', JSON.stringify(fm.buildFields(camera).fields.websites) === JSON.stringify([{ type: 'work', value: 'PeakLogicIT.com/Kalamazohhy' }]) && fm.buildFields(camera).fields.jobTitle === 'Owner & General Manager');
  const zipCheck = (place) => fm.classifyLines(`Jo Smith\n12 Main Street\n${place}`).find(l => l.role === 'cityStateZip').check;
  ok('a ZIP code the state does not use is flagged for checking, not changed', camera.find(l => l.role === 'cityStateZip').check === '42024 is not a Michigan ZIP code. Please check it.' && fm.buildFields(camera).fields.zip === '42024', JSON.stringify(camera.find(l => l.role === 'cityStateZip')));
  ok('a ZIP code that fits its state is not flagged', zipCheck('Portage, MI 49024') === undefined && zipCheck('Boston, MA 02108') === undefined && zipCheck('Austin, TX 73301') === undefined, zipCheck('Boston, MA 02108'));
  ok('a line with words the reader was unsure of is flagged for checking', camera.find(l => l.role === 'website').check === 'The reader was not sure of some letters here. Please check them.');
  {
    // A reading the reader was unsure of as a whole (MOD04 lowConfidence): lines are flagged, except a whole phone
    // number, an email or web address, or a fitting City/State/ZIP that the reader was sure of (raven575, Play 695 run)
    const low = fm.classifyLines([{ text: 'Jo Smith', lowConfidence: true }, { text: 'T 616.555.0140', lowConfidence: true }, { text: 'jo@acme.com', lowConfidence: true }, { text: '12 Main Street', lowConfidence: true }, { text: 'Portage, MI 42024', lowConfidence: true }]);
    ok('a low-confidence reading flags name and street; a whole phone number and an email stay unflagged (the website offered from the email is the 6th line)', low.length === 6 && low[5].role === 'website' && ['name', 'street'].every(r => low.find(l => l.role === r).check === LOW_CONFIDENCE_NOTE) && ['phoneWork', 'email'].every(r => !low.find(l => l.role === r).check), JSON.stringify(low));
    ok('a wrong ZIP code keeps its own, more exact note', low.find(l => l.role === 'cityStateZip').check === '42024 is not a Michigan ZIP code. Please check it.', JSON.stringify(low));
    ok('lines of a sure reading get no low-confidence note', fm.classifyLines([{ text: 'Jo Smith' }, { text: 'T 616.555.0140' }]).every(l => !('check' in l)));
  }
  ok('unsure phone numbers and ignored lines are not flagged', fm.classifyLines([{ text: 'Jo Smith' }, { text: 'T 616.555.0140', unsure: ['616.555.0140'] }, { text: 'ya O/', unsure: ['ya'] }]).every(l => !('check' in l)));
  ok('a short domain is not matched (too easy to confuse)', fm.parseOCRText('Jo Smith\njo@abd.com\nabc.com').emails[0].value === 'jo@abd.com');
  // The PeakLogic card read from a phone screenshot on the iPad (video review 2026-10-17, finding 53 and 56): the slogan
  // was ignored, the street carried the T of the phone line, and the web path came apart from its domain.
  const shot = fm.classifyLines('N20 weersooen\nYour Technology Advisor\nDana Quill\nOwner & General Manager\nT 1200 Maplebridge Road, Suite 405\nPortage, MI 49024\nE dquill@PeakLogicIT.com\nT 616.555.0140\nM 616.555.0143\nW PeakLogicIT.com KalamazooMl\\');
  const shotFields = fm.buildFields(shot).fields;
  ok('screenshot read: slogan goes to Notes, logo noise stays ignored', shot[0].role === 'ignore' && shot[1].role === 'notes' && shotFields.notes === 'Your Technology Advisor', JSON.stringify(shot.slice(0, 2)));
  ok('screenshot read: a stray label letter in front of the street is dropped', shot[4].role === 'street' && shot[4].text === '1200 Maplebridge Road, Suite 405' && shotFields.street === '1200 Maplebridge Road' && shotFields.unitNumber === '405', JSON.stringify(shot[4]));
  ok('a stray letter before a phone number is still that phone\'s label', fm.classifyLines('Jo Smith\nT 616.555.0140')[1].role === 'phoneWork');
  const site = (t, place = 'Portage, MI 49024') => fm.classifyLines(`Jo Smith\n${place}\n${t}`).find(l => l.role === 'website').text;
  ok('screenshot read: the web path split off its domain is joined back and ends in the state code', shot[9].text === 'PeakLogicIT.com/KalamazooMI' && site('W PeakLogicIT.com/ Kalamazoo') === 'PeakLogicIT.com/Kalamazoo' && site('W PeakLogicIT.com /Kalamazoo') === 'PeakLogicIT.com/Kalamazoo' && site('W PeakLogicIT.com KalamazooM\\ |') === 'PeakLogicIT.com/KalamazooMI', [shot[9].text, site('W PeakLogicIT.com KalamazooM\\ |')].join(' | '));
  // Play build 562 phone run (2026-11-23, made-up details): the address came out as four lines, all on Ignore, and the
  // web path lost its I because no state was found; scraps from the wood table were listed too
  const split = fm.classifyLines('xx\nDana Quill\nOwner & General Manager\nP 1200 Maplebrid\nge Road, Suite 405\nPortage, MI 490\n24\nE dquill@PeakLogicIT.com\nT 616.555.0140\nJ y\nW PeakLogicIT.com/KalamazooM\\\n3');
  const splitFields = fm.buildFields(split).fields;
  ok('split address: the street cut inside a word and the ZIP split after the state are joined back and filled',
    split.map(l => l.role).join() === 'name,jobTitle,street,cityStateZip,email,phoneWork,website' && splitFields.street === '1200 Maplebridge Road' && splitFields.city === 'Portage' && splitFields.state === 'MI' && splitFields.zip === '49024',
    JSON.stringify([split.map(l => l.role + ':' + l.text), splitFields.street, splitFields.zip]));
  ok('split address: once the state is found the web path ends in it again', splitFields.websites[0].value === 'PeakLogicIT.com/KalamazooMI', JSON.stringify(splitFields.websites));
  ok('split lines are joined only when they fit: 5 ZIP digits, a street word after a cut word',
    fm.classifyLines('Portage, MI 490\n2400').map(l => l.text).join('|') === 'Portage, MI 490|2400'
    && fm.classifyLines('1200 Maplebridge\nOwner').map(l => l.text).join('|') === '1200 Maplebridge|Owner'
    && fm.classifyLines('Dana Quill\nge Road').length === 2,
    JSON.stringify(fm.classifyLines('Portage, MI 490\n2400').map(l => l.text)));
  ok('split lines: a second part that carries second guesses is still joined', fm.classifyLines([{ text: '1200 Maplebrid' }, { text: 'ge Road', alts: [{ at: 3, chars: ['R', 'P'] }] }])[0].text === '1200 Maplebridge Road');
  ok('a lowercase l ends in the state code only after a capital or before a bar', site('W acme.com/KalamazooMl') === 'acme.com/KalamazooMI' && site('W acme.com/email') === 'acme.com/email' && site('W acme.com/Chicagoil', 'Chicago, IL 60601') === 'acme.com/Chicagoil', site('W acme.com/email'));
  const web = t => fm.parseOCRText(t).websites.map(w => w.value).join();
  ok('a web path read with a space inside keeps its end (bench run 2026-10-18)', web('Dana Quill\nW PeakLogicIT.com/Kalamazoo MI\nPortage, MI 49024') === 'PeakLogicIT.com/KalamazooMI' && web('Jo\nW PeakLogicIT.com/Kalamazoo Ml\nPortage, MI 49024') === 'PeakLogicIT.com/KalamazooMI' && web('Jo Smith\nnorthwind.com/Seattle WA') === 'northwind.com/SeattleWA' && web('Jo Smith\nW northwind.com/Seattle WA') === 'northwind.com/SeattleWA', [web('Dana Quill\nW PeakLogicIT.com/Kalamazoo MI\nPortage, MI 49024'), web('Jo Smith\nnorthwind.com/Seattle WA')].join(' | '));
  ok('words after an unlabelled web path that are not a state code stay out of it', web('Jo Smith\nacme.com/jobs Apply today') === 'acme.com/jobs' && web('Jo Smith\nacme.com/jobs Now') === 'acme.com/jobs', web('Jo Smith\nacme.com/jobs Apply today'));
  const doubled = fm.parseOCRText('Jo Smith\n12 Main Street\nPortage, M\\| 49024');
  ok('a state code whose I was read as two bars ("M\\|") is still MI', doubled.city === 'Portage' && doubled.state === 'MI' && doubled.zip === '49024' && fm.parseOCRText('Jo Smith\n12 Main Street\nChicago, IL 60606').state === 'IL', JSON.stringify([doubled.city, doubled.state, doubled.zip]));
  ok('two words after a domain are not joined as its path', site('W acme.com Detroit office') === 'acme.com', site('W acme.com Detroit office'));
  const tag = (t) => fm.classifyLines(`Jo Smith\n${t}\njo@acme.com`)[1].role;
  ok('a phrase in quotes goes to Notes; a lone word, a company or a title does not', tag('"Built to last"') === 'notes' && tag('Serving Kalamazoo since 1999') === 'notes' && tag('"Acme"') !== 'notes' && tag('Acme Tools LLC') === 'organization' && tag('Sales Manager') === 'jobTitle', [tag('"Built to last"'), tag('"Acme"'), tag('Acme Tools LLC')].join());
  ok('review text, read again as plain lines, fills the same fields', JSON.stringify(fm.buildFields(slips).fields) === JSON.stringify(fm.parseOCRText(slips.map(l => l.text).join('\n'))));
  const slipFields = fm.buildFields(slips);
  ok('misread card: email, website path and company (case from the domain) repaired', slipFields.fields.emails[0].value === 'dwhitlock@BrightPathIT.com' && slipFields.fields.websites[0].value === 'BrightPathIT.com/Holland' && slipFields.fields.organization === 'BrightPathIT' && slipFields.derived.organization === 'web address', JSON.stringify([slipFields.fields.emails, slipFields.fields.websites, slipFields.fields.organization]));
  const typedPhone = (type) => (slipFields.fields.phones.find(e => e.type === type) || {}).value;
  ok('misread card: T is Work, M is Mobile', typedPhone('work') === '+1 (616) 555-0142' && typedPhone('mobile') === '+1 (616) 555-0187');
  const unlabelledWeb = fm.classifyLines('Dana Whitlock\nbrightpathit.com Holland');
  ok('a word after a domain is only joined as a path on a labelled web line', fm.buildFields(unlabelledWeb).fields.websites[0].value === 'brightpathit.com', JSON.stringify(fm.buildFields(unlabelledWeb).fields.websites));
  ok('a "The ..." company name is still allowed', fm.buildFields(fm.classifyLines('The Home Depot\nDana Whitlock\nStore Manager\ndana@homedepot.com')).fields.organization === 'The Home Depot');
  const built = fm.buildFields(lines);
  ok('buildFields equals parseOCRText', JSON.stringify(built.fields) === JSON.stringify(fm.parseOCRText(text)));
  ok('company derived from the web address is marked as derived', built.fields.organization === 'BrightPathIT' && built.derived.organization === 'web address', JSON.stringify(built.derived));
  const asCompany = lines.map(l => l.text === 'Your Technology Partner' ? { ...l, role: 'organization' } : l);
  const overridden = fm.buildFields(asCompany);
  ok('choosing a line as Company overrides the derived company', overridden.fields.organization === 'Your Technology Partner' && !overridden.derived.organization);
  const edited = fm.buildFields(lines.map(l => l.role === 'email' ? { ...l, text: 'E dana@brightpathit.com' } : l));
  ok('edited line text is used', edited.fields.emails[0].value === 'dana@brightpathit.com', JSON.stringify(edited.fields.emails));
  const swapped = fm.buildFields(lines.map(l => l.role === 'phoneMobile' ? { ...l, role: 'phoneWork' } : l.role === 'phoneWork' ? { ...l, role: 'phoneMobile' } : l));
  const ph = (type) => (swapped.fields.phones.find(p => p.type === type) || {}).value;
  ok('explicit Work/Mobile phone roles win over labels', ph('work') === '+1 (616) 555-0187' && ph('mobile') === '+1 (616) 555-0142', JSON.stringify(swapped.fields.phones));
  const noted = fm.buildFields([{ text: 'Call after 3pm', role: 'notes' }, { text: 'Gate code 42', role: 'notes' }, { text: 'junk', role: 'ignore' }]);
  ok('notes lines are kept in order; ignored lines are dropped', noted.fields.notes === 'Call after 3pm\nGate code 42' && !Object.values(noted.fields).includes('junk'));
  const whole = fm.buildFields([{ text: '88 Elm Avenue, Burlington, VT 05401', role: 'address' }]);
  ok('Whole address role splits street and City/State/ZIP', whole.fields.street === '88 Elm Avenue' && whole.fields.city === 'Burlington' && whole.fields.zip === '05401');
  ok('no name line means no invented name', fm.parseOCRText('+1 (555) 201-3344').firstName === '');

  // Video review 2026-10-17 (#53, #54, #94): the PeakLogic card as the iPad read it, and other card shapes
  const ipad = fm.classifyLines('N20 weersooen\nYour Technology Advisor\nDana Quill\nOwner & General Manager\nT 1200 Maplebridge Road, Suite 405\nPortage, MI 49024\ndquill@PeakLogicIT.com\n616.555.0140\n616.555.0143\nPeakLogicIT.com');
  ok('MOD05 #54: a street with a stray letter in front ("T 7950 ...") is the street, shown and filled without the letter', ipad[4].role === 'street' && ipad[4].text === '1200 Maplebridge Road, Suite 405'
    && fm.buildFields(ipad).fields.street === '1200 Maplebridge Road' && fm.buildFields(ipad).fields.unitNumber === '405', JSON.stringify(ipad[4]));
  ok('MOD05 #54: chosen by hand as Street, the stray letter is still dropped; a one-line address too', fm.buildFields([{ text: 'T 1200 Maplebridge Road', role: 'street' }]).fields.street === '1200 Maplebridge Road'
    && fm.parseOCRText('Jo Smith\nT 12 Main Street, Springfield, IL 62701').street === '12 Main Street');
  ok('MOD05 #54: a labelled phone number is never taken as a street', fm.classifyLines('Jo Smith\nT 616.555.0140\nPortage, MI 49024')[1].role === 'phoneWork');
  ok('MOD05 #53: the slogan goes to Notes, logo debris stays Ignore', ipad[1].role === 'notes' && ipad[0].role === 'ignore' && fm.buildFields(ipad).fields.notes === 'Your Technology Advisor');
  // raven575's first phone run of 0.8 (2026-11-03), made-up card: the reader slipped on the slogan's "Your" ("Yur"), so it
  // passed for a title and beat "Technician" under the name, which was left on Ignore.
  const slip = fm.classifyLines('Yur Trusted Advisor\nJordan Example\nTechnician\n100 Sample Road, Suite 12\nSpringfield, OH 45501\nE jexample@example.com\nT 555.010.0199');
  ok('MOD05 0.8 run: the title under the name is the job title, not a slogan above it', slip[2].role === 'jobTitle' && slip[0].role !== 'jobTitle', JSON.stringify(slip.slice(0, 3)));
  ok('MOD05 0.8 run: a slogan whose "Your" was misread goes to Notes, spelled "Your" again', slip[0].role === 'notes' && slip[0].text === 'Your Trusted Advisor' && fm.buildFields(slip).fields.notes === 'Your Trusted Advisor', JSON.stringify(slip[0]));
  ok('MOD05 0.8 run: a title above the name still wins when nothing is under it', fm.classifyLines('Technician\nJordan Example\nE jexample@example.com')[0].role === 'jobTitle');
  const quoted = fm.classifyLines('"Your Technology Advisor"\nDana Quill\nOwner & General Manager');
  ok('MOD05 #53: a quoted phrase is never a job title or company: it goes to Notes', quoted[0].role === 'notes' && quoted[2].role === 'jobTitle', JSON.stringify(quoted));
  const occasion = fm.classifyLines('20th Anniversary\nJo Smith\nSince 1998');
  ok('MOD05 #53: "20th Anniversary" and "Since 1998" go to Notes, not Company', occasion[0].role === 'notes' && occasion[2].role === 'notes' && fm.buildFields(occasion).fields.organization === '', JSON.stringify(occasion));
  ok('MOD05: a "The ..." company name is still the company, not a slogan', fm.classifyLines('The Home Depot\nDana Whitlock\nStore Manager\ndana@homedepot.com')[0].role === 'organization');
  const caps = fm.parseOCRText('JOHN O\'BRIEN\nSALES DIRECTOR\nACME TOOLS INC\njohn@acmetools.com');
  ok('MOD05 #94: a name in capitals is found and filled in name case', caps.firstName === 'John' && caps.lastName === "O'Brien" && caps.jobTitle === 'SALES DIRECTOR' && caps.organization === 'ACME TOOLS INC', JSON.stringify(caps));
  ok('MOD05 #94: a printed "Jane Doe" still beats a line in capitals', fm.parseOCRText('ACME TOOLS\nJane Doe').firstName === 'Jane');
  const cruz = fm.parseOCRText('Maria de la Cruz\nOwner');
  ok('MOD05 #94: family-name particles (de la, van der) stay with the family name', cruz.firstName === 'Maria' && cruz.lastName === 'de la Cruz' && fm.parseOCRText('Jan van der Berg\nOwner').lastName === 'van der Berg', JSON.stringify(cruz));
  const intlPhones = fm.parseOCRText('Jo Smith\nTel +44 20 7946 0958\nM +49 30 1234567\n+1 312 555 0147').phones;
  ok('MOD05 #94: numbers with a country code outside the US are found and typed by their label (an unlabelled US number after work and mobile is Other)', JSON.stringify(intlPhones) === JSON.stringify([{ type: 'work', value: '+44 20 7946 0958' }, { type: 'mobile', value: '+49 30 1234567' }, { type: 'other', value: '+1 (312) 555-0147' }]), JSON.stringify(intlPhones));
  ok('MOD05 #94: a ZIP code or a short number is not an international phone', fm.parseOCRText('Jo Smith\nRoom +12').phones.length === 0 && fm.parseOCRText('Jo Smith\nSpringfield, IL 62701').phones.length === 0);

  // Video review #71: phone styles for US and Canadian numbers (memory only)
  const { PHONE_FORMATS, DEFAULT_PHONE_STYLE } = await import(`${R}/modules/mod05-form/formMapper.js`);
  const styled = new ContactFormMapper();
  const fmt = (style, n = '616.555.0140') => { styled.phoneStyle = style; return styled.formatPhone(n, 'US'); };
  ok('MOD05 #71: the three styles raven575 named, with and without +1', PHONE_FORMATS.map(([k]) => k).join() === 'paren,dots,digits'
    && fmt({ format: 'paren', countryCode: true }) === '+1 (616) 555-0140' && fmt({ format: 'paren', countryCode: false }) === '(616) 555-0140'
    && fmt({ format: 'dots', countryCode: true }) === '+1 616.555.0140' && fmt({ format: 'dots', countryCode: false }) === '616.555.0140'
    && fmt({ format: 'digits', countryCode: true }) === '+16165550140' && fmt({ format: 'digits', countryCode: false }) === '6165550140');
  ok('MOD05 #71: restyling a styled number works both ways, and an extension is kept', fmt({ format: 'dots', countryCode: false }, '+1 (616) 555-0140') === '616.555.0140' && fmt({ format: 'paren', countryCode: true }, '6165550140') === '+1 (616) 555-0140'
    && fmt({ format: 'dots', countryCode: false }, '616 555 0140 x12') === '616.555.0140 x12');
  ok('MOD05 #71: the default style is the one shipped before (+1 (616) 555-0140); other countries keep their own format', new ContactFormMapper().formatPhone('6165550140', 'US') === '+1 (616) 555-0140' && DEFAULT_PHONE_STYLE.format === 'paren' && DEFAULT_PHONE_STYLE.countryCode === true
    && fmt({ format: 'digits', countryCode: false }, '+44 20 7946 0958x') === '+44 20 7946 0958x' && styled.formatPhone('+44 2079460958', 'UK') === '+44 20 7946 0958');
  styled.phoneStyle = { format: 'dots', countryCode: false };
  ok('MOD05 #71: a scan fills phones in the chosen style', styled.parseOCRText('Jo Smith\nT 616.555.0140').phones[0].value === '616.555.0140');
}

// Icon matching (MOD04 iconMatcher: pure shape maths) and icon clues in the mapper
{
  const IM = await import(`${R}/modules/mod04-ocr/iconMatcher.js`);
  // Draw shapes into a greyscale buffer (0 = ink, 255 = paper).
  const canvas = (w, h, paint) => { const g = new Uint8Array(w * h).fill(255); paint((x, y) => { if (x >= 0 && y >= 0 && x < w && y < h) g[y * w + x] = 0; }); return g; };
  const ring = (cx, cy, r, t) => (set) => { for (let y = cy - r - t; y <= cy + r + t; y++) for (let x = cx - r - t; x <= cx + r + t; x++) { const d = Math.hypot(x - cx, y - cy); if (d >= r - t / 2 && d <= r + t / 2) set(x, y); } };
  const square = (x0, y0, s, t) => (set) => { for (let y = y0; y < y0 + s; y++) for (let x = x0; x < x0 + s; x++) if (x - x0 < t || y - y0 < t || x0 + s - 1 - x < t || y0 + s - 1 - y < t) set(x, y); };
  const describe = (g, w, h) => { const ink = IM.inkMask(g, w, { x0: 0, y0: 0, x1: w, y1: h }); return IM.describeShape(ink, IM.unionBox(IM.connectedComponents(ink))); };
  const W = 80;
  const thinRing = describe(canvas(W, W, ring(40, 40, 28, 3)), W, W), thickRing = describe(canvas(W, W, ring(40, 40, 28, 8)), W, W);
  const smallRing = describe(canvas(W, W, ring(40, 40, 12, 2)), W, W), box = describe(canvas(W, W, square(12, 12, 56, 4)), W, W);
  const two = IM.connectedComponents(IM.inkMask(canvas(40, 20, (set) => { for (let x = 2; x < 8; x++) set(x, 5); for (let x = 20; x < 30; x++) set(x, 12); }), 40, { x0: 0, y0: 0, x1: 40, y1: 20 }));
  ok('connected components found with their boxes', two.length === 2 && two[0].x0 === 2 && two[0].x1 === 8 && two[1].area === 10, JSON.stringify(two));
  ok('a shape matches itself exactly', Math.abs(IM.similarity(thinRing, thinRing) - 1) < 1e-6);
  ok('stroke weight matters less than shape (thin ring ~ thick ring > ring ~ square)', IM.similarity(thinRing, thickRing) > IM.similarity(thinRing, box) + 0.15, `${IM.similarity(thinRing, thickRing).toFixed(2)} vs ${IM.similarity(thinRing, box).toFixed(2)}`);
  ok('size does not matter (shapes are normalised)', IM.similarity(thinRing, smallRing) > 0.85, IM.similarity(thinRing, smallRing).toFixed(2));
  const templates = [{ cls: 'web', descriptor: thickRing }, { cls: 'email', descriptor: box }];
  ok('classifyShape picks the closest class', IM.classifyShape(thinRing, templates, { minScore: 0.5, minMargin: 0.05 }).cls === 'web');
  ok('classifyShape reports nothing below the score bar', IM.classifyShape(thinRing, templates, { minScore: 0.999, minMargin: 0 }).cls === null);
  ok('classifyShape reports nothing without a clear lead', IM.classifyShape(thinRing, [{ cls: 'a', descriptor: thickRing }, { cls: 'b', descriptor: thickRing }], { minScore: 0, minMargin: 0.01 }).cls === null);

  const { ContactFormMapper } = await import(`${R}/modules/mod05-form/formMapper.js`);
  const fm = new ContactFormMapper();
  const card = fm.buildFields(fm.classifyLines([
    { text: 'Kai Takahashi', icon: null }, { text: '206.555.9876', icon: 'mobile' }, { text: '206.555.3400', icon: 'phone' },
    { text: '206.555.3401', icon: 'fax' }, { text: '1201 Westlake', icon: 'address' },
    { text: '@studiocraft', icon: 'instagram' }, { text: 'in/kaitakahashi', icon: 'linkedin' }, { text: 'kai@studiocraft.design', icon: 'email' }
  ])).fields;
  const t = (list, type) => (card[list].find(e => e.type === type) || {}).value;
  ok('icons label unlabelled phones: mobile, work, fax', t('phones', 'mobile') === '+1 (206) 555-9876' && t('phones', 'work') === '+1 (206) 555-3400' && t('phones', 'workFax') === '+1 (206) 555-3401', JSON.stringify(card.phones));
  ok('address icon marks a street with no street word and no City/State/ZIP line', card.street === '1201 Westlake', card.street);
  ok('...which without the icon is not taken as a street', fm.parseOCRText('Kai Takahashi\n1201 Westlake').street === '');
  ok('numbered street names are streets ("1201 3rd Avenue")', fm.parseOCRText('Kai Takahashi\n1201 3rd Avenue\nSeattle, WA 98101').street === '1201 3rd Avenue');
  ok('social logo + bare handle becomes the profile link', t('websites', 'instagram') === 'https://instagram.com/studiocraft' && t('websites', 'linkedin') === 'https://www.linkedin.com/in/kaitakahashi', JSON.stringify(card.websites));
  const textWins = fm.buildFields(fm.classifyLines([{ text: 'T 206.555.1111', icon: 'mobile' }, { text: '206.555.2222', icon: 'email' }])).fields;
  ok('a written label beats the icon; an envelope next to a number is still a phone', textWins.phones[0].type === 'work' && textWins.phones.length === 2 && !textWins.emails.length, JSON.stringify(textWins));
  ok('classifyLines keeps each line\'s icon for the review screen', fm.classifyLines([{ text: '206.555.9876', icon: 'mobile' }])[0].icon === 'mobile');
  ok('MOD05 #66: Reddit is a website type; reddit.com and fb.me links are typed; u/handle makes a Reddit link', share.WEBSITE_TYPES.some(([k, l]) => k === 'reddit' && l === 'Reddit')
    && share.websiteTypeFor('https://www.reddit.com/user/kai') === 'reddit' && share.websiteTypeFor('https://fb.me/kai.t') === 'facebook' && share.websiteTypeFor('https://www.facebook.com/profile.php?id=100012345') === 'facebook'
    && share.socialProfileUrl('reddit', 'u/kai_t') === 'https://www.reddit.com/user/kai_t' && share.formatVCard({ firstName: 'K', websites: [{ type: 'reddit', value: 'https://www.reddit.com/user/kai' }] }).includes('X-SOCIALPROFILE;TYPE=reddit:https://www.reddit.com/user/kai'));
  // Categories box on the Fields card (raven575, 2026-10-18): the vCard's CATEGORIES, built only by vcardFormatter.js
  ok('categories: the schema has a categories field, empty by default', share.CONTACT_FIELDS.includes('categories') && share.createEmptyContact().categories === '');
  ok('categories: tags are trimmed; empty and repeated ones (any case) dropped', JSON.stringify(share.categoryTags(' Client, Plumber,, client ;Met  at expo\n')) === JSON.stringify(['Client', 'Plumber', 'Met at expo']) && share.categoryTags('').length === 0 && share.categoryTags(null).length === 0);
  const catCard = share.formatVCard({ firstName: 'K', categories: 'Client, Plumber; R&D' });
  ok('categories: written as one CATEGORIES line, tags joined by plain commas', catCard.includes('\r\nCATEGORIES:Client,Plumber,R&D\r\n'), catCard);
  ok('categories: a backslash in a tag is escaped; no line when there are none', share.formatVCard({ firstName: 'K', categories: 'A\\B' }).includes('CATEGORIES:A\\\\B') && !share.formatVCard({ firstName: 'K', categories: ' , ' }).includes('CATEGORIES'));
  ok('socialProfileUrl builds links only from plausible handles', share.socialProfileUrl('tiktok', '@kai') === 'https://tiktok.com/@kai' && share.socialProfileUrl('youtube', 'studio craft') === '' && share.socialProfileUrl('unknown', 'kai') === '');
}

// Perspective correction (MOD03 crop & straighten)
{
  const { computeHomography, applyHomography, warpPerspective, quadOutputSize } = await import(`${R}/modules/mod03-camera/perspective.js`);
  const quad = [{ x: 30, y: 20 }, { x: 170, y: 40 }, { x: 160, y: 130 }, { x: 20, y: 110 }];
  const rect = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }];
  const h = computeHomography(rect, quad);
  ok('homography maps each corner exactly', rect.every((p, i) => { const q = applyHomography(h, p.x, p.y); return Math.abs(q.x - quad[i].x) < 1e-6 && Math.abs(q.y - quad[i].y) < 1e-6; }));
  const W = 200, H = 150, data = new Uint8ClampedArray(W * H * 4).fill(255);
  const back = computeHomography(quad, rect);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const p = applyHomography(back, x + 0.5, y + 0.5); if (p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 50) { const o = (y * W + x) * 4; data[o] = data[o + 1] = data[o + 2] = 0; } }
  const size = quadOutputSize(quad);
  const flat = warpPerspective({ data, width: W, height: H }, quad, size.width, size.height);
  let dark = 0; for (let i = 0; i < flat.data.length; i += 4) if (flat.data[i] < 128) dark++;
  ok('a skewed shape is flattened into a full rectangle', size.width === 141 && size.height === 91 && dark / (size.width * size.height) > 0.99, `${size.width}x${size.height} ${dark}`);
  const big = quadOutputSize([{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 3000 }, { x: 0, y: 3000 }]);
  ok('flattened output capped at 2400 px', big.width === 2400 && big.height === 1200, JSON.stringify(big));
  let threw = false; try { computeHomography(rect, [quad[0], quad[0], quad[0], quad[0]]); } catch (e) { threw = true; }
  ok('collapsed corners are rejected', threw);
}

// Viewfinder geometry and the stepped tween (MOD03 Capture card)
{
  const { visibleSourceRect, cardFrameRect, easeSnap, tween, CARD_ASPECT, OVERSHOOT } = await import(`${R}/modules/mod03-camera/viewfinder.js`);
  ok('visible window: a 16:9 view over a 16:9 feed at 1x is the whole frame', JSON.stringify(visibleSourceRect(1600, 900, 1920, 1080)) === JSON.stringify({ x: 0, y: 0, width: 1920, height: 1080 }));
  ok('visible window: a tall phone view over a wide feed shows the middle band (cover crop)', JSON.stringify(visibleSourceRect(390, 520, 1920, 1080)) === JSON.stringify({ x: 555, y: 0, width: 810, height: 1080 }), JSON.stringify(visibleSourceRect(390, 520, 1920, 1080)));
  ok('visible window: 2x digital zoom shows the centre quarter of that band', JSON.stringify(visibleSourceRect(390, 520, 1920, 1080, 2)) === JSON.stringify({ x: 758, y: 270, width: 405, height: 540 }), JSON.stringify(visibleSourceRect(390, 520, 1920, 1080, 2)));
  ok('visible window: zoom below 1 and missing sizes are harmless', visibleSourceRect(390, 520, 1920, 1080, 0.5).width === 810 && visibleSourceRect(0, 0, 640, 360).width === 640);
  const wide = cardFrameRect(800, 450), tall = cardFrameRect(390, 520);
  ok('card frame: landscape in a wide view, upright in a tall one, 3.5:2 either way', wide.orientation === 'landscape' && Math.abs(wide.width / wide.height - CARD_ASPECT) < 1e-9 && tall.orientation === 'portrait' && Math.abs(tall.height / tall.width - CARD_ASPECT) < 1e-9);
  ok('card frame: fills most of the view and sits centred', wide.width === 800 * 0.88 || wide.height === 450 * 0.88, JSON.stringify(wide));
  ok('card frame: centred', Math.abs(wide.x * 2 + wide.width - 800) < 1e-9 && Math.abs(tall.y * 2 + tall.height - 520) < 1e-9);
  ok('ease: starts at 0, ends at 1, overshoots a little late in the move', easeSnap(0) === 0 && Math.abs(easeSnap(1) - 1) < 1e-9 && easeSnap(0.8) > 1 && easeSnap(0.8) < 1 + OVERSHOOT + 1e-9 && Math.abs(easeSnap(0.5) - 0.5) < 1e-9, [easeSnap(0.5), easeSnap(0.8)].join());
  // A fake clock: the tween steps at 26 fps and lands exactly on the target
  let now = 0; const timers = [];
  const schedule = (fn, ms) => { timers.push({ at: now + ms, fn }); return timers.length; };
  const seen = [];
  tween(1, 2, 260, (v) => seen.push(v), { now: () => now, schedule, cancel: () => {} });
  while (timers.length) { const t = timers.shift(); now = t.at; t.fn(); }
  ok('tween: stepped frames about 38 ms apart, ending exactly on the target', seen.length >= 6 && seen.length <= 8 && seen[seen.length - 1] === 2 && seen.slice(0, -1).every(v => v > 1 && v < 2.1), JSON.stringify(seen));
  const instant = []; tween(1, 3, 260, (v) => instant.push(v), { instant: true, schedule, cancel: () => {} });
  ok('tween: under reduce motion the end value applies at once', instant.length === 1 && instant[0] === 3 && timers.length === 0);
  // 0.8 Capture (R2): the corners turn green only after two looks in a row find a card, and back after two misses
  const { nextSeen, chipFor, FOUND_RUN } = await import(`${R}/modules/mod03-camera/viewfinder.js`);
  {
    const { cardReach, quadLongSide, DPI_TARGET, CLOSE_FILL } = await import(`${R}/modules/mod03-camera/viewfinder.js`);
    const q = (a) => [{ x: 0, y: 0 }, { x: a, y: 0 }, { x: a, y: a / 1.75 }, { x: 0, y: a / 1.75 }];
    ok('reach p2/p3: a card 120 px long on a 240 px look of a 1080 px window is about 154 dpi, too far', quadLongSide(q(120)) === 120 && cardReach(q(120), 240, 1080, 0.5).dpi === 154 && !cardReach(q(120), 240, 1080, 0.5).close);
    ok('reach p2/p3: 300 dpi, or filling 80% of the corners on a weak camera, counts as close', DPI_TARGET === 300 && CLOSE_FILL === 0.8 && cardReach(q(234), 240, 1080, 0.7).close && cardReach(q(200), 240, 640, 0.85).close && !cardReach(q(200), 240, 640, 0.6).close);
    ok('reach p2/p3: once close, a small wobble back does not flip it (10% to leave)', cardReach(q(220), 240, 1080, 0.6, true).close && !cardReach(q(220), 240, 1080, 0.6, false).close && !cardReach(q(200), 240, 1080, 0.6, true).close);
  }
  const run = (hits) => hits.reduce((st, h) => nextSeen(st, h), { found: false, run: 0 }).found;
  ok('card watch: one look that finds a card is not enough; two in a row turn the corners green', FOUND_RUN === 2 && !run([true]) && run([true, true]) && !run([true, false, true]));
  ok('card watch: once found, one miss keeps it green and two misses turn it back (no flicker)', run([true, true, false]) && !run([true, true, false, false]) && run([true, true, false, true, false]));
  // Scan mode (raven575 11-16): the live outline in viewfinder pixels, and the frame that turns with the card in view
  const vf = await import(`${R}/modules/mod03-camera/viewfinder.js`);
  const q = [{ x: 24, y: 30 }, { x: 216, y: 34 }, { x: 214, y: 140 }, { x: 22, y: 136 }];
  const v = vf.quadToView(q, 240, 180, 480, 360);
  ok('scan outline: the card\'s corners on the small copy land on the same spots of the viewfinder', JSON.stringify(v[0]) === '{"x":48,"y":60}' && JSON.stringify(v[2]) === '{"x":428,"y":280}' && vf.quadToView(null, 240, 180, 1, 1) === null);
  ok('scan outline: SVG points to a tenth of a pixel, empty with no card', vf.outlinePoints([{ x: 1.234, y: 2 }, { x: 3, y: 4.56 }, { x: 5, y: 6 }, { x: 7, y: 8 }]) === '1.2,2 3,4.6 5,6 7,8' && vf.outlinePoints(null) === '');
  ok('scan: a card held wide reads landscape, one held upright portrait', vf.quadOrientation(q) === 'landscape' && vf.quadOrientation([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 90 }, { x: 0, y: 90 }]) === 'portrait');
  const upright = vf.cardFrameRect(390, 520), turned = vf.cardFrameRect(390, 520, 'landscape');
  ok('card frame: in a tall view it stands upright, and turns wide when a card held wide is in view (Android run 11-16)', upright.orientation === 'portrait' && turned.orientation === 'landscape' && turned.width > turned.height && Math.abs(turned.width / turned.height - vf.CARD_ASPECT) < 1e-9 && vf.cardFrameRect(390, 520, 'sideways').orientation === 'portrait');
  // Quick Scan (raven575 11-24): the photo takes itself once the card has held still for STEADY_LOOKS looks in a row
  const move = (d) => q.map(p => ({ x: p.x + d, y: p.y }));
  const steady = (quads) => quads.reduce((st, k) => vf.steadyRun(st, k, 240, 180), { quad: null, run: 0 }).run;
  ok('quick scan: a card that sits still counts up, one look per step', vf.STEADY_LOOKS === 4 && steady([q, q, q, q, q]) === 4 && steady([q, move(3), move(5)]) === 2);
  ok('quick scan: a card that moves (over 4% of the picture) or leaves the view starts the count again', steady([q, q, q, move(12)]) === 0 && steady([q, q, null, q]) === 0 && steady([q, q, q.slice(0, 3)]) === 0);
  ok('zoom chips: the chip for the zoom asked for, none for a zoom between them', chipFor(1, [0.5, 1, 2]) === 1 && chipFor(2.02, [0.5, 1, 2]) === 2 && chipFor(0.5, [0.5, 1, 2]) === 0 && chipFor(1.5, [0.5, 1, 2]) === -1 && chipFor(NaN, [1]) === -1);
}

// Smart burst (MOD03, 🐈 Iris, CAM-0028): the shutter watches the camera for a moment and keeps the best frame; the maths
// ported from the lab measure page, which raven575's phone runs (11-11, 11-12) tuned
{
  const sb = await import(`${R}/modules/mod03-camera/smartBurst.js`);
  const img = (w, h, fn) => { const px = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = fn(x, y), i = (y * w + x) * 4; px[i] = px[i + 1] = px[i + 2] = v; px[i + 3] = 255; } return px; };
  ok('smart burst: flat grey has no sharpness, stripes are sharp', sb.sharpness(img(20, 20, () => 128), 20, 20) === 0 && sb.sharpness(img(20, 20, x => (x % 2 ? 0 : 255)), 20, 20) > 1000);
  const crisp = img(40, 20, x => (x % 8 < 4 ? 0 : 255)), soft = img(40, 20, x => 128 + 127 * Math.sin((x / 8) * 2 * Math.PI));
  ok('smart burst: a blurred frame scores well under a crisp one', sb.sharpness(crisp, 40, 20) > sb.sharpness(soft, 40, 20) * 5);
  // HQ-0479 s1: only the card is scored. A crisp desk edge outside the card can't beat a soft card, and shine off the card doesn't count.
  const scene = img(60, 40, (x, y) => (x < 10 ? (x % 2 ? 0 : 255) : (x >= 20 && x < 50 && y >= 10 && y < 30 ? 128 + 40 * Math.sin(x / 3) : 90)));
  const box = sb.cardBox([{ x: 10, y: 5 }, { x: 25, y: 5 }, { x: 25, y: 15 }, { x: 10, y: 15 }], 30, 20, 60, 40);
  ok('smart burst s1: the card box scales the look\'s corners to the score copy and pulls them in', JSON.stringify(box) === JSON.stringify({ x0: 22, y0: 11, x1: 48, y1: 29 }), JSON.stringify(box));
  ok('smart burst s1: a sharp desk edge raises the whole-frame score but not the card-only score', sb.sharpness(scene, 60, 40) > 1000 && sb.sharpness(scene, 60, 40, box) < 300, `${sb.sharpness(scene, 60, 40)} ${sb.sharpness(scene, 60, 40, box)}`);
  ok('smart burst s1: no card, or a card too small to score, falls back to the whole frame', sb.cardBox(null, 30, 20, 60, 40) === null && sb.cardBox([{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 1 }, { x: 0, y: 1 }], 30, 20, 60, 40) === null && sb.sharpness(scene, 60, 40, null) === sb.sharpness(scene, 60, 40));
  const shineOff = img(10, 10, (x, y) => (y < 2 ? 255 : 120));
  ok('smart burst s1: shine off the card does not count against it', sb.glareShare(shineOff) === 0.2 && sb.glareIn(shineOff, 10, { x0: 0, y0: 4, x1: 10, y1: 10 }) === 0 && sb.glareIn(shineOff, 10, null) === 0.2);
  ok('smart burst: glare counts blown-out pixels only', sb.glareShare(img(10, 10, (x, y) => (y < 2 ? 255 : 200))) === 0.2 && sb.glareShare(img(10, 10, () => 249)) === 0);
  ok('smart burst: shine pulls a frame\'s score down', sb.frameScore(100, 0) === 100 && sb.frameScore(100, 0.1) <= 50 && sb.frameScore(100, 0.02) < sb.frameScore(100, 0.01));
  let kept = []; const dropped = [];
  for (const score of [5, 1, 9, 3, 7, 2, 8, 6]) { const r = sb.keepBest(kept, { score }, 3); kept = r.kept; if (r.dropped) dropped.push(r.dropped.score); }
  ok('smart burst: keeps the best frames and hands back each one it drops (so its copy is freed at once)', kept.map(k => k.score).join() === '9,8,7' && dropped.length === 5 && sb.KEEP === 4, JSON.stringify({ kept, dropped }));
  const w = 160, h = 100, pat = (x, y) => 128 + 60 * Math.sin(x / 5) * Math.cos(y / 7) + 40 * Math.sin((x + 2 * y) / 11);
  const make = (sx, sy) => { const o = new Float32Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) o[y * w + x] = pat(x - sx, y - sy); return o; };
  const a = make(0, 0), s1 = sb.alignShift(a, make(14, -10), w, h, 24);
  ok('smart burst: lines up a hand move of 14 px and flags one past its reach', s1.dx === 14 && s1.dy === -10 && !s1.edge && sb.alignShift(a, make(40, 0), w, h, 24).edge, JSON.stringify(s1));
  ok('smart burst: blends only frames that line up well', JSON.stringify(sb.pickAligned([{ ref: true, err: 0 }, { err: 10 }, { err: 12 }, { err: 11 }, { err: 90 }, { err: 9, edge: true }])) === '[true,true,true,true,false,false]');
  const base = img(10, 10, () => 120), shiny = img(10, 10, (x, y) => (x < 5 && y < 5 ? 255 : 120));
  const blended = sb.medianBlend([{ data: shiny, dx: 0, dy: 0 }, { data: base, dx: 0, dy: 0 }, { data: base, dx: 0, dy: 0 }], 10, 10);
  ok('smart burst: the blend removes shine that sits in only one of three frames', sb.glareShare(shiny) === 0.25 && sb.glareShare(blended) === 0 && blended[0] === 120 && blended[3] === 255);
  const shifted = sb.medianBlend([{ data: img(4, 1, x => x * 10), dx: 0, dy: 0 }, { data: img(4, 1, x => x * 10 + 10), dx: -1, dy: 0 }], 4, 1);
  ok('smart burst: the blend reads each frame at its shift, and a pixel a frame does not cover leaves that frame out', Array.from(shifted.filter((_, i) => i % 4 === 0)).join() === '0,10,20,30', Array.from(shifted).join());
  ok('smart burst: a clean frame is never blended; shine on it with three frames lined up is', !sb.shouldBlend(0.001, 4) && !sb.shouldBlend(0.02, 2) && sb.shouldBlend(0.02, 3) && sb.shouldBlend(sb.BLEND_GLARE, 3));
  ok('smart burst advice: light on with shine or washout asks to turn it off', sb.glareAdvice(0.36, true).kind === 'light-off' && sb.glareAdvice(0.03, true).kind === 'light-off' && sb.glareAdvice(0.0002, true, 180, true, 0.25).kind === 'light-off' && sb.glareAdvice(0.005, true) === null && sb.glareAdvice(0.0002, false, 180, true, 0.25) === null);
  ok('smart burst advice: heavy shine with the light off asks to tilt the card', sb.glareAdvice(0.08, false).kind === 'tilt' && sb.glareAdvice(0.007, false) === null);
  ok('smart burst advice: too dark offers the light, or more light when there is none', sb.glareAdvice(0, false, 40, true).kind === 'light-on' && sb.glareAdvice(0, false, 40, false).kind === 'dark' && sb.glareAdvice(0, true, 40, true).kind === 'dark' && sb.glareAdvice(0, false, 150, true) === null);
  ok('smart burst advice: a bit dark asks softly, only where there is a light', sb.glareAdvice(0, false, 90, true).text === 'A bit dark. The light could help. Turn it on?' && sb.glareAdvice(0, false, 90, false) === null && Math.round(sb.meanLuma(img(8, 8, () => 100))) === 100);
}

// The live camera's own zoom (MOD03, raven575, Chrome on Android, 2026-10-24: the fader skipped, jumped back and forth
// and once stopped at an old zoom): at most 4x, one request at a time, and the newest zoom is always the last one sent
{
  const { VCGEActiveCamera, ZOOM_MAX } = await import(`${R}/modules/mod03-camera/camera.js`);
  const el = () => ({ style: {}, textContent: '', value: '', min: '', max: '', step: '', dataset: {}, classList: { add() {}, remove() {}, contains: () => false }, addEventListener() {} });
  const savedAdd = globalThis.addEventListener;
  if (typeof savedAdd !== 'function') globalThis.addEventListener = () => {};
  const cfg = Object.fromEntries(['videoEl', 'canvasEl', 'zoomSlider', 'zoomDisplay', 'viewfinderArea', 'cardFrame', 'shutter', 'reviewPanel', 'reviewImage', 'eventLog', 'cameraPanel', 'irisPeek', 'uploadInput'].map(k => [k, el()]));
  const cam = new VCGEActiveCamera(cfg);
  const sent = [], finish = [];
  const track = { getCapabilities: () => ({ zoom: { min: 1, max: 8, step: 0.1 } }), applyConstraints(c) { sent.push(c.advanced[0].zoom); return new Promise(r => finish.push(r)); } };
  cam.activeStream = { getVideoTracks: () => [track] };
  cam.setupZoom(track);
  const settle = async () => { finish.shift()(); await new Promise(r => setTimeout(r, 0)); };
  ok('camera zoom: the fader stops at 4x even when the camera itself goes to 8x', ZOOM_MAX === 4 && cam.zoomMode === 'hardware' && Number(cfg.zoomSlider.max) === 4, `${cam.zoomMode} max ${cfg.zoomSlider.max}`);
  for (const z of [1.5, 2, 2.5, 3]) cam.applyZoom(z);     // the steps of one ease, while the first request is still running
  ok('camera zoom: while the camera is busy with a zoom, no more requests pile up', JSON.stringify(sent) === '[1]', JSON.stringify(sent));
  await settle();
  ok('camera zoom: when it is done, only the newest zoom is sent', JSON.stringify(sent) === '[1,3]', JSON.stringify(sent));
  cam.applyZoom(2); cam.applyZoom(1);                       // the fader taken back down to 1x meanwhile
  await settle(); await settle();
  ok('camera zoom: the last zoom asked for is the last one the camera gets, so it never stops at an old zoom', JSON.stringify(sent) === '[1,3,1]' && !cam.zoomInFlight && finish.length === 0, JSON.stringify(sent));
  // The zoom chips (0.8 Capture, R2) drive the same zoom: the slider's value, kept inside what the camera can do
  const chip = (v) => Object.assign(el(), { dataset: { zoom: v }, attrs: {}, setAttribute(k, x) { this.attrs[k] = x; } });
  const chips = ['0.5', '1', '2'].map(chip);
  const cam2 = new VCGEActiveCamera({ ...cfg, zoomSlider: el(), zoomChips: chips, hint: el(), shutterLabel: el(), startButton: el() });
  cam2.zoomSlider.min = '1'; cam2.zoomSlider.max = '4';
  cam2.pickZoom('2');
  const pressed = () => chips.map(c => c.attrs['aria-pressed']).join();
  ok('zoom chips: 2x sets the zoom to 2 through the slider and shows 2x pressed', cam2.zoomSlider.value === '2' && cam2.targetZoom === 2 && pressed() === 'false,false,true', `${cam2.zoomSlider.value} ${pressed()}`);
  cam2.pickZoom('0.5');
  ok('zoom chips: .5x on a camera that cannot go wider stays at 1x, and 1x shows pressed', cam2.zoomSlider.value === '1' && cam2.targetZoom === 1 && pressed() === 'false,true,false', `${cam2.zoomSlider.value} ${pressed()}`);
  let started = 0; cam2.startButton.click = () => { started++; };
  cam2.activeStream = null; cam2.captureFrame();
  cam2.starting = true; cam2.captureFrame();
  ok('shutter with the camera off starts the camera (once, not again while it starts) and takes no photo', started === 1 && cam2.capturedImageDataUrl === null, String(started));
  cam2.reach = { dpi: 160, fill: 0.5, close: false };
  cam2.showFound(true);
  ok('card found but far (HQ-0479 p2/p3): the hint and the label say Move closer, the shutter stays red', cam2.hint.textContent === 'Move closer: fill the corners with the card' && cam2.shutterLabel.textContent === 'Move closer', `${cam2.hint.textContent} | ${cam2.shutterLabel.textContent}`);
  cam2.reach = { dpi: 310, fill: 0.7, close: true };
  cam2.showFound(true);
  ok('card found: the hint and the shutter label say so in words', cam2.hint.textContent === 'Hold still, then tap the shutter' && cam2.shutterLabel.textContent === 'Card found');
  cam2.stopWatch();
  ok('camera off: the corners and the shutter go back, and the label says the camera is off', cam2.hint.textContent === 'Fit the card inside the corners' && cam2.shutterLabel.textContent === 'Camera off' && cam2.watchTimer === null);
  // The light (Smart burst, CAM-0028): shown only for a camera with a torch, switched through the track, and back on
  // after Retake when the person had it on
  const attrs = {}, cls = new Set(['hidden']);
  const lightBtn = { ...el(), setAttribute(k, v) { attrs[k] = v; }, classList: { add: c => cls.add(c), remove: c => cls.delete(c), contains: c => cls.has(c) } };
  const cam3 = new VCGEActiveCamera({ ...cfg, lightButton: lightBtn, hint: el(), shutterLabel: el() });
  const torch = [];
  const lit = { getCapabilities: () => ({ torch: true }), applyConstraints(c) { torch.push(c.advanced[0].torch); return Promise.resolve(); } };
  cam3.activeStream = { getVideoTracks: () => [lit], getTracks: () => [] };
  cam3.setupLight({ getCapabilities: () => ({}) });
  ok('light: a camera with no torch keeps the light button hidden', cls.has('hidden') && !cam3.hasLight);
  cam3.setupLight(lit);
  ok('light: a camera with a torch shows the light button, off', !cls.has('hidden') && cam3.hasLight && !cam3.lightOn && attrs['aria-pressed'] === 'false');
  cam3.wantLight = true; await cam3.setLight(true);
  ok('light: turning it on switches the torch and shows the button pressed', JSON.stringify(torch) === '[true]' && cam3.lightOn && attrs['aria-pressed'] === 'true', JSON.stringify(torch));
  cam3.stopCamera();
  ok('light: closing the camera turns the light off and hides the button', !cam3.lightOn && cls.has('hidden') && attrs['aria-pressed'] === 'false');
  cam3.activeStream = { getVideoTracks: () => [lit], getTracks: () => [] };
  cam3.setupLight(lit); await new Promise(r => setTimeout(r, 0));
  ok('light: when the camera opens again (Retake) the light comes back on if it was on', JSON.stringify(torch) === '[true,true]' && cam3.lightOn, JSON.stringify(torch));
  const toasts = []; cam3.toast = (m) => toasts.push(m);
  cam3.activeStream = { getVideoTracks: () => [{ applyConstraints: () => Promise.reject(new Error('no')) }], getTracks: () => [] };
  ok('light: a camera that refuses says so and keeps the light as it was', (await cam3.setLight(false)) === false && cam3.lightOn && toasts[0] === 'The light would not turn off.', JSON.stringify(toasts));
  cam3.activeStream = null;
  // Scan: the button and the outline show only while a card is found; Scan with no card in view does nothing
  const mk = () => { const c = new Set(['hidden']); return { ...el(), cls: c, classList: { add: x => c.add(x), remove: x => c.delete(x), contains: x => c.has(x) } }; };
  const poly = { attrs: {}, setAttribute(k, x) { this.attrs[k] = x; } };
  const scanBtn = mk(), outline = Object.assign(mk(), { querySelector: () => poly });
  const cam4 = new VCGEActiveCamera({ ...cfg, scanButton: scanBtn, outline, hint: el(), shutterLabel: el() });
  cam4.liveQuad = [{ x: 10, y: 20 }, { x: 110, y: 20 }, { x: 110, y: 80 }, { x: 10, y: 80 }];
  cam4.showFound(true);
  ok('scan: while a card is found, Scan shows and the outline is drawn round it', !scanBtn.cls.has('hidden') && !outline.cls.has('hidden') && poly.attrs.points === '10,20 110,20 110,80 10,80', poly.attrs.points);
  cam4.liveQuad = null; cam4.showFound(false);
  ok('scan: no card, no Scan and no outline', scanBtn.cls.has('hidden') && outline.cls.has('hidden') && poly.attrs.points === '');
  let scanShots = 0; cam4.captureFrame = () => { scanShots++; };
  cam4.activeStream = { getVideoTracks: () => [], getTracks: () => [] }; cam4.scan();
  ok('scan: Scan with no card in view takes no photo', scanShots === 0 && !cam4.scanNext);
  cam4.seen = { found: true, run: 0 }; cam4.scan();
  ok('scan: Scan with a card in view takes the shot (the same Smart burst) as a scan', scanShots === 1);
  cam4.tipUntil = Date.now() + 1000; cam4.showFound(false);
  const tipText = cam4.hint.textContent; cam4.tipUntil = 0; cam4.showFound(false);
  ok('shutter tip: the first camera start says what the green shutter means, then the hint goes back to normal', tipText === 'Green shutter = card found' && cam4.hint.textContent === 'Fit the card inside the corners', tipText);
  cam4.activeStream = null;
  const stg = await import(`${R}/modules/mod01-shell/settings.js`);
  const memStore = new Map(); const mem = { getItem: k => memStore.get(k) ?? null, setItem: (k, x) => memStore.set(k, String(x)), removeItem: k => memStore.delete(k) };
  const before = stg.tipSeen(mem); stg.rememberTipSeen(mem);
  ok('shutter tip: shown once, then remembered as tip=1 in vcge_settings', before === false && stg.tipSeen(mem) === true && /(^|;)tip=1(;|$)/.test(memStore.get('vcge_settings') || ''), memStore.get('vcge_settings'));
  globalThis.addEventListener = savedAdd;
}

// The shutter pops back at the 3D Card's pace (MOD03 flair from 🦎 Flipside, raven575 approved 2026-10-24)
{
  const { SHUTTER_POP_MS } = await import(`${R}/modules/mod03-camera/camera.js`);
  const { SPIN_MS } = await import(`${R}/modules/mod06-gui/card3dView.js`);
  ok('shutter: pops back in 0.42 s, the same pace as the 3D Card\'s turn', SHUTTER_POP_MS === 420 && SHUTTER_POP_MS === SPIN_MS, `${SHUTTER_POP_MS} vs ${SPIN_MS}`);
}

// The shutter click (MOD03, raven575, 2026-10-24: the one sound in vCGE): short, quiet, played once, never looping
{
  const { playShutterClick, readyClick, CLICK_MS, CLICK_PEAK } = await import(`${R}/modules/mod03-camera/shutterClick.js`);
  const log = { sources: [], peaks: [], ends: [], wired: [] };
  const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime(v) { log.peaks.push(v); }, exponentialRampToValueAtTime(v, t) { log.ends.push(t); } });
  const node = (kind) => ({ kind, connect(to) { log.wired.push(`${kind}>${to.kind}`); } });
  const ac = {
    currentTime: 10, sampleRate: 48000, destination: { kind: 'speaker' },
    createBuffer: (ch, len) => { const d = new Float32Array(len); return { length: len, getChannelData: () => d }; },
    createBufferSource: () => { const s = Object.assign(node('source'), { loop: false, start(t) { s.at = t; }, stop(t) { s.until = t; } }); log.sources.push(s); return s; },
    createBiquadFilter: () => Object.assign(node('band'), { type: '', frequency: param(), Q: param() }),
    createGain: () => Object.assign(node('level'), { gain: param() }),
  };
  const played = playShutterClick(ac);
  const first = Math.min(...log.sources.map(s => s.at)), last = Math.max(...log.sources.map(s => s.until), ...log.ends);
  ok('shutter click: two taps, both over within 0.08 s of the first', played && log.sources.length === 2 && first === 10 && last - first <= CLICK_MS / 1000 && CLICK_MS === 80, JSON.stringify({ first, last }));
  ok('shutter click: quiet (a fifth of full volume at most) and never looping', CLICK_PEAK <= 0.2 && Math.max(...log.peaks) <= CLICK_PEAK && log.sources.every(s => !s.loop), JSON.stringify(log.peaks));
  ok('shutter click: each tap goes through its filter and level to the speaker', log.wired.filter(w => w === 'level>speaker').length === 2 && log.wired.filter(w => w === 'source>band').length === 2);
  ok('shutter click: with no sound in the browser it stays silent and nothing breaks', readyClick({}) === null && playShutterClick(null) === false);
}

// Optional camera sounds (HQ-0479 g11): a lock chime and a paper slide, softer than the click, off or quieter in Settings
{
  const { playLockChime, playPaperSlide, CHIME_PEAK, SLIDE_PEAK, CHIME_MS, SLIDE_MS } = await import(`${R}/modules/mod03-camera/cameraSounds.js`);
  const { CLICK_PEAK } = await import(`${R}/modules/mod03-camera/shutterClick.js`);
  const { optionalSoundLevel, parseSettings, serializeSettings, DEFAULTS } = await import(`${R}/modules/mod01-shell/settings.js`);
  const fakeAc = () => {
    const log = { peaks: [], starts: [], stops: [], loops: [], wired: [] };
    const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime(v) { log.peaks.push(v); }, exponentialRampToValueAtTime() {} });
    const node = (kind) => ({ kind, connect(to) { log.wired.push(`${kind}>${to.kind}`); }, start(t) { log.starts.push(t); }, stop(t) { log.stops.push(t); } });
    return { log, currentTime: 5, sampleRate: 48000, destination: { kind: 'speaker' },
      createBuffer: (ch, len) => { const d = new Float32Array(len); return { getChannelData: () => d }; },
      createBufferSource: () => { const n = Object.assign(node('source'), { loop: false }); log.loops.push(() => n.loop); return n; },
      createOscillator: () => Object.assign(node('tone'), { type: '', frequency: param() }),
      createBiquadFilter: () => Object.assign(node('band'), { type: '', frequency: param(), Q: param() }),
      createGain: () => Object.assign(node('gain'), { gain: param() }) };
  };
  const a = fakeAc(), b = fakeAc(), c = fakeAc();
  const chime = playLockChime(a, 1), slide = playPaperSlide(b, 0.5);
  ok('g11: the chime is two short notes, the slide one short sweep, both to the speaker', chime && slide && a.log.starts.length === 2 && Math.max(...a.log.stops) - 5 <= 0.09 + CHIME_MS / 1000 + 1e-9 && b.log.starts.length === 1 && Math.max(...b.log.stops) - 5 <= SLIDE_MS / 1000 + 1e-9 && a.log.wired.filter(w => w === 'gain>speaker').length === 2 && b.log.wired.includes('gain>speaker'));
  ok('g11: never louder than the shutter click, scaled by the volume, never looping', CHIME_PEAK < CLICK_PEAK && SLIDE_PEAK < CLICK_PEAK && Math.max(...a.log.peaks) <= CHIME_PEAK && Math.abs(Math.max(...b.log.peaks) - SLIDE_PEAK * 0.5) < 1e-9 && b.log.loops.every(f => !f()));
  ok('g11: off, volume 0 or no sound in the browser = silent, nothing breaks', playLockChime(c, 0) === false && playPaperSlide(c, 0) === false && c.log.starts.length === 0 && playLockChime(null, 1) === false);
  const store = (line) => ({ getItem: (k) => (k === 'vcge_settings' ? line : null) });
  ok('g11: the sounds are on at half volume by default; snd=1 is off; vol 0-10 is the level', optionalSoundLevel(store(null)) === 0.5 && optionalSoundLevel(store('snd=1;vol=10')) === 0 && optionalSoundLevel(store('vol=10')) === 1 && optionalSoundLevel(store('vol=3')) === 0.3);
  ok('g11: an entry nobody changed stays as it was; bad values fall back', serializeSettings({ ...DEFAULTS }) === 'hand=0;cb=0;theme=0;font=0;size=0;wipe=0' && parseSettings('vol=11;snd=2').vol === 5 && parseSettings('vol=11;snd=2').snd === 0);
}

// The zoom of the photo in the crop step (MOD03): pinch, pan and the zoom onto a snapped card
{
  const { clampView, zoomAbout, viewForCorners, CROP_ZOOM_MAX, SNAP_MARGIN } = await import(`${R}/modules/mod03-camera/cropView.js`);
  ok('crop zoom: never smaller than the whole photo, never past the maximum', clampView({ scale: 0.5, x: 10, y: 10 }, 400, 300).scale === 1 && clampView({ scale: 9, x: 0, y: 0 }, 400, 300).scale === CROP_ZOOM_MAX);
  // Not boxed in (raven575, 2026-10-20): zoomed in, any point of the photo, edges and corners included, can be brought to the
  // middle of the view, and no further. At 2x a 400 x 300 photo may move from x 200 (its left edge in the middle) to -600.
  ok('crop zoom: zoomed in, the photo can move until an edge reaches the middle, no further', JSON.stringify(clampView({ scale: 2, x: 50, y: -900 }, 400, 300)) === JSON.stringify({ scale: 2, x: 50, y: -450 }), JSON.stringify(clampView({ scale: 2, x: 50, y: -900 }, 400, 300)));
  const corner = clampView({ scale: 3, x: 1000, y: 1000 }, 400, 300);
  ok('crop zoom: the photo\'s top-left corner can be brought to the middle of the view (not boxed in)', corner.x === 200 && corner.y === 150, JSON.stringify(corner));
  const far = clampView({ scale: 3, x: -5000, y: -5000 }, 400, 300);
  ok('crop zoom: the bottom-right corner can be brought to the middle too', far.x + 400 * 3 === 200 && far.y + 300 * 3 === 150, JSON.stringify(far));
  ok('crop zoom: at the whole photo it stays in its place', JSON.stringify(clampView({ scale: 1, x: 80, y: -40 }, 400, 300)) === JSON.stringify({ scale: 1, x: 0, y: 0 }));
  ok('crop zoom: zooms in up to 6x', CROP_ZOOM_MAX === 6);
  const z = zoomAbout({ scale: 1, x: 0, y: 0 }, 2, 100, 100, 400, 300);
  ok('crop zoom: a pinch keeps the point under the fingers in place', JSON.stringify(z) === JSON.stringify({ scale: 2, x: -100, y: -100 }), JSON.stringify(z));
  ok('crop zoom: pinching out past the whole photo stops at it', JSON.stringify(zoomAbout({ scale: 2, x: -100, y: -100 }, 0.25, 0, 0, 400, 300)) === JSON.stringify({ scale: 1, x: 0, y: 0 }));
  // A 1600 x 1200 photo shown at 400 x 300; the card's box is 400..1200 by 300..700 in the photo (100..300 by 75..175 on screen)
  const card = [{ x: 400, y: 300 }, { x: 1200, y: 320 }, { x: 1180, y: 700 }, { x: 420, y: 680 }];
  const v = viewForCorners(card, 1600, 1200, 400, 300);
  const onScreen = card.map(c => ({ x: c.x / 4 * v.scale + v.x, y: c.y / 4 * v.scale + v.y }));
  ok('snap zoom: zooms in onto the card', v.scale > 1.5 && v.scale <= CROP_ZOOM_MAX, JSON.stringify(v));
  ok('snap zoom: the whole card is in view with a margin round it', onScreen.every(p => p.x >= 400 * SNAP_MARGIN / 2 && p.x <= 400 * (1 - SNAP_MARGIN / 2) && p.y >= 0 && p.y <= 300), JSON.stringify(onScreen));
  ok('snap zoom: the card sits in the middle', Math.abs((Math.min(...onScreen.map(p => p.x)) + Math.max(...onScreen.map(p => p.x))) / 2 - 200) < 1, JSON.stringify(onScreen));
  ok('snap zoom: a card that fills the photo leaves the whole photo in view', JSON.stringify(viewForCorners([{ x: 0, y: 0 }, { x: 1600, y: 0 }, { x: 1600, y: 1200 }, { x: 0, y: 1200 }], 1600, 1200, 400, 300)) === JSON.stringify({ scale: 1, x: 0, y: 0 }));
  // A portrait photo (300 x 400 on screen) seen through a full-width stage (400 x 400): a wide card can zoom in further
  const wide = [{ x: 0, y: 500 }, { x: 1200, y: 500 }, { x: 1200, y: 1100 }, { x: 0, y: 1100 }];
  const narrowView = viewForCorners(wide, 1200, 1600, 300, 400), wideView = viewForCorners(wide, 1200, 1600, 300, 400, 400, 400);
  ok('snap zoom: a full-width stage lets a snapped card fill more of the window', wideView.scale > narrowView.scale, JSON.stringify({ narrowView, wideView }));
  ok('snap zoom: missing sizes are harmless', viewForCorners(card, 0, 0, 400, 300).scale === 1 && viewForCorners(null, 1600, 1200, 400, 300).scale === 1);
}

// Snap to card: the on-device edge finder (MOD03)
{
  {
    // The scan's snap waits for the photo's pixels (decode), never forever, and never fails on a bad decode
    const { whenDrawable, DECODE_WAIT_MS } = await import(`${R}/modules/mod03-camera/cropEditor.js`);
    const order = [];
    let finish; const img = { decode: () => new Promise(r => { finish = r; }) };
    const waiting = whenDrawable(img, { schedule: () => {} }).then(() => order.push('snap'));
    await Promise.resolve(); await Promise.resolve();
    order.push('decoded'); finish(); await waiting;
    ok('scan snap: waits until the photo is decoded before reading its pixels', order.join() === 'decoded,snap', order.join());
    let timer = null; const stuck = whenDrawable({ decode: () => new Promise(() => {}) }, { schedule: (fn, ms) => { timer = ms; fn(); } });
    ok('scan snap: a decode that never ends is waited on for at most DECODE_WAIT_MS (2 s)', (await stuck.then(() => 'went on')) === 'went on' && timer === DECODE_WAIT_MS && DECODE_WAIT_MS === 2000, String(timer));
    const bad = await whenDrawable({ decode: () => Promise.reject(new Error('EncodingError')) }, { schedule: () => {} }).then(() => 'went on', () => 'rejected');
    ok('scan snap: a failed decode still goes on to the snap (which then says no edges were found)', bad === 'went on', bad);
    ok('scan snap: a browser without decode() snaps at once', (await whenDrawable({}).then(() => 'went on')) === 'went on');
  }
  const { findCardQuad, convexHull, orderCorners, isCutCorner } = await import(`${R}/modules/mod03-camera/cardFinder.js`);
  // A white 1050 x 600 card, rotated and sheared on a grey background, with dark "text" rows on it (the e2e crooked card)
  const deg = Math.PI / 180;
  const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
  const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const invert = (m) => { const det = m[0] * m[3] - m[1] * m[2]; const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det; return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])]; };
  let m = [1, 0, 0, 1, 820, 600];
  m = mul(m, [Math.cos(-24 * deg), Math.sin(-24 * deg), -Math.sin(-24 * deg), Math.cos(-24 * deg), 0, 0]);
  m = mul(m, [1, 0, Math.tan(-12 * deg), 1, 0, 0]);
  m = mul(m, [1, 0, 0, 1, -525, -300]);
  const render = (W, H, bg, card, text = true, mat = m) => {
    const data = new Uint8ClampedArray(W * H * 4), inv = invert(mat);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const [cx, cy] = apply(inv, x + 0.5, y + 0.5);
      let v = bg;
      if (cx >= 0 && cx < 1050 && cy >= 0 && cy < 600) v = text && cy > 40 && cy < 500 && cx > 70 && cx < 900 && Math.floor(cy / 60) % 2 === 0 && Math.floor(cx / 14) % 3 !== 2 ? 255 - card : card;
      const o = (y * W + x) * 4; data[o] = data[o + 1] = data[o + 2] = v; data[o + 3] = 255;
    }
    return { data, width: W, height: H };
  };
  const corners = [[0, 0], [1050, 0], [1050, 600], [0, 600]].map(([x, y]) => apply(m, x, y));
  const close = (q) => !!q && q.length === 4 && q.every((p, i) => Math.hypot(p.x - corners[i][0], p.y - corners[i][1]) < 12);
  const light = findCardQuad(render(1600, 1200, 110, 255));
  ok('finder: a white card on a grey table is found, corners within 12 px, top-left first', close(light), JSON.stringify(light));
  ok('finder: a dark card on a light table is found too', close(findCardQuad(render(1600, 1200, 245, 40))));
  ok('finder: nothing to find in a flat photo', findCardQuad(render(800, 600, 128, 128, false)) === null);
  ok('finder: a photo that already is the card (edges off every side) gives null, so the handles stay at the full edge', findCardQuad({ data: new Uint8ClampedArray(400 * 240 * 4).fill(255), width: 400, height: 240 }) === null);
  const smallBlob = (() => { const W = 400, H = 300, data = new Uint8ClampedArray(W * H * 4).fill(60); for (let y = 140; y < 160; y++) for (let x = 190; x < 210; x++) { const o = (y * W + x) * 4; data[o] = data[o + 1] = data[o + 2] = 255; } return { data, width: W, height: H }; })();
  ok('finder: a patch too small to be a card gives null', findCardQuad(smallBlob) === null);
  // A card photographed from farther away (edge bench, 2026-10-22): the same card at 0.35 scale covers about 4% of the photo
  const far = mul([1, 0, 0, 1, 800, 600], mul([0.35, 0, 0, 0.35, 0, 0], mul([1, 0, 0, 1, -800, -600], m)));
  const farCorners = [[0, 0], [1050, 0], [1050, 600], [0, 600]].map(([x, y]) => apply(far, x, y));
  const farQuad = findCardQuad(render(1600, 1200, 110, 255, true, far));
  ok('finder: a far-away card covering about 4% of the photo is found, every corner "good" on the edge bench (within 2% of the diagonal)', !!farQuad && farQuad.every((p, i) => Math.hypot(p.x - farCorners[i][0], p.y - farCorners[i][1]) < 0.02 * Math.hypot(1600, 1200)), JSON.stringify(farQuad));
  // A grey-white card on a beige counter of the SAME brightness (raven575's first phone run of 0.8, 2026-11-03, made-up
  // card): the counter darkens towards the bottom, a black strip runs along the photo's bottom edge, and a green band
  // cuts the card's bottom-right corner. Shade alone sees no card; colour does, and the cut corner comes from the rectangle.
  const counter = (() => {
    const W = 1200, H = 1000, data = new Uint8ClampedArray(W * H * 4), inv = invert(m);
    const toCard = (x, y) => { const [u, v] = apply(inv, x * 1.3 + 0.5, y * 1.3 - 120); return [u, v]; };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const shade = 1.08 - 0.35 * (y / H) + ((x * 7 + y * 13) % 11 - 5) / 200;   // light from the top, speckled counter
      let rgb = [184 * shade, 175 * shade, 156 * shade];
      const [u, v] = toCard(x, y);
      if (u >= 0 && u < 1050 && v >= 0 && v < 600) {
        rgb = u + 0.9 * v > 1150 ? [110, 160, 135] : [178, 177, 182];   // green band across the bottom-right corner, else card paper
        if (v > 60 && v < 420 && u > 60 && u < 650 && Math.floor(v / 50) % 2 === 0 && Math.floor(u / 12) % 3 !== 2) rgb = [60, 60, 64];
      }
      if (y > H - 40) rgb = [26, 26, 24];
      const o = (y * W + x) * 4; data[o] = rgb[0]; data[o + 1] = rgb[1]; data[o + 2] = rgb[2]; data[o + 3] = 255;
    }
    const truth = [[0, 0], [1050, 0], [1050, 600], [0, 600]].map(([u, v]) => { const [x, y] = apply(m, u, v); return [(x - 0.5) / 1.3, (y + 120) / 1.3]; });
    return { image: { data, width: W, height: H }, truth };
  })();
  const beige = findCardQuad(counter.image);
  ok('finder: a white card on a beige counter of the same brightness is found by colour, every corner within 2% of the diagonal (cut corner included)', !!beige && beige.every((p, i) => Math.hypot(p.x - counter.truth[i][0], p.y - counter.truth[i][1]) < 0.02 * Math.hypot(1200, 1000)), JSON.stringify({ beige, truth: counter.truth }));
  // A card with a coloured header band (Night Shift, 2026-11-27: band cards' edges right on 3 of 59 photos): a cream card
  // with a blue strip across its top quarter, on a brown table, and the same card with only a darker-brown shadow along
  // its bottom (the table's own hue in shade), which must not be taken for a band.
  const colourCard = (band, shadow) => {
    const W = 1600, H = 1200, data = new Uint8ClampedArray(W * H * 4), inv = invert(m);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const [u, v] = apply(inv, x + 0.5, y + 0.5);
      let rgb = [128, 96, 70];                                                                     // brown table
      if (shadow && u >= 0 && u < 1050 && v >= 600 && v < 690) rgb = [64, 48, 35];                // its shadow below the card
      if (u >= 0 && u < 1050 && v >= 0 && v < 600) {
        rgb = band && v < 150 ? [31, 95, 168] : [250, 248, 240];
        if (v > 200 && v < 520 && u > 70 && u < 800 && Math.floor(v / 60) % 2 === 0 && Math.floor(u / 14) % 3 !== 2) rgb = [30, 34, 40];
        if (band && v > 50 && v < 100 && u > 60 && u < 600 && Math.floor(u / 14) % 3 !== 2) rgb = [255, 255, 255];
      }
      const o = (y * W + x) * 4; data[o] = rgb[0]; data[o + 1] = rgb[1]; data[o + 2] = rgb[2]; data[o + 3] = 255;
    }
    return { data, width: W, height: H };
  };
  const within = (q, px) => !!q && q.every((p, i) => Math.hypot(p.x - corners[i][0], p.y - corners[i][1]) < px);
  const banded = findCardQuad(colourCard(true, false));
  ok('finder: a card with a blue header band keeps its band (all four corners within 2% of the diagonal, not the band\'s lower edge)', within(banded, 0.02 * Math.hypot(1600, 1200)), JSON.stringify(banded));
  const shaded = findCardQuad(colourCard(false, true));
  ok('finder: a dark shadow of the table\'s own colour next to the card is not taken for a band', within(shaded, 0.02 * Math.hypot(1600, 1200)), JSON.stringify(shaded));
  ok('finder: a plain card on the brown table is still found as before', within(findCardQuad(colourCard(false, false)), 0.02 * Math.hypot(1600, 1200)));
  ok('finder: a corner far inside the rectangle while the other three sit on theirs counts as cut; a trapezoid does not', isCutCorner([2, 1, 160, 3], 2, [[0, 0], [550, 0], [550, 330], [0, 330]]) && !isCutCorner([20, 25, 30, 22], 2, [[0, 0], [550, 0], [550, 330], [0, 330]]));
  ok('convex hull drops inner points and keeps the corners', convexHull([[0, 0], [10, 0], [10, 10], [0, 10], [5, 5], [2, 3]]).length === 4);
  ok('corners are ordered top-left, top-right, bottom-right, bottom-left', orderCorners([{ x: 9, y: 9 }, { x: 0, y: 10 }, { x: 10, y: 0 }, { x: 1, y: 1 }]).map(p => `${p.x},${p.y}`).join(' ') === '1,1 10,0 9,9 0,10');
}

// Card edges, steady corners and the card's true shape (raven575, 16:59 UTC 2026-12-28: "go from almost working to
// absolutely working all the time without jumping around"). Made-up photos from scripts/cardBenchScenes.mjs only.
{
  const ce = await import(`${R}/modules/mod03-camera/cardEdges.js`);
  const vf = await import(`${R}/modules/mod03-camera/viewfinder.js`);
  const { quadOutputSize } = await import(`${R}/modules/mod03-camera/perspective.js`);
  const { makeScene, renderScene, cornerError } = await import(new URL('../scripts/cardBenchScenes.mjs', import.meta.url).href);
  // The true shape of a tilted card (Zhang and He): the truth corners of 30 made-up shots tilted up to 35 degrees
  let worstNew = 0, sumOld = 0, sumNew = 0;
  for (let s = 1; s <= 30; s++) {
    const sc = makeScene(s, { background: 'grey' });
    const want = sc.ratio, got = ce.cardRatio(sc.corners, sc.width, sc.height);
    const oldSize = quadOutputSize(sc.corners), oldGot = oldSize.width / oldSize.height;
    const err = Math.abs(got / want - 1), oldErr = Math.abs(oldGot / want - 1);
    worstNew = Math.max(worstNew, err); sumNew += err; sumOld += oldErr;
  }
  ok('card shape: a tilted card\'s true width over height is found from its corners (every one of 30 shots within 3%)', worstNew < 0.03, worstNew.toFixed(4));
  ok('card shape: on average far closer than sizing by the longer sides (the old stretch)', sumNew < sumOld / 3, `${(sumNew / 30).toFixed(4)} vs ${(sumOld / 30).toFixed(4)}`);
  const tilted = makeScene(7, { background: 'grey', tilt: 30, upright: false });
  const out = ce.cardOutputSize(tilted.corners, tilted.width, tilted.height);
  ok('card shape: a card tilted 30 degrees is straightened to exactly 3.5 : 2 (snapped to the standard size)', Math.abs(out.width / out.height - 1.75) < 0.01, JSON.stringify(out));
  ok('card shape: near a standard size snaps to it, an odd shape is left alone, upright stays upright', ce.snapRatio(1.73) === 1.75 && ce.snapRatio(1.2) === 1.2 && Math.abs(ce.snapRatio(1 / 1.72) - 1 / 1.75) < 1e-9 && ce.snapRatio(1.03) === 1);
  ok('card shape: business card, square, or other', ce.shapeOf(1.75) === 'card' && ce.shapeOf(1 / 1.6) === 'card' && ce.shapeOf(1.05) === 'square' && ce.shapeOf(1.3) === 'other' && ce.shapeOf(3) === 'other');
  // Straight lines through edge points: a third of the points sitting on a logo's edge do not pull the line
  const pts = [];
  for (let i = 0; i < 30; i++) pts.push({ x: i * 5, y: i < 10 ? 20 : 0.2 * Math.sin(i) });
  const line = ce.fitLine(pts, 30);
  ok('edges: a line fitted through edge points ignores a third that sit on something else', !!line && Math.abs(line.dy / line.dx) < 0.01 && Math.abs(line.y - line.x * line.dy / line.dx) < 0.5, JSON.stringify(line));
  ok('edges: too few points give no line', ce.fitLine(pts.slice(0, 3), 30) === null);
  // The finder on made-up shots (grey, wood, dark, beige tables; plain, dark, banded, logo and shiny cards)
  let good = 0, n = 0, sureWrong = 0, sure = 0;
  for (let s = 1; s <= 40; s++) {
    const sc = makeScene(s);
    if (sc.background === 'busy' || sc.background === 'white') continue;
    n++;
    const r = ce.findCard(renderScene(sc));
    const right = !!r && cornerError(r.quad, sc) <= 0.02;
    if (right) good++;
    if (r && r.sure && r.shape === 'card') { sure++; if (!right) sureWrong++; }
  }
  ok('finder: corners within 2% of the diagonal on at least 80% of made-up shots (the old finder: about 55%)', good / n >= 0.8, `${good} of ${n}`);
  ok('finder: never sure of a card whose corners are off (no wrong shot taken by itself)', sureWrong === 0 && sure / n >= 0.75, `${sureWrong} wrong of ${sure} sure, ${n} shots`);
  const plain = makeScene(7, { background: 'grey', card: 'white' });
  const pr = ce.findCard(renderScene(plain));
  ok('finder: a plain card on a grey table: every corner within 1 px, card-shaped, sure', !!pr && cornerError(pr.quad, plain) * Math.hypot(400, 300) < 1 && pr.shape === 'card' && pr.sure, JSON.stringify(pr));
  const lined = ce.findByLines(renderScene(plain));
  ok('finder: four straight edges alone find the card too (within 2% of the diagonal)', !!lined && cornerError(lined, plain) <= 0.02, JSON.stringify(lined));
  ok('finder: nothing in a flat picture', ce.findCard({ data: new Uint8ClampedArray(320 * 240 * 4).fill(128), width: 320, height: 240 }, { estimate: true }) === null);
  // A card that fills the photo with a QR code printed on it (e2e printed QR): the code's straight edges are no card
  const qrCard = (() => { const W = 450, H = 260, data = new Uint8ClampedArray(W * H * 4).fill(255); for (let y = 30; y < 200; y++) for (let x = 260; x < 430; x++) { if ((Math.floor(x / 6) * 7 + Math.floor(y / 6) * 13) % 3 === 0 || x < 266 || x > 423 || y < 36 || y > 193) { const o = (y * W + x) * 4; data[o] = data[o + 1] = data[o + 2] = 17; } } return { data, width: W, height: H }; })();
  ok('finder: a QR code on a card that fills the photo is not taken for the card', ce.findCard(qrCard) === null, JSON.stringify(ce.findCard(qrCard)));
  // A white card on a white table: no edge to see, so only a guess from the printing, never "found"
  const faint = makeScene(3, { background: 'white', card: 'white', tilt: 0, roll: 5, upright: false, size: 0.6 });
  const fimg = renderScene(faint);
  for (let i = 0; i < fimg.data.length; i += 4) {   // the table lifted to the paper's own white: no edge at all
    const x = (i / 4) % 400, y = Math.floor(i / 1600);
    const d = faint.Hinv[6] * (x + 0.5) + faint.Hinv[7] * (y + 0.5) + faint.Hinv[8];
    const u = (faint.Hinv[0] * (x + 0.5) + faint.Hinv[1] * (y + 0.5) + faint.Hinv[2]) / d, v = (faint.Hinv[3] * (x + 0.5) + faint.Hinv[4] * (y + 0.5) + faint.Hinv[5]) / d;
    if (!(u >= 0 && u < 3.5 && v >= 0 && v < 2)) fimg.data[i] = fimg.data[i + 1] = fimg.data[i + 2] = 246;
  }
  const guess = ce.findCard(fimg, { estimate: true });
  const mid = (q) => ({ x: q.reduce((s, p) => s + p.x, 0) / 4, y: q.reduce((s, p) => s + p.y, 0) / 4 });
  const area = (q) => { let a = 0; for (let i = 0; i < 4; i++) { const p = q[i], r = q[(i + 1) % 4]; a += p.x * r.y - r.x * p.y; } return Math.abs(a) / 2; };
  ok('faint edges: a guess from the printing sits on the card (centre within 8% of the diagonal, size within 40%) and is never sure',
    !!guess && guess.how === 'print' && !guess.sure && Math.hypot(mid(guess.quad).x - mid(faint.corners).x, mid(guess.quad).y - mid(faint.corners).y) < 0.08 * 500 && Math.abs(area(guess.quad) / area(faint.corners) - 1) < 0.4,
    JSON.stringify({ guess, truth: faint.corners }));
  ok('faint edges: without asking for an estimate there is no card', ce.findCard(fimg) === null);
  const quads = (() => { const W = 320, H = 180, data = new Uint8ClampedArray(W * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = (y * W + x) * 4, c = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]][(y >= 90 ? 2 : 0) + (x >= 160 ? 1 : 0)]; data[o] = c[0]; data[o + 1] = c[1]; data[o + 2] = c[2]; data[o + 3] = 255; } return { data, width: W, height: H }; })();
  ok('faint edges: where colours meet (the e2e test camera\'s four squares) is no print, so no guess', ce.findCard(quads, { estimate: true }) === null, JSON.stringify(ce.findCard(quads, { estimate: true })));
  // Steady corners: a card held still, each look's corners wobbling by up to 3 px, moves the outline far less
  let state = null, rawMove = 0, shownMove = 0, lastRaw = null, lastShown = null;
  const base = [{ x: 60, y: 50 }, { x: 300, y: 60 }, { x: 290, y: 200 }, { x: 70, y: 190 }];
  let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  for (let k = 0; k < 40; k++) {
    const q = base.map(p => ({ x: p.x + rnd() * 6, y: p.y + rnd() * 6 }));
    state = vf.smoothQuad(state, q, 400, 300);
    if (lastRaw) { rawMove += q.reduce((s, p, i) => s + Math.hypot(p.x - lastRaw[i].x, p.y - lastRaw[i].y), 0); shownMove += state.shown.reduce((s, p, i) => s + Math.hypot(p.x - lastShown[i].x, p.y - lastShown[i].y), 0); }
    lastRaw = q; lastShown = state.shown.map(p => ({ ...p }));
  }
  ok('steady corners: a still card\'s outline moves under a fifth as much as the raw corners', shownMove < rawMove / 5, `${shownMove.toFixed(1)} vs ${rawMove.toFixed(1)}`);
  const moved = base.map(p => ({ x: p.x + 80, y: p.y }));
  const once = vf.smoothQuad(state, moved, 400, 300);
  ok('steady corners: one wild look is ignored', once.shown[0].x < 70);
  const twice = vf.smoothQuad(once, moved.map(p => ({ x: p.x + 1, y: p.y })), 400, 300);
  ok('steady corners: a real move (two looks agree) is followed at once', twice.shown[0].x > 135, JSON.stringify(twice.shown[0]));
  ok('steady corners: a missed look keeps the outline', vf.smoothQuad(twice, null, 400, 300).shown === twice.shown);
}

// The check after a Scan snaps (raven575, 16:59 UTC 2026-12-28: "continue or adjust those corners")
{
  const { createSnapConfirm, INTO_BOX_MS } = await import(`${R}/modules/mod03-camera/snapConfirm.js`);
  const el = () => { const cls = new Set(['hidden']); const h = {}; return { classList: { add: (...c) => c.forEach(x => cls.add(x)), remove: (...c) => c.forEach(x => cls.delete(x)), contains: (c) => cls.has(c) },
    addEventListener: (k, f) => { h[k] = f; }, click: () => h.click && h.click(), focus() { this.focused = true; }, attrs: {}, removeAttribute(k) { delete this.attrs[k]; this.src = undefined; } }; };
  const els = { panel: el(), preview: el(), okBtn: el(), adjustBtn: el(), host: el() };
  const log = [], waits = [];
  const sc = createSnapConfirm(els, { onOk: () => log.push('read'), onAdjust: () => log.push('adjust'), wait: (ms) => { waits.push(ms); return Promise.resolve(); } });
  ok('snap check: shows the straightened card with Looks good in focus, and the crop step steps aside', sc.show('data:image/png;base64,AA') && els.preview.src === 'data:image/png;base64,AA' && !els.panel.classList.contains('hidden') && els.host.classList.contains('confirming') && els.okBtn.focused);
  await els.okBtn.click();
  ok('snap check: Looks good plays the into-the-box finish once (0.8 s), then reads; the preview copy is dropped', log.join() === 'read' && waits.join() === String(INTO_BOX_MS) && els.panel.classList.contains('hidden') && !els.host.classList.contains('confirming') && els.preview.src === undefined);
  sc.show('data:image/png;base64,AA');
  els.adjustBtn.click();
  ok('snap check: Adjust corners closes it and leaves the corners to drag (no read)', log.join() === 'read,adjust' && !sc.isOpen() && !els.host.classList.contains('confirming'));
  els.okBtn.click(); els.adjustBtn.click();
  ok('snap check: its buttons do nothing while it is closed', log.join() === 'read,adjust');
  const calmOk = el();
  const calm = createSnapConfirm({ ...els, okBtn: calmOk, adjustBtn: el() }, { onOk: () => log.push('calm read'), reducedMotion: () => true, wait: (ms) => { waits.push('calm ' + ms); return Promise.resolve(); } });
  calm.show('x'); await calmOk.click();
  ok('snap check: with reduced motion Looks good reads at once (nothing moves)', log.includes('calm read') && !waits.some(w => String(w).startsWith('calm')));
  ok('snap check: no image, no check (the read goes on as before)', createSnapConfirm(els).show('') === false);
}

// Creative's live camera guides (HQ-0481 g4/g5): one-word chips, edge arrows, the sharpness ring and the count-in
{
  const g = await import(`${R}/modules/mod03-camera/guides.js`);
  const flat = [{ x: 60, y: 50 }, { x: 300, y: 50 }, { x: 300, y: 190 }, { x: 60, y: 190 }];
  const tilted = [{ x: 100, y: 50 }, { x: 260, y: 50 }, { x: 300, y: 190 }, { x: 60, y: 190 }];
  ok('guides: no card, no chip', g.hintChip({ found: false }) === null);
  ok('guides: shine on the card asks for Less shine first', g.hintChip({ found: true, close: false, quad: tilted, glare: 0.05 }) === 'shine');
  ok('guides: a card tilted well off flat (or not a card\'s shape) asks for Flat', g.hintChip({ found: true, close: true, quad: tilted, glare: 0 }) === 'flat' && g.hintChip({ found: true, close: true, shape: 'other', quad: flat }) === 'flat');
  ok('guides: a flat card too far asks for Closer; close but moving asks for Hold; close and still, nothing', g.hintChip({ found: true, close: false, quad: flat }) === 'closer' && g.hintChip({ found: true, close: true, quad: flat, steady: 0 }) === 'hold' && g.hintChip({ found: true, close: true, quad: flat, steady: 2 }) === null);
  ok('guides: every chip is one word or two, with its own picture name', Object.keys(g.CHIPS).join() === 'closer,flat,hold,shine' && Object.values(g.CHIPS).every(w => w.split(' ').length <= 2));
  ok('guides: edge arrows on each side the card runs off, none when it is inside', g.edgeArrows([{ x: 2, y: 40 }, { x: 200, y: 1 }, { x: 200, y: 150 }, { x: 5, y: 150 }], 320, 240).join() === 'left,top' && g.edgeArrows(flat, 320, 240).length === 0);
  let ring = null;
  for (const v of [100, 100, 100]) ring = g.sharpRing(ring, v);
  ok('guides: a steady sharp card rings Sharp', ring.level === 'sharp');
  ok('guides: a look well under the best of the last few rings Almost, then Blurry', g.sharpRing(ring, 70).level === 'almost' && g.sharpRing(ring, 40).level === 'blurry');
  ok('guides: no card clears the ring', g.sharpRing(ring, null).level === null && g.sharpRing(ring, null).recent.length === 0);
  ok('guides: the count-in fills one dot per still look before the shot (4 looks: 1, 2, 3 dots, then the shot)', [0, 1, 2, 3].map(r => g.countInDots(r, 4)).join() === '0,1,2,3');
}

// Scan like a pro strip (g9) and the printable practice cards (m5): no script, true size, made-up text only
{
  const { readFileSync } = await import('node:fs');
  const page = readFileSync(new URL('../practice-cards.html', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const vite = readFileSync(new URL('../vite.config.mjs', import.meta.url), 'utf8');
  ok('practice cards: the page has no script and the same egress lock', !/<script/i.test(page) && /default-src 'self'/.test(page));
  ok('practice cards: three true-size 3.5 x 2 in cards at 9, 8 and 7 pt, and a 3 in ruler, on US Letter', /width: 3\.5in; height: 2in/.test(page) && ['pt9', 'pt8', 'pt7'].every(c => page.includes(`card ${c}`)) && /\.ruler \{ margin-top: 0\.35in; width: 3in/.test(page) && /size: letter/.test(page));
  ok('practice cards: only made-up 555-01xx numbers and example domains', (page.match(/555-\d{4}/g) || []).every(n => /^555-01\d\d$/.test(n)) && (page.match(/[\w.-]+@[\w.-]+/g) || []).every(m => /@example\.(com|org|net)$/.test(m)));
  ok('practice cards: the build copies the page and the Scan like a pro strip links it', vite.includes("dist/practice-cards.html") && /<details id="scanPro"[\s\S]*href="practice-cards\.html"/.test(html));
  const pro = html.slice(html.indexOf('<details id="scanPro"'), html.indexOf('</details>', html.indexOf('<details id="scanPro"')));
  const css = readFileSync(new URL('../src/modules/mod03-camera/camera.css', import.meta.url), 'utf8');
  ok('plain edition: every Iris mark in the strip sits in .scan-pro-pilot, which plain hides; the practice page names no pilot', (pro.match(/🐈/g) || []).length === (pro.match(/class="scan-pro-pilot"[^>]*>(<span aria-hidden="true">)?🐈/g) || []).length && /Iris says/.test(pro.match(/class="scan-pro-pilot"><span aria-hidden="true">🐈<\/span> Iris says: <\/span>/)?.[0] || '') && /html\[data-edition="plain"\] \.scan-pro-pilot \{ display: none; \}/.test(css) && !/🐈|Iris/.test(page.slice(page.indexOf('<body>'))));
  ok('scan like a pro: Too far, Just right and Too close, in that order', /Too far[\s\S]*Just right[\s\S]*Too close/.test(html.slice(html.indexOf('id="scanPro"'))));
}

// QR engine (ESM, delegates to shared formatter)
{
  const { VCGEQREngine, qrPalette, pairPalette, QR_PAIRS, QR_PAIR_MIN_CONTRAST, QR_EYES, QR_DOT_SIZES } = await import(`${R}/modules/mod07-qr/qrGenerator.js`);
  const q = new VCGEQREngine();
  const contact = { firstName: 'Jane', lastName: 'Doe', organization: 'Smith, Jones', birthday: '1990-01-02' };
  ok('MOD07 output identical to shared formatter', q.generateVCard30(contact) === share.formatVCard(contact));
  ok('MOD07 escapes ORG comma', q.generateVCard30(contact).includes('ORG:Smith\\, Jones'));

  // Render with the bundled qrcode-generator onto an in-memory canvas, then decode with jsQR.
  const jsQR = require('jsqr');
  globalThis.qrcode = require('../src/vendor/qrcode-generator/qrcode.js');
  // A tiny canvas: fillRect, arc or roundRect + fill (round dots, rounded and bar dots as plain boxes, circle frame)
  // and drawImage (a grey block) paint real colours
  // into an RGBA buffer, so jsQR decodes the same pixels a browser would. stroke draws nothing: a frame sits
  // outside the quiet zone and must not matter to the decoder.
  const makeCanvas = () => {
    const c = { width: 0, height: 0, _px: null };
    const rgb = (style) => { const h = style.replace('#', ''); const n = parseInt(h.length === 3 ? h.split('').map(x => x + x).join('') : h, 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
    // clip('evenodd') over two rects (a frame's band) is honoured: paint lands only between them
    let rects = [], band = null;
    const inRect = (x, y, [rx, ry, rw, rh]) => x >= rx && y >= ry && x < rx + rw && y < ry + rh;
    const put = (x, y, [r, g, b]) => { if (x < 0 || y < 0 || x >= c.width || y >= c.height) return; if (band && (!inRect(x, y, band[0]) || inRect(x, y, band[1]))) return; const o = (y * c.width + x) * 4; c._px[o] = r; c._px[o + 1] = g; c._px[o + 2] = b; c._px[o + 3] = 255; };
    const ensure = () => { if (!c._px || c._px.length !== c.width * c.height * 4) c._px = new Uint8ClampedArray(c.width * c.height * 4); };
    let path = [], boxes = [];
    const ctx = {
      fillStyle: '#000000', strokeStyle: '#000000', lineWidth: 1, font: '', textAlign: '',
      fillRect(x, y, w, h) { ensure(); const col = rgb(this.fillStyle); for (let j = Math.round(y); j < Math.round(y + h); j++) for (let i = Math.round(x); i < Math.round(x + w); i++) put(i, j, col); },
      beginPath() { path = []; rects = []; boxes = []; },
      arc(cx, cy, r) { path.push({ cx, cy, r }); },
      rect(x, y, w, h) { rects.push([x, y, w, h]); }, roundRect(x, y, w, h) { boxes.push([x, y, w, h]); }, stroke() {}, save() {}, restore() { band = null; }, clip() { if (rects.length === 2) band = rects.slice(); }, moveTo() {}, lineTo() {}, closePath() {},
      fill() { ensure(); const col = rgb(this.fillStyle); for (const [x, y, w, h] of boxes) this.fillRect(x, y, w, h); for (const { cx, cy, r } of path) for (let j = Math.floor(cy - r); j <= Math.ceil(cy + r); j++) for (let i = Math.floor(cx - r); i <= Math.ceil(cx + r); i++) if ((i + 0.5 - cx) ** 2 + (j + 0.5 - cy) ** 2 <= r * r) put(i, j, col); },
      drawImage(img, x, y, w, h) { const keep = this.fillStyle; this.fillStyle = '#777777'; this.fillRect(x, y, w, h); this.fillStyle = keep; },
      fillText() {}
    };
    c.getContext = () => ctx;
    return c;
  };
  const decodes = (cv) => { const d = jsQR(cv._px, cv.width, cv.height); return d && d.data; };
  const utf8Contact = { firstName: 'José', lastName: 'Müller', organization: 'Café Zürich' };
  const canvas = makeCanvas();
  ok('QR renders with bundled library', q.renderQRCode(canvas, q.generateVCard30(utf8Contact), { size: 320 }) === true && canvas.width <= 320);
  const decoded = jsQR(canvas._px, canvas.width, canvas.height);
  ok('QR decodes to the exact vCard, UTF-8 intact', decoded && decoded.data === q.generateVCard30(utf8Contact), decoded && decoded.data);
  const huge = makeCanvas();
  const origWarn = console.warn; console.warn = () => {};
  const hugeOk = q.renderQRCode(huge, 'x'.repeat(5000));
  console.warn = origWarn;
  ok('QR falls back (labelled) when data exceeds capacity', hugeOk === false);
  const { createEmptyContact } = await import(`${R}/share/cardSchema.js`);
  ok('MOD07 empty card has no details (default country and address type do not count)', q.hasDetails(createEmptyContact()) === false);
  ok('MOD07 a name, company, phone or city counts as details', [{ firstName: 'A' }, { organization: 'B' }, { phones: [{ type: 'work', value: '555' }] }, { city: 'Boise' }].every(c => q.hasDetails(c)));
  ok('MOD07 blank rows and spaces do not count', q.hasDetails({ firstName: '  ', phones: [{ type: 'work', value: '' }] }) === false);
  const blank = makeCanvas();
  q.renderPlaceholder(blank, 320);
  const px = (x, y) => blank._px[(y * blank.width + x) * 4];
  ok('MOD07 placeholder is a white square on a black square', blank.width === 320 && px(5, 5) === 0 && px(160, 160) === 255 && px(314, 314) === 0);
  ok('MOD07 placeholder never decodes as a QR code', jsQR(blank._px, blank.width, blank.height) === null);

  // Step 9: themed colours with a contrast check, and the export styles drawn from the same matrix.
  const themes = { pumpkin: '#e8792b', maple: '#8f2318', harvest: '#dea52c', cranberry: '#6a1030', spruce: '#1f4b3a', sage: '#b9c6a8', slateblue: '#3e5572', twilight: '#2a2450' };
  const text = q.generateVCard30(utf8Contact);
  const themedAll = Object.values(themes).every((card) => { const p = qrPalette({ card }); return p.themed && p.ratio >= 4 && p.dark !== '#000000' && p.light !== '#ffffff'; });
  ok('MOD07 every fall theme tints the QR (dark shade on a pale tint, contrast at least 4:1)', themedAll, JSON.stringify(Object.fromEntries(Object.entries(themes).map(([k, c]) => [k, qrPalette({ card: c }).ratio.toFixed(1)]))));
  const weak = qrPalette({ card: '#808080' }, { darkMix: 0.1, lightMix: 0.1 });
  ok('MOD07 a tint under 4:1 falls back to black on white', weak.themed === false && weak.dark === '#000000' && weak.light === '#ffffff' && weak.ratio < 4, weak.ratio);
  ok('MOD07 a missing or malformed theme is black on white', qrPalette(null).themed === false && qrPalette({ card: 'teal' }).themed === false);
  const themedOk = Object.values(themes).every((card) => { const cv = makeCanvas(); return q.renderQRCode(cv, text, { size: 320, theme: { card } }) && q.lastRender.themed && decodes(cv) === text; });
  ok('MOD07 the themed QR decodes to the exact vCard for all eight themes', themedOk);
  const plain = makeCanvas(); q.renderQRCode(plain, text, { size: 320, theme: null });
  ok('MOD07 without a theme the QR is black on white and reports themed=false', q.lastRender.themed === false && q.lastRender.dark === '#000000' && decodes(plain) === text);
  const round = makeCanvas();
  ok('MOD07 round dots decode (finder squares stay square)', q.renderQRCode(round, text, { size: 320, dots: 'round', theme: { card: themes.spruce } }) && q.lastRender.dots === 'round' && decodes(round) === text);
  const framed = ['square', 'rounded', 'circle', 'stripes', 'checkers', 'polka'].every((frame) => { const cv = makeCanvas(); return q.renderQRCode(cv, text, { size: 320, frame, dots: 'round' }) && q.lastRender.frame === frame && cv.width > 0 && decodes(cv) === text; });
  ok('MOD07 square, rounded, circle, stripes, checkers and polka frames keep the code scannable', framed);
  const circle = makeCanvas(); q.renderQRCode(circle, text, { size: 200, frame: 'circle' });
  const square = makeCanvas(); q.renderQRCode(square, text, { size: 200, frame: 'square' });
  ok('MOD07 a circle frame gets a larger canvas than a square one, so it clears the corners', circle.width > square.width);
  const striped = makeCanvas(); q.renderQRCode(striped, text, { size: 200, frame: 'stripes' });
  ok('MOD07 the stripes frame is a wider band than the square frame, outside the quiet zone', striped.width > square.width && q.lastRender.frame === 'stripes');
  const wide = makeCanvas(), drawnAt = [];
  q.renderQRCode(wide, text, { size: 320, logo: { width: 200, height: 50 } });
  const wctx = wide.getContext('2d'), keepDraw = wctx.drawImage; wctx.drawImage = function (...a) { drawnAt.push(a.slice(3)); return keepDraw.apply(this, a); };
  q.renderQRCode(wide, text, { size: 320, logo: { width: 200, height: 50 } }); wctx.drawImage = keepDraw;
  ok('MOD07 a wide logo keeps its shape in the centre (4:1 stays 4:1, never squeezed square) and the code still decodes', drawnAt.length === 1 && Math.abs(drawnAt[0][0] / drawnAt[0][1] - 4) < 0.2 && decodes(wide) === text, JSON.stringify(drawnAt));
  const logoed = makeCanvas();
  ok('MOD07 a centre logo forces level H and the code still decodes around it', q.renderQRCode(logoed, text, { size: 320, logo: {} }) && q.lastRender.level === 'H' && q.lastRender.logo === true && decodes(logoed) === text);
  ok('MOD07 logo option is offered when the contact fits at level H', q.logoOption(text).ok === true && q.fits(text, 'H') === true);
  const big = 'x'.repeat(1700); // fits at level M (2953 bytes max) but not at level H (1273 bytes max)
  ok('MOD07 logo option is greyed out with a reason when the contact no longer fits at level H', q.fits(big, 'M') === true && q.fits(big, 'H') === false && q.logoOption(big).ok === false && /Too much/.test(q.logoOption(big).reason));
  // raven575 2026-11-10: many more colours, always a pale colour under a dark one from across the wheel, plus shapes and sizes
  const pairIds = Object.keys(QR_PAIRS);
  ok('MOD07 ten named colour pairs, each dark on light at 7:1 or better', pairIds.length === 10 && QR_PAIR_MIN_CONTRAST === 7
    && pairIds.every(id => { const p = pairPalette(id); return p.ok && p.ratio >= 7 && p.dark === QR_PAIRS[id].dark; }),
    JSON.stringify(Object.fromEntries(pairIds.map(id => [id, pairPalette(id).ratio.toFixed(1)]))));
  const faint = pairPalette({ light: '#fffbd1', dark: '#c99a06' });
  ok('MOD07 a faint pair (Lemon & Gold, 2.5:1) is refused with the reason and falls back to black on white', faint.ok === false && /too faint/.test(faint.reason) && faint.dark === '#000000' && faint.light === '#ffffff');
  const inverted = pairPalette({ light: '#14213d', dark: '#fff8e1' });
  ok('MOD07 light dots on a dark background are refused even at high contrast', inverted.ok === false && /dark background/.test(inverted.reason));
  ok('MOD07 an unknown pair id is refused', pairPalette('neon-pink').ok === false);
  const pairsDecode = pairIds.every(id => { const cv = makeCanvas(); return q.renderQRCode(cv, text, { size: 320, pair: id }) && q.lastRender.themed && q.lastRender.dark === QR_PAIRS[id].dark && decodes(cv) === text; });
  ok('MOD07 every named pair draws in its own colours and decodes to the exact vCard', pairsDecode);
  const faintCv = makeCanvas(); q.renderQRCode(faintCv, text, { size: 320, pair: 'neon-pink' });
  ok('MOD07 a refused pair draws black on white and reports themed=false, so the pop-up can say so', q.lastRender.themed === false && q.lastRender.dark === '#000000' && q.lastRender.pair.ok === false && decodes(faintCv) === text);
  // Diamond dots are a drawn path this mock canvas cannot paint, so they are checked in the browser (e2e) instead.
  const shapesDecode = ['square', 'rounded', 'round', 'bars'].every(dots => QR_DOT_SIZES.every(dotSize => QR_EYES.every(eyes => {
    const cv = makeCanvas(); return q.renderQRCode(cv, text, { size: 320, dots, dotSize, eyes, pair: 'cream-navy' }) && q.lastRender.dots === dots && q.lastRender.dotSize === dotSize && q.lastRender.eyes === eyes && decodes(cv) === text; })));
  ok('MOD07 square, rounded, round and bar dots at 100, 90 and 80 percent, with square, rounded and circle corners, all decode', shapesDecode);
  ok('MOD07 dots never shrink below 80 percent: an unknown size draws full dots', QR_DOT_SIZES.every(k => k >= 0.8) && q.renderQRCode(makeCanvas(), text, { dotSize: 0.5 }) && q.lastRender.dotSize === 1);
  const middle = makeCanvas(); q.renderQRCode(middle, text, { size: 320, eyes: 'circle', dotSize: 0.8 });
  const unit = Math.floor(320 / (q.lastRender.modules + 8)), at = (x, y) => middle._px[(y * middle.width + x) * 4];
  ok('MOD07 the corner squares keep a solid dark middle at every dot size', at(Math.round((4 + 3.5) * unit), Math.round((4 + 3.5) * unit)) === 0);
  ok('MOD07 an unknown dots, corners or frame value falls back to square, square and none', q.renderQRCode(makeCanvas(), text, { eyes: 'star' }) && q.lastRender.eyes === 'square');
  ok('MOD07 an unknown dots or frame value falls back to square and none', q.renderQRCode(makeCanvas(), text, { dots: 'hex', frame: 'oval' }) && q.lastRender.dots === 'square' && q.lastRender.frame === 'none');
  q.renderPlaceholder(makeCanvas(), 320);
  ok('MOD07 the placeholder clears lastRender, so nothing claims a themed code is on screen', q.lastRender === null);
  delete globalThis.qrcode;
}

// OCR second guesses (MOD04 glyphChoices: pure)
{
  const g = await import(`${R}/modules/mod04-ocr/glyphChoices.js`);
  const sym = (text, x0, x1, confidence, choices) => ({ text, bbox: { x0, x1, y0: 0, y1: 40 }, confidence, choices: choices.map(([t, c]) => ({ text: t, confidence: c })) });
  // The "m" of "Kalamazoo" read as "rm": the "r" box lies inside the "m" box and "m" was one of its guesses.
  const kala = { text: 'Kalarmazoo', symbols: [sym('K', 0, 44, 99, [['K', 94]]), sym('a', 42, 74, 99, [['a', 88]]), sym('l', 71, 89, 99, [['l', 94]]),
    sym('a', 89, 122, 99, [['a', 95]]), sym('r', 128, 149, 95, [['r', 92], ['m', 76]]), sym('m', 123, 182, 96, [['m', 92], ['n', 48]]),
    sym('a', 181, 215, 98, [['a', 93]]), sym('z', 212, 248, 99, [['z', 95]]), sym('o', 245, 278, 99, [['o', 94]]), sym('o', 281, 314, 98, [['o', 90]])] };
  ok('a letter read twice (the "r" inside an "m") is dropped', g.refineWord(kala).text === 'Kalamazoo', g.refineWord(kala).text);
  const rn = { text: 'rn', symbols: [sym('r', 0, 20, 90, [['r', 90], ['m', 70]]), sym('n', 22, 50, 92, [['n', 92]])] };
  ok('letters side by side are both kept ("rn")', g.refineWord(rn).text === 'rn');
  const logic = { text: 'LogiciT', symbols: [sym('L', 0, 30, 95, [['L', 89]]), sym('o', 30, 60, 99, [['o', 94]]), sym('g', 60, 90, 98, [['g', 95]]),
    sym('i', 90, 100, 98, [['i', 89], ['j', 18]]), sym('c', 100, 130, 99, [['c', 95]]), sym('i', 132, 142, 87, [['i', 82], ['I', 78], ['!', 76], ['/', 60], ['l', 59], ['?', 40]]), sym('T', 142, 172, 99, [['T', 93]])] };
  const refined = g.refineWord(logic);
  ok('close second guesses are kept (within 20 points, at least 50); far ones are not', JSON.stringify(refined.alts) === JSON.stringify([{ at: 5, chars: ['i', 'I', '!'] }]), JSON.stringify(refined.alts));
  ok('a word whose letters do not spell it is left alone', g.refineWord({ text: 'abc', symbols: [sym('a', 0, 9, 90, [['a', 90], ['o', 85]])] }).text === 'abc');
  ok('second guesses follow the words into the final line text (label added, icon debris dropped)', JSON.stringify(g.altsForText('E jo@LogiciT.com', [{ text: 'Q', alts: [] }, { text: 'jo@LogiciT.com', alts: [{ at: 8, chars: ['i', 'I'] }] }])) === JSON.stringify([{ at: 10, chars: ['i', 'I'] }]));
}

// OCR worker (ESM): returns raw text, publishes on the shared bus, and fails loudly (never with made-up text)
{
  // The fake canvas hands back `fakePixels(w, h)`: flat grey unless a check draws something (blur score checks)
  let fakePixels = (w, h) => new Uint8ClampedArray(w * h * 4).fill(128);
  globalThis.document = { baseURI: 'http://localhost/', createElement: () => ({ getContext: () => ({ drawImage() {}, translate() {}, rotate() {}, getImageData: (x, y, w, h) => ({ data: fakePixels(w, h) }), putImageData() {} }), toDataURL: () => 'data:image/png;base64,' }) };
  globalThis.Image = class { set src(v) { this.width = 10; this.height = 10; setTimeout(() => this.onload && this.onload(), 0); } };
  const origLog = console.log, origErr = console.error; console.log = () => {}; console.error = () => {};
  const ocr = await import(`${R}/modules/mod04-ocr/ocrWorker.js`);
  // raven575's first phone run of 0.8 (2026-11-03): "Preparing the reader…" sat still through the first ~7 MB load and read as a freeze
  ok('MOD04 0.8 run: start-up steps move forward from 0 to 1', ocr.startProgress('loading tesseract core', 0) === 0 && ocr.startProgress('loading tesseract core', 1) === 0.5 && ocr.startProgress('loading language traineddata', 0.5) === 0.75 && ocr.startProgress('initializing api', 1) === 1);
  ok('MOD04 0.8 run: the read\'s own progress ("recognizing text") is not a start-up step', ocr.startProgress('recognizing text', 0.4) === null);
  // raven575's Play 695 test (2026-11-24): a card held the other way must still read
  ok('695: a weak reading (unsure, or under 3 readable words) tries the photo turned; a sure one, even short, does not',
    ocr.shouldTryTurns(40, 30) && ocr.shouldTryTurns(80, 2) && !ocr.shouldTryTurns(80, 12) && !ocr.shouldTryTurns(88, 8));
  ok('695: a turned reading wins only with 2+ more readable words and no less confidence',
    ocr.turnedWins({ confidence: 30, readableWords: 1 }, { confidence: 82, readableWords: 14 })
    && !ocr.turnedWins({ confidence: 30, readableWords: 1 }, { confidence: 25, readableWords: 14 })
    && !ocr.turnedWins({ confidence: 50, readableWords: 8 }, { confidence: 60, readableWords: 9 }));
  {
    // A 300 x 100 upright picture; a box near its top-left corner, read on the picture turned each way, comes back there
    const W = 300, H = 100, up = { x0: 10, y0: 20, x1: 60, y1: 30 };
    const cw = { x0: H - up.y1, y0: up.x0, x1: H - up.y0, y1: up.x1 };     // the same box on the picture turned 90° clockwise
    const ccw = { x0: up.y0, y0: W - up.x1, x1: up.y1, y1: W - up.x0 };    // ... and turned 270° clockwise
    const same = (a, b) => ['x0', 'y0', 'x1', 'y1'].every(k => a[k] === b[k]);
    ok('695: boxes read on a turned picture are put back on the upright photo for the logo finder',
      same(ocr.unturnBox(cw, 1, W, H), up) && same(ocr.unturnBox(ccw, 3, W, H), up) && same(ocr.unturnBox(up, 0, W, H), up),
      JSON.stringify([ocr.unturnBox(cw, 1, W, H), ocr.unturnBox(ccw, 3, W, H)]));
  }
  ok('12-07: a box read upside down is put back on the upright photo', JSON.stringify(ocr.unturnBox({ x0: 240, y0: 70, x1: 290, y1: 80 }, 2, 300, 100)) === JSON.stringify({ x0: 10, y0: 20, x1: 60, y1: 30 }));
  ok('12-07: which turns are tried: none for a sure flat read; both quarters for words on end or a forced try; upside down too for a weak read',
    ocr.turnsToTry(88, 12, 0).length === 0 && JSON.stringify(ocr.turnsToTry(88, 12, 0.8)) === '[1,3]' && JSON.stringify(ocr.turnsToTry(88, 12, 0, true)) === '[1,3]'
    && JSON.stringify(ocr.turnsToTry(30, 1, 0)) === '[1,3,2]' && ocr.shouldTryTurns(88, 12, 0.7) && !ocr.shouldTryTurns(88, 12, 0.2));
  ok('12-07: a flat turned reading beats a reading of words on end with as many words; a turn on end does not beat a flat one',
    ocr.turnedWins({ confidence: 80, readableWords: 10, sideways: 0.9 }, { confidence: 78, readableWords: 10, sideways: 0 })
    && !ocr.turnedWins({ confidence: 80, readableWords: 10, sideways: 0 }, { confidence: 80, readableWords: 10, sideways: 0.9 }));
  let evt = null; share.globalEventBus.subscribe(share.Events.OCR_TEXT_EXTRACTED, e => evt = e);
  const failure = (p) => p.then(() => null, e => e);

  delete globalThis.Tesseract;
  const missing = await failure(ocr.executeOCRScan('data:image/png;base64,x'));
  ok('OCR without Tesseract.js rejects with OCR_UNAVAILABLE', missing && missing.code === 'OCR_UNAVAILABLE' && missing instanceof ocr.OcrUnavailableError, missing && missing.message);

  // Tesseract.js 5 behaviour when the language model 404s: errorHandler fires, createWorker never settles
  globalThis.Tesseract = { createWorker: (l, o, opts) => { setTimeout(() => opts.errorHandler('Network error while fetching eng.traineddata.gz. Response code: 404'), 5); return new Promise(() => {}); } };
  const t0 = Date.now();
  const broken = await failure(ocr.executeOCRScan('data:image/png;base64,x'));
  ok('OCR start-up error rejects promptly instead of hanging', broken && broken.code === 'OCR_UNAVAILABLE' && broken.message.includes('404') && Date.now() - t0 < 2000, broken && broken.message);

  globalThis.Tesseract = { createWorker: () => new Promise(() => {}) };
  const slow = await failure(ocr.executeOCRScan('data:image/png;base64,x', { initTimeoutMs: 50 }));
  ok('OCR start-up that never finishes times out', slow && slow.code === 'OCR_UNAVAILABLE' && slow.message.includes('longer than'), slow && slow.message);
  // WebKit stall (2026-10-19): a worker that started but never answers setParameters hung the scan with no time limit
  let mute = 0;
  globalThis.Tesseract = { createWorker: async () => ({ setParameters: () => new Promise(() => {}), recognize: async () => ({ data: {} }), terminate() { mute++; } }) };
  const deaf = await failure(ocr.executeOCRScan('data:image/png;base64,x', { initTimeoutMs: 50 }));
  await new Promise(r => setTimeout(r, 0));
  ok('a worker that never answers its start-up settings times out like start-up, and is stopped', deaf && deaf.code === 'OCR_UNAVAILABLE' && deaf.message.includes('longer than') && mute === 1, deaf && deaf.message);
  const NormalImage = globalThis.Image;
  globalThis.Image = class { set src(v) {} };
  globalThis.Tesseract = { createWorker: async () => { throw new Error('not reached'); } };
  const undecoded = await failure(ocr.executeOCRScan('data:image/png;base64,x', { initTimeoutMs: 50 }));
  globalThis.Image = NormalImage;
  ok('a photo the browser never finishes preparing ends at the start-up limit instead of hanging', undecoded && undecoded.code === 'OCR_UNAVAILABLE' && undecoded.message.includes('preparing the photo'), undecoded && undecoded.message);
  // The engine stopping in its last start-up step after its files loaded (WebKit, CI run 39702174014): one fresh start,
  // then OCR_START_FAILED ("stopped while starting"), never "files couldn't be reached"; a file that fails is not retried
  {
    let starts = 0, failFirst = 0, stopped = 0;
    globalThis.Tesseract = { createWorker: (l, o, opts) => {
      starts++;
      if (starts <= failFirst) { setTimeout(() => { opts.logger({ status: 'initializing api', progress: 0 }); opts.errorHandler('RuntimeError: Out of bounds memory access'); }, 1); return new Promise(() => {}); }
      return Promise.resolve({ setParameters: async () => {}, recognize: async () => ({ data: { text: 'Jane Doe\njane@example.com', confidence: 88, words: Array.from({ length: 8 }, () => ({ text: 'word', confidence: 90 })) } }), terminate() { stopped++; } });
    } };
    // A start crash the fresh start recovers from is a warning, never a console error: the e2e "no page errors"
    // checks count console errors (main CI 52781909506, iPhone). One that stops twice is still an error.
    const errorsLogged = [], quietError = console.error;
    console.error = (...a) => errorsLogged.push(a.map(String).join(' '));
    failFirst = 1;
    const second = await ocr.executeOCRScan('data:image/png;base64,x');
    ok('the engine stopping while starting gets one fresh start, and the photo is read', second.text.startsWith('Jane Doe') && starts === 2, String(starts));
    ok('a start crash the fresh start recovers from logs no console error', errorsLogged.length === 0, errorsLogged.join(' | '));
    evt = null;   // that read published as it should; the checks below are failures again
    share.globalEventBus.publish(share.Events.VAULT_WIPED, { reason: 'test' });
    await new Promise(r => setTimeout(r, 0));
    starts = 0; failFirst = 2;
    const stoppedTwice = await failure(ocr.executeOCRScan('data:image/png;base64,x'));
    ok('stopping again ends the scan as OCR_START_FAILED after two starts', stoppedTwice && stoppedTwice.code === 'OCR_START_FAILED' && stoppedTwice instanceof ocr.OcrStartFailedError && !ocr.isEngineCrash(stoppedTwice) && stoppedTwice.message.includes('Out of bounds') && starts === 2, stoppedTwice && `${stoppedTwice.code} ${starts}`);
    ok('stopping again logs one console error, after the fresh start', errorsLogged.length === 1 && errorsLogged[0].includes('after a fresh start'), errorsLogged.join(' | '));
    console.error = quietError;
    starts = 0;
    globalThis.Tesseract = { createWorker: (l, o, opts) => { starts++; setTimeout(() => opts.errorHandler('Network error while fetching eng.traineddata.gz. Response code: 404'), 1); return new Promise(() => {}); } };
    const notLoaded = await failure(ocr.executeOCRScan('data:image/png;base64,x'));
    ok('a file that could not be loaded is still OCR_UNAVAILABLE, with no second start', notLoaded && notLoaded.code === 'OCR_UNAVAILABLE' && starts === 1, notLoaded && `${notLoaded.code} ${starts}`);
  }
  ok('failed OCR publishes nothing to the form pipeline', evt === null);

  let created = 0, terminated = 0, psm = null, params = null, result = null, hold = false, psms = [], seenParams = [];
  let stopping = null, order = [];   // stopping: what terminate() returns (a slow stop); order: starts and stops, in turn
  const words = (n, conf) => Array.from({ length: n }, (_, i) => ({ text: `word${i}`, confidence: conf }));
  globalThis.Tesseract = { createWorker: async () => { created++; order.push('start'); return {
    setParameters: async (p) => { params = p; seenParams.push(p); if ('tessedit_pageseg_mode' in p) { psm = p.tessedit_pageseg_mode; psms.push(psm); } },
    recognize: async (image) => (hold ? new Promise(() => {}) : { data: typeof result === 'function' ? result(image) : result }), terminate() { terminated++; order.push('stop'); return stopping ? stopping().then(() => order.push('stopped')) : undefined; } }; } };
  result = { text: 'Jane Doe\njane@example.com', confidence: 88, words: words(8, 90) };
  const r = await ocr.executeOCRScan('data:image/png;base64,x');
  ok('OCR returns raw text and confidence, publishes OCR_TEXT_EXTRACTED', r.text === 'Jane Doe\njane@example.com' && r.confidence === 88 && evt && evt.confidence === 88 && !('simulated' in r));
  ok('OCR_TEXT_EXTRACTED is a signal: no text on the bus', !('text' in evt) && !JSON.stringify(evt).includes('Jane'), JSON.stringify(evt));
  ok('OCR uses sparse-text page segmentation', psm === ocr.OCR_PAGE_SEG_MODE && psm === '11', String(psm));
  evt = null;
  result = { text: 'py A Year op WW es', confidence: 46, words: words(9, 70) };
  const blurry = await failure(ocr.executeOCRScan('data:image/png;base64,x'));
  ok('low-confidence photo with under OCR_CHECK_MIN_WORDS readable words rejected as unreadable (retake)', blurry && blurry.code === 'OCR_UNREADABLE' && blurry.confidence === 46 && blurry.readableWords === 9 && ocr.OCR_CHECK_MIN_WORDS === 10 && evt === null, blurry && blurry.message);
  ok('a photo with no sharp edges is called blurry, not hard lettering', blurry && blurry.sharp === false && blurry.message.includes('too blurry'), blurry && blurry.message);
  // A sharp photo the reader still can't read (raven575, 2026-10-22: a clear card in a handwriting-style font)
  const stripes = (w, h) => { const d = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) d.fill((i % w) % 4 < 2 ? 20 : 235, i * 4, i * 4 + 4); return d; };
  fakePixels = stripes;
  const lettering = await failure(ocr.executeOCRScan('data:image/png;base64,x'));
  fakePixels = (w, h) => new Uint8ClampedArray(w * h * 4).fill(128);
  ok('a sharp photo that still reads as garbage is unreadable with sharp set (hard lettering)', lettering && lettering.code === 'OCR_UNREADABLE' && lettering.sharp === true && lettering.message.includes('lettering') && evt === null, lettering && lettering.message);
  {
    // blurScore: sharp edges score low, the same edges blurred score high, and a flat picture counts as blurry
    const w = 60, h = 40, sharpPic = new Uint8Array(w * h), soft = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) sharpPic[y * w + x] = ((x >> 3) + (y >> 3)) % 2 ? 230 : 25;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let sum = 0, n = 0;
      for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) { const xx = Math.min(w - 1, Math.max(0, x + dx)), yy = Math.min(h - 1, Math.max(0, y + dy)); sum += sharpPic[yy * w + xx]; n++; }
      soft[y * w + x] = sum / n;
    }
    const sharpScore = ocr.blurScore(sharpPic, w, h), softScore = ocr.blurScore(soft, w, h);
    ok('blur score: sharp edges are under the sharp limit, the same edges blurred are over it', sharpScore <= ocr.OCR_SHARP_BLUR && softScore > ocr.OCR_SHARP_BLUR, `${sharpScore.toFixed(2)} ${softScore.toFixed(2)}`);
    ok('blur score: a flat picture has no edges and counts as blurry', ocr.blurScore(new Uint8Array(w * h).fill(90), w, h) === 1);
  }
  result = { text: 'Kai Takahashi 206.555.9876 kai@studiocraft.design', confidence: 84, words: words(4, 90) };
  const minimal = await ocr.executeOCRScan('data:image/png;base64,x');
  ok('a sharp minimal card (4 words) is accepted, not sent back for a retake', minimal.confidence === 84, JSON.stringify(minimal));
  result = { text: 'Jo', confidence: 80, words: words(2, 90) };
  const sparse = await failure(ocr.executeOCRScan('data:image/png;base64,x'));
  ok('photo with too few readable words rejected as unreadable', sparse && sparse.code === 'OCR_UNREADABLE' && sparse.readableWords === 2, sparse && sparse.message);
  result = { text: 'py A Year op WW es', confidence: 46, words: words(12, 70) };
  const ungated = await ocr.executeOCRScan('data:image/png;base64,x', { gate: false });
  ok('gate: false (lab only) returns a reading that failed the unreadable check, marked failedGate', ungated.text === 'py A Year op WW es' && ungated.failedGate && ungated.failedGate.confidence === 46 && ungated.failedGate.readableWords === 12 && ungated.failedGate.sharp === false, JSON.stringify(ungated));
  result = { text: 'Jane Doe\njane@example.com', confidence: 88, words: words(8, 90) };
  ok('a reading that passes the check carries no failedGate', !('failedGate' in await ocr.executeOCRScan('data:image/png;base64,x', { gate: false })));
  // OCR tuning (raven575's yes, 2026-11-20): a low-confidence read with 10+ readable words is kept, every line marked to check
  evt = null;
  result = { text: 'Jane Doe\nSales Manager\n616.555.0140', confidence: 46, words: words(10, 70) };
  const kept = await ocr.executeOCRScan('data:image/png;base64,x');
  ok('a low-confidence read with 10 readable words is kept, marked lowConfidence on the result and every line', kept.lowConfidence === true && !('failedGate' in kept) && kept.lines.length === 3 && kept.lines.every(l => l.lowConfidence === true) && evt && evt.confidence === 46, JSON.stringify(kept));
  result = { text: 'Jane Doe\nSales Manager', confidence: 46, words: [...words(10, 70).map((w, i) => (i < 2 ? w : { ...w, text: 'x' }))] };
  const fewReadable = await failure(ocr.executeOCRScan('data:image/png;base64,x'));
  ok('only readable words count toward the 10 (single letters do not)', fewReadable && fewReadable.code === 'OCR_UNREADABLE' && fewReadable.readableWords === 2, fewReadable && fewReadable.message);
  result = { text: 'Jane Doe\njane@example.com', confidence: 88, words: words(8, 90) };
  const sure = await ocr.executeOCRScan('data:image/png;base64,x');
  ok('a read that passes the check carries no lowConfidence', !('lowConfidence' in sure) && sure.lines.every(l => !('lowConfidence' in l)), JSON.stringify(sure));
  // Handwritten mode (raven575's yes, 2026-12-01, handwriting plan step 4): a shaky handwritten read is kept and checked, not turned down
  result = { text: 'call Juniper\n555 0119', confidence: 38, words: words(3, 60) };
  const shakyHand = await ocr.executeOCRScan('data:image/png;base64,x', { handwriting: true });
  ok('handwritten: a low-confidence read with a readable word is kept, every line marked to check', ocr.HANDWRITING_MIN_WORDS === 1 && shakyHand.lowConfidence === true && shakyHand.lines.length === 2 && shakyHand.lines.every(l => l.lowConfidence === true), JSON.stringify(shakyHand));
  const sameNotHandwritten = await failure(ocr.executeOCRScan('data:image/png;base64,x'));
  ok('the same read without Handwritten is still turned down (cards unchanged)', sameNotHandwritten && sameNotHandwritten.code === 'OCR_UNREADABLE', sameNotHandwritten && sameNotHandwritten.message);
  result = { text: 'Jo', confidence: 80, words: words(2, 90) };
  const fewHand = await ocr.executeOCRScan('data:image/png;base64,x', { handwriting: true });
  ok('handwritten: a sure read with few words is kept too, marked to check', fewHand.lowConfidence === true && fewHand.text === 'Jo', JSON.stringify(fewHand));
  result = { text: 'x . ,', confidence: 20, words: [{ text: 'x', confidence: 20 }, { text: '.', confidence: 20 }] };
  const nothingHand = await failure(ocr.executeOCRScan('data:image/png;base64,x', { handwriting: true }));
  ok('handwritten: a read with no readable word is still turned down', nothingHand && nothingHand.code === 'OCR_UNREADABLE' && nothingHand.readableWords === 0, nothingHand && nothingHand.message);
  result = { text: 'Jane Doe\njane@example.com', confidence: 88, words: words(8, 90) };
  const sureHand = await ocr.executeOCRScan('data:image/png;base64,x', { handwriting: true });
  ok('handwritten: a sure read is not marked to check', !('lowConfidence' in sureHand), JSON.stringify(sureHand));
  ok('OCR worker is started once and reused after a failure', created === 1, String(created));
  ok('OCR asks the engine for second guesses', seenParams.some(p => p.lstm_choice_mode === '2'), JSON.stringify(seenParams));
  // Second black-and-white (raven575's ask, 2026-11-21): an unsure first reading is read again with the local step.
  {
    let reads = 0;
    seenParams = [];
    result = () => (++reads === 1 ? { text: 'Jane Doe\nSales Manager\n616.555.0140', confidence: 62, words: words(12, 70) } : { text: 'Jane Doe\nSales Manager\n616.555.0140\njane@example.com', confidence: 84, words: words(14, 90) });
    const twice = await ocr.executeOCRScan('data:image/png;base64,x');
    ok('second black-and-white: a reading under SECOND_BINARIZE_BELOW is read again with the local step, and the surer one kept',
      ocr.SECOND_BINARIZE_BELOW === 75 && reads === 2 && twice.confidence === 84 && twice.lines.length === 4
      && seenParams.some(p => p.thresholding_method === '2') && seenParams[seenParams.length - 1].thresholding_method === '0', JSON.stringify({ reads, seenParams, c: twice.confidence }));
    reads = 0; seenParams = [];
    result = () => (++reads === 1 ? { text: 'Jane Doe\nSales Manager', confidence: 70, words: words(12, 80) } : { text: 'J', confidence: 40, words: words(1, 40) });
    const kept = await ocr.executeOCRScan('data:image/png;base64,x');
    ok('second black-and-white: a less sure second reading leaves the first', reads === 2 && kept.confidence === 70 && kept.text === 'Jane Doe\nSales Manager', JSON.stringify(kept));
    reads = 0; seenParams = [];
    result = () => { ++reads; return { text: 'Jane Doe\njane@example.com', confidence: 88, words: words(8, 90) }; };
    await ocr.executeOCRScan('data:image/png;base64,x');
    ok('second black-and-white: a sure reading is read once', reads === 1 && !seenParams.some(p => 'thresholding_method' in p), JSON.stringify({ reads, seenParams }));
    // Play 695: a card held the other way reads as near nothing upright (and again with the local step); turned 90° it reads
    reads = 0; seenParams = [];
    result = () => (++reads === 3 ? { text: 'Jane Doe\nSales Manager\n616.555.0140\njane@example.com', confidence: 86, words: words(14, 90) } : { text: '~ |', confidence: 20, words: words(1, 30) });
    const turned = await ocr.executeOCRScan('data:image/png;base64,x');
    // (a weak upright reading is also tried upside down since 2026-12-07: 2 upright reads + 3 turns)
    ok('695: a sideways card is read turned a quarter and the turned reading kept', reads === 5 && turned.confidence === 86 && turned.lines.length === 4 && turned.quarter === 1 && !('lowConfidence' in turned), JSON.stringify({ reads, c: turned.confidence, q: turned.quarter }));
    // raven575's phone run (2026-12-07): a clear card shot sideways read "well enough" and was never turned. Words standing
    // on end (taller than wide) now try the quarter turns even after a sure reading, and a flat reading wins.
    {
      const tall = (n) => Array.from({ length: n }, (_, i) => ({ text: `word${i}`, confidence: 80, bbox: { x0: 0, y0: 0, x1: 10, y1: 60 } }));
      const flat = (n) => Array.from({ length: n }, (_, i) => ({ text: `word${i}`, confidence: 88, bbox: { x0: 0, y0: 0, x1: 60, y1: 10 } }));
      reads = 0;
      result = () => (++reads === 1 ? { text: 'Nexpoint\n616 555 0142', confidence: 80, words: tall(10) } : reads === 2 ? { text: 'Nexpoint Staffing\n616.555.0142\nhello@nexpointstaff.com', confidence: 88, words: flat(10) } : { text: '~', confidence: 30, words: words(1, 30) });
      const upright = await ocr.executeOCRScan('data:image/png;base64,x');
      ok('12-07: a sure reading whose words stand on end is read turned both quarter ways and the flat reading kept',
        reads === 3 && upright.quarter === 1 && upright.confidence === 88, JSON.stringify({ reads, q: upright.quarter, c: upright.confidence }));
      reads = 0;
      result = () => { ++reads; return { text: 'Jane Doe\njane@example.com', confidence: 88, words: flat(8) }; };
      const sure = await ocr.executeOCRScan('data:image/png;base64,x');
      ok('12-07: a sure, flat reading is read once and says it was read upright', reads === 1 && sure.quarter === 0, JSON.stringify({ reads, q: sure.quarter }));
      reads = 0;
      const forced = await ocr.executeOCRScan('data:image/png;base64,x', { forceTurns: true });
      ok('12-07: the app\'s second try (forceTurns) reads a sure card turned both quarter ways and keeps upright when no turn is better', reads === 3 && forced.quarter === 0, JSON.stringify({ reads, q: forced.quarter }));
    }
    reads = 0;
    result = () => { if (++reads === 2) throw new Error('boom'); return { text: 'Jane Doe\nSales Manager', confidence: 70, words: words(12, 80) }; };
    const failedSecond = await ocr.executeOCRScan('data:image/png;base64,x');
    ok('second black-and-white: a failing second read keeps the first reading', failedSecond.confidence === 70 && failedSecond.text === 'Jane Doe\nSales Manager', JSON.stringify(failedSecond));
  }
  const word = (text, confidence) => ({ text, confidence, symbols: [] });
  result = { text: 'W acme.comlKala\nJane Doe', confidence: 80, words: words(6, 90),
    lines: [{ text: 'W acme.comlKala', words: [word('W', 10), word('acme.comlKala', 20)] }, { text: 'Jane Doe', words: [word('Jane', 95), word('Doe', 30)] }] };
  const shaky = await ocr.executeOCRScan('data:image/png;base64,x');
  ok('OCR passes on the words it was unsure of (2+ characters, below the limit)', JSON.stringify(shaky.lines.map(l => l.unsure)) === JSON.stringify([['acme.comlKala'], ['Doe']]) && ocr.OCR_UNSURE_WORD_CONFIDENCE === 50, JSON.stringify(shaky.lines));

  // Second look (bench run 2026-10-18): a line with unsure words is read again as a strip, straight and with its lean
  // corrected, and the surest reading replaces it only when clearly surer
  {
    const box = (x0, y0, x1, y1) => ({ x0, y0, x1, y1 });
    const sym = (text) => text.split('').map(t => ({ text: t, choices: [] }));
    const firstRead = { text: 'W acme.comlKala\nJane Doe', confidence: 80, words: words(6, 90), lines: [
      { text: 'W acme.comlKala', bbox: box(40, 300, 700, 340), words: [{ text: 'W', confidence: 95, bbox: box(40, 300, 70, 340), symbols: sym('W') }, { text: 'acme.comlKala', confidence: 20, bbox: box(90, 300, 700, 340), symbols: sym('acme.comlKala') }] },
      { text: 'Jane Doe', bbox: box(40, 40, 400, 90), words: [{ text: 'Jane', confidence: 95, bbox: box(40, 40, 200, 90), symbols: sym('Jane') }, { text: 'Doe', confidence: 92, bbox: box(220, 40, 400, 90), symbols: sym('Doe') }] }] };
    const strip = (text, confidence) => ({ text, confidence, lines: [{ text, words: [{ text, confidence, bbox: box(0, 0, 10, 10), symbols: sym(text) }] }] });
    const savedImage = globalThis.Image, savedCreate = globalThis.document.createElement;
    const drawn = [];
    globalThis.Image = class { constructor() { this.naturalWidth = this.width = 900; this.naturalHeight = this.height = 520; } set src(v) { setTimeout(() => this.onload && this.onload(), 0); } decode() { return Promise.resolve(); } };
    globalThis.document.createElement = () => ({ width: 0, height: 0, getContext: () => ({ drawImage(...a) { drawn.push(a); }, getImageData: () => ({ data: new Uint8ClampedArray(4) }), putImageData() {}, fillRect() {}, setTransform(...t) { drawn.push(['shear', t[2]]); } }), toDataURL: () => 'data:image/png;base64,strip' });
    // Each read answers by call: first the whole card, then each strip in turn
    const reads = (...strips) => { let n = 0; return () => (n++ === 0 ? firstRead : strips[Math.min(n - 2, strips.length - 1)]); };

    psms = []; drawn.length = 0;
    result = reads(strip('acme.com/KalamazooMI', 40), strip('acme.com/KalamazooMI', 88));
    const looked = await ocr.executeOCRScan('data:image/png;base64,x');
    const web = looked.lines.find(l => l.text.startsWith('W '));
    ok('second look: an unsure line read clearly surer as a straightened strip takes the new reading, its unsure words cleared', web && web.text === 'W acme.com/KalamazooMI' && web.unsure.length === 0, JSON.stringify(looked.lines));
    ok('second look: the sweep stops at the first reading that is sure enough (straight, then leaning backwards)', JSON.stringify(drawn.filter(d => d[0] === 'shear').map(d => d[1])) === JSON.stringify(ocr.SECOND_LOOK_SHEARS.slice(0, 2)) && ocr.SECOND_LOOK_SHEARS[0] === 0 && ocr.SECOND_LOOK_SHEARS[1] < 0, JSON.stringify(drawn.filter(d => d[0] === 'shear')));
    ok('second look: re-reads one line of text, then the engine goes back to sparse text', psms.join() === '7,11', psms.join());
    ok('second look: the first reading\'s letter stays as a runner-up where the readings disagree ("l" under the "/")', web && web.alts.some(a => a.at === 'W acme.com'.length && a.chars[0] === '/' && a.chars.includes('l')), JSON.stringify(web && web.alts));
    ok('second look: a line read right the first time is not read again, and nothing extra is returned', looked.lines.find(l => l.text === 'Jane Doe').unsure.length === 0 && looked.lines.every(l => !('look' in l)), JSON.stringify(looked.lines));

    drawn.length = 0;
    result = reads(strip('acme.c0m/Kaiamaz', 25));
    const kept = await ocr.executeOCRScan('data:image/png;base64,x');
    ok('second look: a strip reading that is not clearly surer changes nothing (the line stays flagged)', kept.lines[0].text === 'W acme.comlKala' && kept.lines[0].unsure.join() === 'acme.comlKala', JSON.stringify(kept.lines[0]));
    ok('second look: with no sure reading every lean is tried', drawn.filter(d => d[0] === 'shear').length === ocr.SECOND_LOOK_SHEARS.length, String(drawn.filter(d => d[0] === 'shear').length));

    let calls = 0;
    result = () => (calls++ === 0 ? firstRead : (() => { throw new Error('engine hiccup'); })());
    psms = [];
    const failed = await ocr.executeOCRScan('data:image/png;base64,x');
    ok('second look: a failing strip read keeps the first reading and puts the engine back to sparse text', failed.lines[0].text === 'W acme.comlKala' && psms[psms.length - 1] === '11', JSON.stringify({ lines: failed.lines, psms }));
    globalThis.Image = savedImage; globalThis.document.createElement = savedCreate;

    ok('second look: only clearly surer readings win', ocr.secondLookWins(20, { text: 'x', confidence: 60 }) && !ocr.secondLookWins(50, { text: 'x', confidence: 60 }) && !ocr.secondLookWins(10, { text: 'x', confidence: 59 }) && !ocr.secondLookWins(10, { text: '', confidence: 90 }) && !ocr.secondLookWins(10, null));
    ok('second look: the new reading replaces the line from its first unsure word on', ocr.joinSecondLook('E jo@acme.c0m', 'jo@acme.c0m', 'jo@acme.com') === 'E jo@acme.com' && ocr.joinSecondLook('W a.com b', 'a.com', 'a.com/b') === 'W a.com/b' && ocr.joinSecondLook('W a.com', 'zzz', 'q') === null);
    ok('second look: the target starts at the first unsure word and spans to the line\'s end', JSON.stringify(ocr.secondLookTarget(firstRead.lines[0], ['acme.comlKala']).box) === JSON.stringify(box(90, 300, 700, 340)) && ocr.secondLookTarget(firstRead.lines[0], []) === null && ocr.secondLookTarget({ text: 'a b', words: [{ text: 'ab', confidence: 9 }] }, ['ab']) === null);
    const merged = ocr.mergeReadingAlts('w PeakLogiciT.com/Kalamazoom\\', [{ at: 11, chars: ['i', 'I', '!', '|'] }], 'w PeakLogiclT.com/KalamazooM\\', []);
    ok('second look: where the readings disagree, the first reading\'s letter and its runner-ups are kept as second guesses', JSON.stringify(merged.find(a => a.at === 11)) === JSON.stringify({ at: 11, chars: ['l', 'i', 'I', '!', '|'] }), JSON.stringify(merged));
    const fm = new (await import(`${R}/modules/mod05-form/formMapper.js`)).ContactFormMapper();
    const straightened = fm.buildFields(fm.classifyLines([{ text: 'Dana Quill' }, { text: 'Portage, MI 49024' }, { text: 'w PeakLogiclT.com/KalamazooM\\', alts: merged }])).fields;
    ok('second look + field mapping: the straightened "PeakLogiclT" becomes PeakLogicIT from the first reading\'s "I"', straightened.websites[0].value === 'PeakLogicIT.com/KalamazooMI' && straightened.organization === 'PeakLogicIT', JSON.stringify([straightened.websites, straightened.organization]));

    // Digits look (raven575's yes, 2026-11-10, accuracy round 1): the phone number in a line is read again allowing only
    // phone characters, and replaces the first reading when it makes a whole number the first reading did not
    {
      const phoneRead = { text: 'Jane Doe\nT (616) S55-O140', confidence: 80, words: words(6, 90), lines: [
        { text: 'Jane Doe', bbox: box(40, 40, 400, 90), words: [{ text: 'Jane', confidence: 95, bbox: box(40, 40, 200, 90), symbols: sym('Jane') }, { text: 'Doe', confidence: 92, bbox: box(220, 40, 400, 90), symbols: sym('Doe') }] },
        { text: 'T (616) S55-O140', bbox: box(40, 300, 600, 340), words: [{ text: 'T', confidence: 95, bbox: box(40, 300, 60, 340), symbols: sym('T') }, { text: '(616)', confidence: 80, bbox: box(80, 300, 200, 340), symbols: sym('(616)') }, { text: 'S55-O140', confidence: 70, bbox: box(210, 300, 600, 340), symbols: sym('S55-O140') }] }] };
      // A digits-only strip as Tesseract gives it: the word scored 0, its digits in the 90s
      const digitStrip = (text, each) => ({ text, confidence: 0, words: [{ text, confidence: 0, symbols: text.split('').map(t => ({ text: t, confidence: each })) }] });
      const reads2 = (...strips) => { let n = 0; return () => (n++ === 0 ? phoneRead : strips[Math.min(n - 2, strips.length - 1)]); };
      globalThis.Image = class { constructor() { this.naturalWidth = this.width = 900; this.naturalHeight = this.height = 520; } set src(v) { setTimeout(() => this.onload && this.onload(), 0); } decode() { return Promise.resolve(); } };
      globalThis.document.createElement = () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }), putImageData() {}, fillRect() {}, setTransform() {} }), toDataURL: () => 'data:image/png;base64,strip' });
      psms = [];
      result = reads2(digitStrip('(616)555-0140', 96));
      const fixed = await ocr.executeOCRScan('data:image/png;base64,x');
      const phone = fixed.lines.find(l => l.text.startsWith('T '));
      ok('digits look: a phone number read with S and O for digits is read again in digits only and fixed', phone && phone.text === 'T (616)555-0140' && phone.unsure.length === 0, JSON.stringify(fixed.lines));
      ok('digits look: reads one line with only phone characters allowed, then the engine goes back to sparse text with no character list', psms.join() === '7,11' && params.tessedit_char_whitelist === '', JSON.stringify({ psms, params }));
      ok('digits look: the name line is left alone and nothing extra is returned', fixed.lines.find(l => l.text === 'Jane Doe') && fixed.lines.every(l => !('digits' in l) && !('look' in l)), JSON.stringify(fixed.lines));

      result = reads2(digitStrip('(616)555-014', 96));
      const short = await ocr.executeOCRScan('data:image/png;base64,x');
      ok('digits look: a digits reading that is not a whole number changes nothing', short.lines.find(l => l.text.startsWith('T ')).text === 'T (616) S55-O140', JSON.stringify(short.lines));

      // Email look (format check l2, HQ-0479): an address that fails the email shape is read again in email characters only
      const mailRead = { text: 'Jane Doe\njane©acme.corn', confidence: 80, words: words(6, 90), lines: [
        { text: 'Jane Doe', bbox: box(40, 40, 400, 90), words: [{ text: 'Jane', confidence: 95, bbox: box(40, 40, 200, 90), symbols: sym('Jane') }, { text: 'Doe', confidence: 92, bbox: box(220, 40, 400, 90), symbols: sym('Doe') }] },
        { text: 'jane©acme.corn', bbox: box(40, 300, 600, 340), words: [{ text: 'jane©acme.corn', confidence: 72, bbox: box(40, 300, 600, 340), symbols: sym('jane©acme.corn') }] }] };
      const mailReads = (strip) => { let n = 0; return () => (n++ === 0 ? mailRead : strip); };
      psms = []; seenParams = [];
      result = mailReads(digitStrip('jane@acme.com', 94));
      const mailed = await ocr.executeOCRScan('data:image/png;base64,x');
      ok('email look: an address read as "jane©acme.corn" is read again in email characters only and fixed', mailed.lines.some(l => l.text === 'jane@acme.com') && mailed.lines.every(l => !('email' in l)), JSON.stringify(mailed.lines));
      ok('email look: the strip allows only email characters, and the engine goes back to no character list after',
        seenParams.some(p => p.tessedit_char_whitelist === ocr.EMAIL_LOOK_CHARS) && params.tessedit_char_whitelist === '' && !/[ ©]/.test(ocr.EMAIL_LOOK_CHARS), JSON.stringify(seenParams));
      ok('email look: a win is counted in the look-win log', ocr.lookWinsOfLastScan().email === 1, JSON.stringify(ocr.lookWinsOfLastScan()));
      result = mailReads(digitStrip('janeacme.com', 99));
      const noAt = await ocr.executeOCRScan('data:image/png;base64,x');
      ok('email look: a reading that is not an email address changes nothing', noAt.lines.some(l => l.text === 'jane©acme.corn'), JSON.stringify(noAt.lines));
      globalThis.Image = savedImage; globalThis.document.createElement = savedCreate;
    }
    ok('digits look: look-alike letters become digits', ocr.asDigits('(6l6) S55-O14O') === '(616) 555-0140' && ocr.asDigits('Sales') === '5a1e5');
    ok('digits look: whole phone numbers are 10 digits, 11 starting with 1, or + and 8-15 digits', ocr.isPhoneDigits('(616) 555-0140') && ocr.isPhoneDigits('1-616-555-0140') && ocr.isPhoneDigits('+44 20 7946 0958') && ocr.isPhoneDigits('616.555.0140 x204')
      && !ocr.isPhoneDigits('616 555 014') && !ocr.isPhoneDigits('2-616-555-0140') && !ocr.isPhoneDigits('(616) S55-0140') && !ocr.isPhoneDigits(''));
    {
      const w = (text, confidence, x0) => ({ text, confidence, bbox: box(x0, 0, x0 + 50, 20) });
      const line = (...ws) => ({ bbox: box(0, 0, 900, 20), words: ws });
      const t = ocr.digitsLookTarget(line(w('M', 95, 0), w('269.38O.6655', 70, 60), w('ext', 90, 300)));
      ok('digits look: the target is the run of phone words, with the words around it kept', t && t.text === '269.38O.6655' && t.box.x0 === 60 && t.box.x1 === 110 && t.before.length === 1 && t.after.length === 1, JSON.stringify(t));
      ok('digits look: a sure number already in digits, a ZIP, a street and a name are not read again',
        ocr.digitsLookTarget(line(w('(616)', 95, 0), w('555-0140', 96, 60))) === null && ocr.digitsLookTarget(line(w('Portage,', 90, 0), w('MI', 90, 60), w('49024', 90, 120))) === null
        && ocr.digitsLookTarget(line(w('1200', 90, 0), w('Maplebridge', 90, 60))) === null && ocr.digitsLookTarget(line(w('Bob', 90, 0), w('Lee', 90, 60))) === null);
      ok('digits look: a sure number with a dropped digit is read again', ocr.digitsLookTarget(line(w('(616)', 96, 0), w('55-0158', 96, 60))) !== null);
      const target = { text: '(616) S55-O140', confidence: 70 };
      ok('digits look: only whole numbers win; a sure number needs a clearly surer reading of the same length',
        ocr.digitsLookWins(target, { text: '(616) 555-0140', confidence: 65 }) && !ocr.digitsLookWins(target, { text: '(616) 555-014', confidence: 99 }) && !ocr.digitsLookWins(target, { text: '(616) 555-0140', confidence: 55 })
        && !ocr.digitsLookWins({ text: '(616) 555-0140', confidence: 80 }, { text: '(616) 556-0140', confidence: 85 }) && ocr.digitsLookWins({ text: '(616) 555-0140', confidence: 80 }, { text: '(616) 556-0140', confidence: 95 })
        && !ocr.digitsLookWins({ text: '(616) 555-0140', confidence: 80 }, { text: '(616) 555-01400', confidence: 99 }) && !ocr.digitsLookWins(target, null));
      ok('email look: an email address is name@domain.tld and nothing else', ocr.isEmailShape('jane@acme.com') && ocr.isEmailShape('j.doe+cards@mail.acme.co.uk')
        && !ocr.isEmailShape('jane©acme.com') && !ocr.isEmailShape('jane@acme') && !ocr.isEmailShape('jane @acme.com') && !ocr.isEmailShape('acme.com') && !ocr.isEmailShape(''));
      const et = ocr.emailLookTarget(line(w('E', 95, 0), w('jo', 80, 60), w('@acme.com', 70, 120)));
      ok('email look: an at sign that starts a word takes the word before it; the label word is kept', et && et.text === 'jo @acme.com' && et.box.x0 === 60 && et.box.x1 === 170 && et.before.length === 1, JSON.stringify(et));
      const et2 = ocr.emailLookTarget(line(w('jo@', 80, 0), w('acme', 80, 60), w('.com', 80, 120), w('Suite', 90, 180)));
      ok('email look: a word ending in @ or a dot takes the next word too, never past the address', et2 && et2.text === 'jo@ acme .com' && et2.after.length === 1, JSON.stringify(et2));
      ok('email look: a sure address already in the email shape, a web address and a name are not read again',
        ocr.emailLookTarget(line(w('jo@acme.com', 95, 0))) === null && ocr.emailLookTarget(line(w('www.acme.com', 60, 0))) === null && ocr.emailLookTarget(line(w('Bob', 40, 0))) === null
        && ocr.emailLookTarget(line(w('jo@acme.com', 70, 0))) !== null && ocr.emailLookTarget(line(w('jo(at)acme.com', 95, 0))) !== null);
      const mt = { text: 'jo©acme.corn', confidence: 70 };
      ok('email look: only whole addresses win; an address already in shape needs a clearly surer reading',
        ocr.emailLookWins(mt, { text: 'jo@acme.com', confidence: 65 }) && !ocr.emailLookWins(mt, { text: 'joacme.com', confidence: 99 }) && !ocr.emailLookWins(mt, { text: 'jo@acme.com', confidence: 55 })
        && !ocr.emailLookWins({ text: 'jo@acme.com', confidence: 80 }, { text: 'jo@acne.com', confidence: 85 }) && ocr.emailLookWins({ text: 'jo@acme.com', confidence: 80 }, { text: 'jo@acne.com', confidence: 95 }) && !ocr.emailLookWins(mt, null));
      ok('digits look: the new digits replace just the run', ocr.joinDigitsLook('M 269.38O.6655 ext', ['269.38O.6655'], '269.380.6655') === 'M 269.380.6655 ext' && ocr.joinDigitsLook('T a b', ['x'], 'y') === null);
      const dw = ocr.digitWords({ words: [{ text: '555', confidence: 0, symbols: [{ text: '5', confidence: 24 }, { text: '5', confidence: 99 }, { text: '5', confidence: 99 }] }, { text: ' ', confidence: 0 }] });
      ok('digits look: words keep every digit (no echo clean-up) and score by their digits', dw.length === 1 && dw[0].text === '555' && Math.round(dw[0].confidence) === 74, JSON.stringify(dw));
    }

    // Garbage check and up to three readings (raven575, 2026-10-20: a light green name read as garbage reached the form)
    const rq = await import(`${R}/modules/mod04-ocr/readingQuality.js`);
    const garbage = ['~: ;\' |_ ,', 'lIlIlI WwWnN', 'Rhtkp Qwxzt', '—_= ~ ^', 'ﬁ{ ,'].filter(text => !rq.isGarbage({ text, confidence: 45 }));
    ok('garbage check: noise, letter-soup and symbol lines are garbage', garbage.length === 0, JSON.stringify(garbage));
    const real = [['Dana Quill', 45], ['Al Wu', 40], ['PeakLogicIT', 70], ['Chief Technology Officer', 52], ['dquill@PeaklLogic\\T.com', 20], ['PeakLogiciT.com/Kalarmazoom\\', 25], ['(616) 555-0140', 15],
        ['1250 Maplebridge Rd Ste 3', 48], ['Portage, MI 49024', 44], ['Ngozi Schwartz', 55], ['LLC', 30]].filter(([text, confidence]) => rq.isGarbage({ text, confidence }));
    ok('garbage check: real names, titles, unsure lines and slipped emails, web addresses and phones are text', real.length === 0, JSON.stringify(real));
    ok('garbage check: a line the engine was barely sure of is garbage unless it is shaped like a field', rq.isGarbage({ text: 'Ihre Aeh Hes', confidence: 22 }) && !rq.isGarbage({ text: 'Ihre Aeh Hes' }) && !rq.isGarbage({ text: '616 555 0140', confidence: 5 }));
    const classified = fm.classifyLines([{ text: 'Dana Quill' }, { text: 'dquill@peaklogicit.com' }]);
    ok('what is missing: nothing when the name and a phone or email are there; name and reach otherwise',
        rq.missingParts(classified).length === 0 && rq.missingParts(fm.classifyLines([{ text: 'dquill@peaklogicit.com' }])).join() === 'name'
        && rq.missingParts(fm.classifyLines([{ text: 'Dana Quill' }, { text: 'Fax (616) 555-0141' }])).join() === 'reach' && rq.missingParts([]).join() === 'name,reach'
        // a company's own card (no person on it, 2026-12-07) is not sent back for a name
        && rq.missingParts([{ text: 'Nexpoint Staffing Partners', role: 'organization' }, { text: '616.555.0142', role: 'phone' }]).length === 0,
        JSON.stringify(classified));
    ok('what is missing: said in words', rq.describeMissing(['name']) === 'the name' && rq.describeMissing(['name', 'reach']) === 'the name or a phone number or email');
    const first = [{ text: 'Rhtkp Qwxzt', confidence: 21 }, { text: 'dquill@peaklogicit.com', confidence: 80 }, { text: '(616) 555-0140', confidence: 85 }];
    const one = rq.mergeReadings([first]);
    ok('one reading: garbage lines are kept as unreadable, in place, so the review can show them', one.length === 3 && one[0].unreadable && !one[1].unreadable && !('reading' in one[0]) && !('garbage' in one[1]), JSON.stringify(one));
    const scraps = rq.mergeReadings([[{ text: 'cad', confidence: 20 }, { text: 'Xe.', confidence: 18 }, { text: 'Rhtkp Qwxzt', confidence: 21 }, { text: 'dquill@peaklogicit.com', confidence: 80 }]]);
    ok('garbage of 3 letters or digits at most is not shown as unreadable (wood grain, build 562 phone run)', scraps.length === 2 && scraps[0].text === 'Rhtkp Qwxzt' && scraps[0].unreadable, JSON.stringify(scraps));
    const second = [{ text: 'Dana Quill', confidence: 82 }, { text: 'dquill@peaklogicit.com', confidence: 70 }, { text: '(616) 555-0140', confidence: 90 }];
    const two = rq.mergeReadings([first, second]);
    ok('two readings: the second photo fills in the name, the first\'s garbage is dropped, and each line is read once', two.map(l => l.text).join('|') === 'Dana Quill|dquill@peaklogicit.com|(616) 555-0140' && two.every(l => !l.unreadable) && two[2].confidence === 90, JSON.stringify(two));
    const three = rq.mergeReadings([[{ text: 'Dana Quill', confidence: 50 }], [{ text: 'Dana Quall', confidence: 58 }], [{ text: 'Dana Quill', confidence: 52 }]]);
    ok('three readings: two that agree outvote a surer third, with no "please check"', three.length === 1 && three[0].text === 'Dana Quill' && three[0].confidence === 52 && !(three[0].unsure || []).length, JSON.stringify(three));
    const split = rq.mergeReadings([[{ text: 'Dana Quill', confidence: 50, alts: [] }], [{ text: 'Dana Quall', confidence: 55, alts: [] }]]);
    ok('two readings that disagree, neither sure: the surer is kept, marked unsure, with the other\'s letter as a second guess', split.length === 1 && split[0].text === 'Dana Quall' && split[0].unsure.length === 2
        && JSON.stringify(split[0].alts.find(a => a.at === 7)) === JSON.stringify({ at: 7, chars: ['a', 'i'] }), JSON.stringify(split));
    const sureOne = rq.mergeReadings([[{ text: 'Dana Quill', confidence: 50 }], [{ text: 'Dana Quall', confidence: 75 }]]);
    ok('two readings that disagree, one sure: the sure one is kept as it is', sureOne[0].text === 'Dana Quall' && !(sureOne[0].unsure || []).length, JSON.stringify(sureOne));
    const stillBad = rq.mergeReadings([[{ text: 'Rhtkp Qwxzt', confidence: 21 }], [{ text: 'Qwrtz Bkkgh', confidence: 18 }, { text: 'jo@acme.com', confidence: 90 }]]);
    ok('garbage in every reading: shown once, from the latest photo, as unreadable; garbage only in an older photo is dropped',
        stillBad.length === 2 && stillBad[0].unreadable && stillBad[0].text === 'Qwrtz Bkkgh' && rq.mergeReadings([[{ text: 'Rhtkp Qwxzt', confidence: 21 }], [{ text: 'jo@acme.com', confidence: 90 }]]).length === 1, JSON.stringify(stillBad));
    ok('photos per card: three at most', rq.MAX_PHOTOS === 3);
    // raven575, 2026-10-22 (base card): a symbol-only logo line was listed, and "Suite 405" came back "Suite 40%"
    const debris = rq.mergeReadings([[{ text: '. {) ——', confidence: 10 }, { text: 'Dana Quill', confidence: 80 }, { text: 'A', confidence: 20 }]]);
    // Since the build 562 phone run (2026-11-23) a stray letter is dropped too (3 letters or digits at most); longer garbage is still listed
    ok('a line with no letter or digit is dropped, not listed; so is a stray letter', debris.length === 1 && debris[0].text === 'Dana Quill', JSON.stringify(debris));
    const suite = 'Maplebridge Road, Suite 40%';
    const mended = rq.mergeReadings([[{ text: suite, confidence: 70, alts: [{ at: 26, chars: '5' }], unsure: [] }]])[0];
    const flagged = rq.fixNumberPercent({ text: suite, alts: [{ at: 26, chars: 'x' }], unsure: [] });
    ok('a "%" after a suite number takes the reader\'s digit guess; without one its word is flagged to check',
        mended.text === 'Maplebridge Road, Suite 405' && !mended.alts.some(a => a.at === 26) && flagged.text === suite && flagged.unsure.join() === '40%', JSON.stringify({ mended, flagged }));
    ok('a "%" after a house number on a street line or after #, too; any other "%" is left alone',
        rq.fixNumberPercent({ text: '795% Main Street', alts: [{ at: 3, chars: '0' }] }).text === '7950 Main Street' && rq.fixNumberPercent({ text: 'Unit #12%' }).unsure.join() === '#12%'
        && rq.fixNumberPercent({ text: '20% off your first visit' }).text === '20% off your first visit' && !rq.fixNumberPercent({ text: '20% off your first visit' }).unsure);
  }

  // "Preparing the reader…": reported only when the engine has to start first
  result = { text: 'Jane Doe\njane@example.com', confidence: 88, words: words(8, 90) };
  let statuses = [];
  await ocr.executeOCRScan('data:image/png;base64,x', { onStatus: s => statuses.push(s) });
  ok('a scan with the engine running reports only "reading"', statuses.join() === 'reading', statuses.join());

  // Every wipe shuts the engine down; the next scan starts a fresh one
  share.globalEventBus.publish(share.Events.VAULT_WIPED, { reason: 'test' });
  await new Promise(res => setTimeout(res, 0));
  ok('a wipe terminates the OCR engine', terminated === 1, String(terminated));
  statuses = [];
  await ocr.executeOCRScan('data:image/png;base64,x', { onStatus: s => statuses.push(s) });
  ok('the first scan after a wipe starts a new engine and says so', created === 2 && statuses.join() === 'starting,reading', `${created} ${statuses.join()}`);
  share.globalEventBus.publish(share.Events.MEMORY_PURGED, { reason: 'idle' });
  await new Promise(res => setTimeout(res, 0));
  ok('an idle purge terminates the OCR engine too', terminated === 2, String(terminated));
  // Warm reader (f2, HQ-0479): the reader starts while the camera is open and cools when it is not needed
  {
    const tick = () => new Promise(res => setTimeout(res, 0));
    const c0 = created, t0 = terminated;
    ok('warm reader: warming starts the reader once, and warming again starts no second one', await ocr.warmOCREngine() === true && await ocr.warmOCREngine() === true && created === c0 + 1, String(created - c0));
    statuses = [];
    const warmed = await ocr.executeOCRScan('data:image/png;base64,x', { onStatus: s => statuses.push(s) });
    ok('warm reader: the scan after warming skips "Preparing the reader" and reads with the warmed reader', statuses.join() === 'reading' && created === c0 + 1, `${statuses.join()} ${created - c0}`);
    ok('stage timings: every scan says how long each step took, in whole ms, and nothing else',
        JSON.stringify(Object.keys(warmed.timings)) === JSON.stringify(ocr.TIMING_STAGES) && Object.values(warmed.timings).every(v => Number.isInteger(v) && v >= 0)
        && ocr.TIMING_STAGES.join() === 'prepMs,startMs,readMs,turnsMs,looksMs', JSON.stringify(warmed.timings));
    const cooled = ocr.coolOCREngine();
    await tick();
    ok('warm reader: cooling stops the reader', cooled === true && terminated === t0 + 1, String(terminated - t0));
    ok('warm reader: cooling with no reader does nothing', ocr.coolOCREngine() === false && terminated === t0 + 1);
    const c1 = created;
    const warming = ocr.warmOCREngine();
    const joined = await ocr.executeOCRScan('data:image/png;base64,x');
    ok('warm reader: a scan that begins while the reader is warming joins that start, no second reader', await warming === true && joined.text.startsWith('Jane Doe') && created === c1 + 1, String(created - c1));
    const t1 = terminated;
    hold = true;
    const held = failure(ocr.executeOCRScan('data:image/png;base64,x'));
    await new Promise(res => setTimeout(res, 20));
    ok('warm reader: cooling never stops a read that is running', ocr.coolOCREngine() === false && terminated === t1, String(terminated - t1));
    share.globalEventBus.publish(share.Events.VAULT_WIPED, { reason: 'test' });
    await held; await tick();
    hold = false;
    ok('warm reader: the reader cools after 90 s unused', ocr.WARM_COOL_MS === 90000);
    // A start under way is never cut off (raven575's yes 21:11 UTC 2026-12-30: WebKit's page died when the camera opened
    // and closed fast, each time starting and killing the reader): cooling lets it finish, then stops it.
    const quickWorker = globalThis.Tesseract.createWorker;
    let letStart;
    globalThis.Tesseract.createWorker = async (...a) => { await new Promise(res => { letStart = res; }); return quickWorker(...a); };
    const c2 = created, t2 = terminated;
    const warmingSlowly = ocr.warmOCREngine();
    await tick();
    const markedCool = ocr.coolOCREngine();
    await tick();
    ok('warm reader: cooling while the reader is starting stops nothing yet', markedCool === true && terminated === t2, String(terminated - t2));
    letStart(); 
    const startedFine = await warmingSlowly;
    for (let i = 0; i < 5; i++) await tick();
    ok('warm reader: a start cooled while under way finishes, then the reader is stopped', startedFine === true && created === c2 + 1 && terminated === t2 + 1, `${startedFine} ${created - c2} ${terminated - t2}`);
    const c3 = created, t3 = terminated;
    const warmingAgain = ocr.warmOCREngine();
    await tick();
    ocr.coolOCREngine();
    const scanning = ocr.executeOCRScan('data:image/png;base64,x');
    await tick();
    letStart();
    const kept = await scanning;
    await warmingAgain;
    for (let i = 0; i < 5; i++) await tick();
    ok('warm reader: a scan that joins a start marked to cool reads with it, and the reader is kept', kept.text.startsWith('Jane Doe') && created === c3 + 1 && terminated === t3, `${created - c3} ${terminated - t3}`);
    globalThis.Tesseract.createWorker = quickWorker;
    ok('warm reader: cooling a reader that is up stops it at once', ocr.coolOCREngine() === true && (await tick(), terminated === t3 + 1), String(terminated - t3));
  }
  // The engine crashing inside Recognize (WebKit, CI run 160): one more read with a fresh reader; other errors are not retried
  {
    const before = { created, terminated };   // the engine was purged just above: it starts, crashes, and a fresh one is started
    let reads = 0;
    result = () => { if (reads++ === 0) { const e = new Error("Out of bounds memory access (evaluating 'Recognize')"); e.name = 'RuntimeError'; throw e; } return { text: 'Jane Doe\njane@example.com', confidence: 88, words: words(8, 90) }; };
    const again = await ocr.executeOCRScan('data:image/png;base64,x');
    await new Promise(r => setTimeout(r, 0));
    ok('an engine crash while reading: the crashed reader is stopped and a fresh one reads the photo once more', again.text.startsWith('Jane Doe') && reads === 2 && created - before.created === 2 && terminated - before.terminated === 1, JSON.stringify({ reads, created: created - before.created, terminated: terminated - before.terminated }));
    reads = 0;
    result = () => { reads++; const e = new Error('Out of bounds memory access'); e.name = 'RuntimeError'; throw e; };
    const twice = await failure(ocr.executeOCRScan('data:image/png;base64,x'));
    ok('a second crash is not retried again: the scan fails after two reads', !!twice && reads === 2, String(reads));
    reads = 0;
    result = () => { reads++; throw new Error('some other failure'); };
    const other = await failure(ocr.executeOCRScan('data:image/png;base64,x'));
    ok('other errors are not retried', !!other && reads === 1 && !ocr.isEngineCrash(new Error('x')) && ['unreachable executed', 'Out of bounds memory access', 'Division by zero', 'access to a null reference'].every(m => ocr.isEngineCrash(Object.assign(new Error(m), { name: 'RuntimeError' }))), String(reads));
    // The fresh reader starts only once the crashed one is gone (iPhone CI job 137281776598: the read after a crash
    // crashed too, right after a wipe had stopped another reader), and the label says "Extracting" again for its read
    reads = 0; order = []; statuses = [];
    stopping = () => new Promise(res => setTimeout(res, 50));
    result = () => { if (reads++ === 0) { const e = new Error('Out of bounds memory access'); e.name = 'RuntimeError'; throw e; } return { text: 'Jane Doe\njane@example.com', confidence: 88, words: words(8, 90) }; };
    const waited = await ocr.executeOCRScan('data:image/png;base64,x', { onStatus: s => statuses.push(s) });
    ok('after a crash the fresh reader starts only once the crashed one has stopped', waited.text.startsWith('Jane Doe') && order.join() === 'stop,stopped,start', order.join());
    ok('after a crash the read is shown as reading again once the fresh reader is up', statuses.join() === 'reading,starting,reading', statuses.join());
    // A stop that never ends holds the fresh reader back RETIRE_WAIT_MS at most
    reads = 0; order = [];
    stopping = () => new Promise(() => {});
    const t0 = Date.now();
    const stuck = await ocr.executeOCRScan('data:image/png;base64,x');
    const waitedMs = Date.now() - t0;
    ok('a crashed reader that never stops holds the fresh one back RETIRE_WAIT_MS at most', stuck.text.startsWith('Jane Doe') && order.join() === 'stop,start' && waitedMs >= ocr.RETIRE_WAIT_MS - 50 && waitedMs < ocr.RETIRE_WAIT_MS + 1500, `${order.join()} ${waitedMs} ms`);
    // A wipe stops the reader too: the next scan's reader starts after it has stopped
    order = []; stopping = () => new Promise(res => setTimeout(res, 50));
    share.globalEventBus.publish(share.Events.VAULT_WIPED, { reason: 'test' });
    await ocr.executeOCRScan('data:image/png;base64,x');
    ok('after a wipe the next scan starts its reader only once the old one has stopped', order.join() === 'stop,stopped,start', order.join());
    stopping = null;
    result = { text: 'Jane Doe\njane@example.com', confidence: 88, words: words(8, 90) };
  }

  // A wipe during a scan ends it quietly, and nothing is published
  hold = true; evt = null;
  const running = failure(ocr.executeOCRScan('data:image/png;base64,x'));
  await new Promise(res => setTimeout(res, 20));
  share.globalEventBus.publish(share.Events.VAULT_WIPED, { reason: 'left the page' });
  const stopped = await running;
  ok('a wipe during a scan ends it with OCR_CANCELLED and publishes nothing', stopped && stopped.code === 'OCR_CANCELLED' && evt === null, stopped && stopped.message);
  hold = false;

  // A read that never answers (a phone stopped the engine) times out, and the next scan gets a fresh engine
  await ocr.executeOCRScan('data:image/png;base64,x');
  const before = { created, terminated };
  hold = true; evt = null;
  const hung = await failure(ocr.executeOCRScan('data:image/png;base64,x', { readTimeoutMs: 50 }));
  await new Promise(res => setTimeout(res, 0));
  ok('a read that never finishes times out with OCR_TIMEOUT and stops the engine', hung && hung.code === 'OCR_TIMEOUT' && terminated === before.terminated + 1 && evt === null && ocr.OCR_READ_TIMEOUT_MS === 55000, hung && hung.message);
  hold = false; statuses = [];
  await ocr.executeOCRScan('data:image/png;base64,x', { onStatus: s => statuses.push(s) });
  ok('the scan after a timeout starts a fresh engine', created === before.created + 1 && statuses.join() === 'starting,reading', `${created} ${statuses.join()}`);
  // A later pass running out of time stops the reader mid-scan (Night Shift 2026-11-28 hang, band card 143 on 11-29).
  // Tesseract.js 5.1.1 never answers a job sent to a stopped reader, so every later step must not wait on it.
  {
    const sharedTesseract = globalThis.Tesseract;
    share.globalEventBus.publish(share.Events.VAULT_WIPED, { reason: 'test' });
    await new Promise(res => setTimeout(res, 0));
    let reads = 0, stoppedReaders = 0;
    globalThis.Tesseract = { createWorker: async () => { let dead = false; return {
      setParameters: async () => (dead ? new Promise(() => {}) : undefined),
      recognize: async () => {
        if (dead) return new Promise(() => {});
        reads++;
        if (reads === 4) return new Promise(() => {});   // the second turned read runs out of time: the reader is stopped
        return { data: reads === 3 ? { text: 'Jane Doe\nSales Manager\n616.555.0140\njane@example.com', confidence: 70, words: words(14, 90) } : { text: '~ |', confidence: 20, words: words(1, 30) } };
      },
      terminate() { dead = true; stoppedReaders++; } }; } };
    const limit = new Promise(res => setTimeout(() => res('still waiting after 3 s'), 3000));
    const late = await Promise.race([ocr.executeOCRScan('data:image/png;base64,x', { readTimeoutMs: 50 }).catch(e => e), limit]);
    ok('a pass that runs out of time mid-scan: the scan still ends, with the best reading so far, and never waits on the stopped reader',
      late && late.text === 'Jane Doe\nSales Manager\n616.555.0140\njane@example.com' && late.confidence === 70 && reads === 4 && stoppedReaders === 1,
      typeof late === 'string' ? late : JSON.stringify({ reads, stoppedReaders, text: late && late.text, error: late && late.message }));
    globalThis.Tesseract = sharedTesseract;
  }
  const curve = [0, 2000, 10000, 27500, 50000, 55000, 90000].map(t => ocr.readProgress(t));
  ok('the read wash fills fast, then slower than real time, full exactly at the 55 s read limit', curve[0] === 0 && curve[3] === 0.75 && curve[5] === 1 && curve[6] === 1 && curve.every((v, i) => i === 0 || v >= curve[i - 1]) && curve[2] > 10000 / 55000, curve.join());
  ok('OCR no longer exposes a duplicate parser', !('parseExtractedTextToSchema' in ocr));

  // The Read card (readCard.js): stepped fades, the Looks right timings, the lane
  const read = await import(`${R}/modules/mod04-ocr/readCard.js`);
  ok('MOD04 0.8 run: the start-up label shows how far it is', read.startLabel(0.75) === 'Preparing the reader… 75%' && read.startLabel(0) === 'Preparing the reader…' && read.startLabel(null) === 'Preparing the reader…');
  ok('read card: motion stepped at 26 fps, blink-out and Looks right fade are quick (under 300 ms each)', read.STEP_FPS === 26 && read.BLINK_MS > 0 && read.BLINK_MS < 300 && read.CHECK_FADE_MS > 0 && read.CHECK_FADE_MS < 300 && read.CHECK_NOTE_AT > 0 && read.CHECK_NOTE_AT < 1);
  ok('read card: ease in and out starts at 0, passes 0.5 halfway, lands at 1', read.easeInOut(0) === 0 && read.easeInOut(0.5) === 0.5 && read.easeInOut(1) === 1 && read.easeInOut(0.25) < 0.25 && read.easeInOut(0.75) > 0.75);
  const steps = [0, 10, 40, 80, 120, 220, 500].map(t => read.fadeAt(1, 0, t, 220));
  ok('read card: a fade moves in frame steps and lands exactly on its target', steps[0] === 1 && steps[1] === 1 && steps.every((v, i) => i === 0 || v <= steps[i - 1]) && steps[5] === 0 && steps[6] === 0, steps.join());
  const faded = { style: {} };
  await read.fade(faded, 1, 0, 220, { instant: true });
  ok('read card: under reduce motion a fade is instant', faded.style.opacity === '0');
  const quick = { style: {} }; let t = 0;
  const p = read.fade(quick, 1, 0, 100, { instant: false, now: () => (t += 60) });
  await p;
  ok('read card: a fade lands on its target when its time is up', quick.style.opacity === '0');
  ok('read card: the reader-files message says the files could not be reached and the form was not changed', /files couldn't be reached/.test(read.READER_UNAVAILABLE_MESSAGE) && /form was not changed/.test(read.READER_UNAVAILABLE_MESSAGE));
  const readCode = (await import('node:fs')).readFileSync(`${R}/modules/mod04-ocr/readCard.js`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  ok('read card: stays in its lane (imports only the bus and its own reader, stores nothing, publishes nothing, no HTML strings, no fetch)',
    (readCode.match(/^import .* from '([^']+)'/gm) || []).every(l => l.includes('share/eventBus.js') || l.includes("'./ocrWorker.js'"))
    && !/localStorage|sessionStorage|indexedDB|document\.cookie|innerHTML|fetch\(|publish\(/.test(readCode));
  // 0.8 redo R3 (Creative's mock-up): the type chip's words and the flag's lead
  ok('read card (0.8): the type chip shows the role\'s label without the picker\'s note in brackets', read.chipLabel('Phone (type from label)') === 'Phone' && read.chipLabel('Work phone') === 'Work phone' && read.chipLabel('City / State / ZIP') === 'City / State / ZIP' && read.chipLabel(undefined) === '');
  ok('read card (0.8): a flagged line leads with words that say to check it', read.CHECK_LEAD === 'Check this line.');
  {
    // An icon is named under a line it fits, not under one left on Ignore or put in Notes (build 562 phone run)
    const fake = () => { const el = { children: [], attrs: {}, classList: { add() {}, toggle() {} }, append(...c) { el.children.push(...c); }, setAttribute(k, v) { el.attrs[k] = v; }, addEventListener() {}, add() {} }; return el; };
    const savedCreate = globalThis.document.createElement, savedNs = globalThis.document.createElementNS, savedOption = globalThis.Option;
    globalThis.document.createElement = fake; globalThis.document.createElementNS = fake; globalThis.Option = function Option() {};
    const named = (el) => el.children.flatMap(c => (c && c.id && c.id.startsWith('ocrLineIcon') ? [c.textContent] : (c && c.children ? named(c) : [])));
    const rowsOut = read.renderReviewRows([{ text: 'jo@acme.com', role: 'email', icon: 'email' }, { text: 'Acme Studio 20', role: 'ignore', icon: 'email' }, { text: 'Your partner', role: 'notes', icon: 'web' }],
      { roles: [['email', 'Email'], ['ignore', 'Ignore'], ['notes', 'Notes']], iconNames: { email: 'Email icon', web: 'Web icon' } });
    globalThis.document.createElement = savedCreate; globalThis.document.createElementNS = savedNs; globalThis.Option = savedOption;
    ok('read card: an icon is named under a line it fits, not under one on Ignore or in Notes', rowsOut.map(r => named(r).join()).join('|') === 'Email icon||', rowsOut.map(r => named(r).join()).join('|'));
  }
  ok('read card (0.8): the thumbnail helper shows and drops the photo, and is dropped on a wipe or a purge', typeof read.readThumb.show === 'function' && typeof read.readThumb.hide === 'function'
    && /subscribe\(Events\.VAULT_WIPED, \(\) => readThumb\.hide\(\)\)/.test(readCode) && /subscribe\(Events\.MEMORY_PURGED, \(\) => readThumb\.hide\(\)\)/.test(readCode));
  console.log = origLog; console.error = origErr; delete globalThis.Tesseract;
}

// MOD01 worker network lock (workerGuard.js) in a fake worker scope
{
  const vm = await import('node:vm'); const fs = await import('node:fs');
  const code = fs.readFileSync(`${R}/modules/mod01-shell/workerGuard.js`, 'utf8');
  const run = (hash) => {
    const loaded = [], fetched = [];
    class XHR { open(m, u) { this.url = u; } }
    const self = { location: { href: `http://localhost/src/modules/mod01-shell/workerGuard.js${hash}` }, fetch: async (u) => { fetched.push(u); return 'ok'; },
      importScripts: (...u) => loaded.push(...u), XMLHttpRequest: XHR, WebSocket: class {} };
    const ctx = vm.createContext({ self, XMLHttpRequest: XHR, Request: class {}, URL, console: { warn() {} }, Promise, TypeError, Error, decodeURIComponent });
    let error = null;
    try { vm.runInContext(code, ctx); } catch (e) { error = e; }
    return { self, ctx, loaded, fetched, error };
  };
  const good = run('#' + encodeURIComponent('http://localhost/src/vendor/tesseract/worker.min.js'));
  ok('worker lock loads the same-origin Tesseract worker', !good.error && good.loaded.join() === 'http://localhost/src/vendor/tesseract/worker.min.js', String(good.error));
  const local = await good.self.fetch('http://localhost/src/vendor/tesseract/lang/eng.traineddata.gz');
  const remote = await good.self.fetch('https://example.com/x').then(() => 'ALLOWED', () => 'blocked');
  ok('worker lock allows same-origin fetch and blocks other hosts', local === 'ok' && remote === 'blocked' && good.fetched.length === 1);
  let xhr = 'ALLOWED'; try { new good.ctx.XMLHttpRequest().open('GET', 'https://example.com/'); } catch (e) { xhr = 'blocked'; }
  let imp = 'ALLOWED'; try { good.self.importScripts('https://cdn.example.com/x.js'); } catch (e) { imp = 'blocked'; }
  let ws = 'ALLOWED'; try { new good.self.WebSocket('wss://example.com'); } catch (e) { ws = 'blocked'; }
  ok('worker lock blocks XHR, importScripts and WebSocket to other hosts', xhr === 'blocked' && imp === 'blocked' && ws === 'blocked', [xhr, imp, ws].join());
  const evil = run('#' + encodeURIComponent('https://example.com/evil.js'));
  ok('worker lock refuses to load a worker script from another host', evil.error && evil.loaded.length === 0);
  // Model pin (Vault, HQ-0427): the guard's fingerprint is the bundled model's, and a swapped model is refused.
  const nodeCrypto = await import('node:crypto');
  const model = fs.readFileSync(`${R}/vendor/tesseract/lang/eng.traineddata.gz`);
  const pinned = (code.match(/MODEL_SHA256 = '([0-9a-f]{64})'/) || [])[1];
  ok('model pin: the guard pins the bundled model\'s sha256', pinned === nodeCrypto.createHash('sha256').update(model).digest('hex'));
  const asResponse = (bytes) => ({ ok: true, clone() { return this; }, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
  const pin = (bytes) => {
    class XHR { open() {} }
    const self = { location: { href: `http://localhost/src/modules/mod01-shell/workerGuard.js#${encodeURIComponent('http://localhost/src/vendor/tesseract/worker.min.js')}` },
      fetch: async () => asResponse(bytes), importScripts() {}, XMLHttpRequest: XHR, crypto: globalThis.crypto };
    vm.runInContext(code, vm.createContext({ self, XMLHttpRequest: XHR, Request: class {}, URL, console: { warn() {} }, Promise, TypeError, Error, decodeURIComponent, Uint8Array, Array }));
    return self.fetch('http://localhost/src/vendor/tesseract/lang/eng.traineddata.gz').then(() => 'loaded', (e) => e.message);
  };
  const swapped = Buffer.from(model); swapped[100] ^= 0xff;
  const [kept, refused] = await Promise.all([pin(model), pin(swapped)]);
  ok('model pin: the bundled model loads and a changed one is refused', kept === 'loaded' && /pinned fingerprint/.test(refused), `${kept} / ${refused}`);
}

// MOD06 3D Card: logo trimming and tone (pure pixel logic), and the card look kept in the contact
{
  const card = await import(`${R}/modules/mod06-gui/card3dView.js`);
  const c = share.createEmptyContact();
  ok('empty contact: no logo, Sans typeface', c.logoDisplay === null && c.avatarBase64 === null && c.cardFont === 'font-sans');
  const n = share.normalizeContact({ ...c, logoDisplay: 'data:image/png;base64,AAAA', cardFont: 'font-serif' });
  ok('normalize keeps the card logo and typeface', n.logoDisplay === 'data:image/png;base64,AAAA' && n.cardFont === 'font-serif');
  ok('the card-only logo never goes into the vCard', !share.formatVCard({ firstName: 'A', lastName: 'B', logoDisplay: 'data:image/png;base64,AAAA' }).includes('PHOTO'));

  // A 20 x 10 image with a 4 x 2 block at (8, 4).
  const image = (bg, ink) => {
    const px = new Uint8ClampedArray(20 * 10 * 4);
    for (let i = 0; i < 200; i++) px.set(bg, i * 4);
    for (let y = 4; y < 6; y++) for (let x = 8; x < 12; x++) px.set(ink, (y * 20 + x) * 4);
    return px;
  };
  const clear = card.logoBounds(image([0, 0, 0, 0], [10, 20, 30, 255]), 20, 10);
  ok('transparent logo trimmed to what is not see-through (2 px margin)', clear.transparent && clear.x === 6 && clear.y === 2 && clear.w === 8 && clear.h === 6, JSON.stringify(clear));
  const solid = card.logoBounds(image([255, 0, 0, 255], [255, 255, 255, 255]), 20, 10);
  ok('opaque logo trimmed to what differs from its edge colour', !solid.transparent && solid.edge === 'rgb(255,0,0)' && solid.x === 6 && solid.w === 8 && solid.h === 6, JSON.stringify(solid));
  const blank = card.logoBounds(image([255, 255, 255, 255], [255, 255, 255, 255]), 20, 10);
  ok('plain image is kept whole', blank.x === 0 && blank.y === 0 && blank.w === 20 && blank.h === 10, JSON.stringify(blank));

  const all = { x: 0, y: 0, w: 20, h: 10 };
  ok('tone: mostly light, mostly dark, mixed, see-through',
    card.toneOf(image([250, 250, 250, 255], [250, 250, 250, 255]), 20, all) === 'light'
    && card.toneOf(image([10, 10, 10, 255], [10, 10, 10, 255]), 20, all) === 'dark'
    && card.toneOf(image([128, 128, 128, 255], [128, 128, 128, 255]), 20, all) === null
    && card.toneOf(image([0, 0, 0, 0], [0, 0, 0, 0]), 20, all) === null);

  // Redesign step 8: the eight fall themes, each a card colour, an ink and an accent that read well together
  const themes = Object.values(card.THEMES);
  ok('eight fall palettes in the order of the plan', themes.map(t => t.label).join('|') === 'Pumpkin|Maple|Harvest Gold|Cranberry|Spruce|Sage|Slate Blue|Twilight');
  ok('every theme: ink on the card reads at 4.5:1 or better, the initials (card colour on the accent) at 3:1 or better',
    themes.every(t => card.contrastRatio(t.ink, t.card) >= 4.5 && card.contrastRatio(t.card, t.accent) >= 3), themes.map(t => `${t.label} ${card.contrastRatio(t.ink, t.card).toFixed(1)}/${card.contrastRatio(t.card, t.accent).toFixed(1)}`).join(', '));
  ok('contrast ratio: white on black is 21, a colour on itself 1', Math.abs(card.contrastRatio('#fff', '#000') - 21) < 0.01 && card.contrastRatio('#e8792b', '#e8792b') === 1);
  ok('an old palette key (a card held through a lock) and an unknown one land on a fall theme', card.themeKeyOf('ocean') === 'slateblue' && card.themeKeyOf('sunset') === 'pumpkin' && card.themeKeyOf('nope') === card.DEFAULT_THEME && card.themeKeyOf('maple') === 'maple' && card.THEMES[card.DEFAULT_THEME]);

  // The ten pilots as sample contacts (raven575, 2026-10-22): "Name the Animal", fictional numbers, a vCGE.APP Gmail
  // plus-address, a vcge.app team page and a bench at Hangar 01, a bundled animal logo each, licence kept
  const fs6 = await import('node:fs');
  ok('ten samples, one per pilot plus the Banker and the PM, all at Team vCGE as "Name the Animal"', card.PRESETS.length === 10 && card.PRESETS.every(p => p.organization === 'Team vCGE' && p.firstName && /^the [A-Z]/.test(p.lastName))
    && card.PRESETS.map(p => `${p.firstName} ${p.lastName}`).join(',') === 'Shutout the Box Turtle,Ghost the Raccoon,Iris the Lynx,Glyph the Owl,Pidge the Octopus,Flipside the Chameleon,Checkers the Zebra,Airlock the Falcon,Tally the Hamster,Cornerstone the Elephant');
  ok('samples use only the reserved 555-01xx numbers, a vcge.app+name Gmail address and their vcge.app team page', card.PRESETS.every(p => p.phones.every(ph => /^\+1 \(202\) 555-01\d\d$/.test(ph.value))
    && p.emails.length === 1 && p.emails[0].value === `vcge.app+${p.firstName.toLowerCase()}@gmail.com`
    && /^https:\/\/vcge\.app\/team_members\/(mod0[1-8]|bnk01|pm-vcge-00)-[a-z]+$/.test(p.websites[0].value) && p.websites[0].value.endsWith(`-${p.firstName.toLowerCase()}`)
    && p.websites.slice(1).every(w => /^https:\/\/instagram\.com\/example$/.test(w.value)))
    && card.PRESETS.find(p => p.firstName === 'Glyph').websites[0].value === 'https://vcge.app/team_members/mod04-glyph'
    && card.PRESETS.find(p => p.firstName === 'Cornerstone').websites[0].value === 'https://vcge.app/team_members/pm-vcge-00-cornerstone', JSON.stringify(card.PRESETS.map(p => [p.phones, p.emails, p.websites])));
  ok('each sample lives at its own bench on Flight Deck Way, Hangar 01, Herd of Helpers HEADQUARTERS', card.PRESETS.every(p => /^\d Flight Deck Way, [A-Z][A-Za-z ]+$/.test(p.street) && p.unitType === 'Hangar' && p.unitNumber === '01'
    && p.city === 'Herd of Helpers HEADQUARTERS' && p.state === 'OH' && p.zip === '44101') && new Set(card.PRESETS.map(p => p.street)).size === 10
    && card.PRESETS.find(p => p.firstName === 'Glyph').street === '4 Flight Deck Way, Reading Room', card.PRESETS.map(p => p.street).join(' | '));
  ok('every sample names a fall theme and a bundled animal logo that exists, with the Noto licence beside it',
    card.PRESETS.every(p => card.THEMES[p.themePalette] && /^src\/vendor\/icons\/animals\/[a-z]+\.svg$/.test(p.logo) && fs6.existsSync(`${R}/../${p.logo}`))
    && fs6.existsSync(`${R}/vendor/icons/animals/LICENSE-noto-emoji.txt`) && fs6.readFileSync(`${R}/vendor/icons/animals/LICENSE-noto-emoji.txt`, 'utf8').includes('Apache License'), card.PRESETS.map(p => p.logo).join(' '));
  ok('plain edition: ten made-up people with no logo, the same fields and extras as the pilots, reserved numbers and example.com only',
    card.PLAIN_PRESETS.length === 10 && card.PLAIN_PRESETS.every(p => !p.logo && p.firstName && p.lastName && p.organization && p.jobTitle && card.THEMES[p.themePalette]
      && p.phones.every(ph => /^\+1 \(202\) 555-01\d\d$/.test(ph.value)) && p.emails.every(e => /@example\.com$/.test(e.value)) && p.websites.every(w => /^https:\/\/(example\.com|instagram\.com\/example)/.test(w.value)))
    && card.PLAIN_PRESETS.map(p => p.phones.length + p.websites.length + (p.namePrefix || '') + (p.nameSuffix ? 'S' : '')).join() === card.PRESETS.map(p => p.phones.length + p.websites.length + (p.namePrefix || '') + (p.nameSuffix ? 'S' : '')).join()
    && card.PLAIN_PRESETS.map(p => p.themePalette).join() === card.PRESETS.map(p => p.themePalette).join()
    && !JSON.stringify(card.PLAIN_PRESETS).match(/vCGE|Shutout|Ghost|Iris|Glyph|Pidge|Flipside|Checkers|Airlock|Tally|Cornerstone|pilot|Herd|Flight Deck|gmail/i), card.PLAIN_PRESETS.map(p => p.label).join());
  ok('initials: first name and last name, a leading "the" skipped (Ghost the Raccoon is GR, Shutout the Box Turtle SB)',
    card.initialsOf({ firstName: 'Ghost', lastName: 'the Raccoon' }) === 'GR' && card.initialsOf({ firstName: 'Shutout', lastName: 'the Box Turtle' }) === 'SB'
    && card.initialsOf({ firstName: 'jane', lastName: 'doe' }) === 'JD' && card.initialsOf({ firstName: 'Ana', lastName: 'Theron' }) === 'AT'
    && card.initialsOf({ firstName: 'Tom', lastName: 'The' }) === 'TT' && card.initialsOf({ firstName: 'Ana' }) === 'VC' && card.initialsOf() === 'VC'
    && card.PRESETS.map(card.initialsOf).join() === 'SB,GR,IL,GO,PO,FC,CZ,AF,TH,CE');
  ok('the sample logo files are plain SVG drawings (no scripts, no links out)', card.PRESETS.every(p => { const t = fs6.readFileSync(`${R}/../${p.logo}`, 'utf8'); return t.startsWith('<svg') && !/<script|<a[\s>]|href=|on[a-z]+=|url\((?!#)|http(?!:\/\/www\.w3\.org\/)/i.test(t); }));

  // White background removal: the white joined to the edge goes see-through, white inside the logo stays
  const white = () => {
    const px = new Uint8ClampedArray(8 * 8 * 4).fill(255);                         // all white, opaque
    for (let y = 2; y < 6; y++) for (let x = 2; x < 6; x++) px.set([200, 0, 0, 255], (y * 8 + x) * 4);   // a red block
    px.set([255, 255, 255, 255], (3 * 8 + 3) * 4);                                 // a white hole in it
    px.set([230, 230, 230, 255], (0 * 8 + 7) * 4);                                 // a light grey corner pixel
    return px;
  };
  const w8 = white();
  const cleared = card.removeWhite(w8, 8, 8);
  ok('the white around the logo is removed, with a soft edge for near-white', cleared === 48 && w8[3] === 0 && w8[(0 * 8 + 7) * 4 + 3] > 0 && w8[(0 * 8 + 7) * 4 + 3] < 255, `${cleared} ${w8[3]} ${w8[(0 * 8 + 7) * 4 + 3]}`);
  ok('the logo and the white inside it are untouched', w8[(2 * 8 + 2) * 4 + 3] === 255 && w8[(3 * 8 + 3) * 4 + 3] === 255);
  ok('isWhite reads an edge colour', card.isWhite('rgb(255,255,255)') && card.isWhite('rgb(240, 238, 236)') && !card.isWhite('rgb(200,0,0)') && !card.isWhite(''));

  // The trace: outlines of a cell mask as closed loops, a hole as a second loop, touching corners kept apart
  const one = new Uint8Array(9); one[4] = 1;
  ok('one cell: one square loop', JSON.stringify(card.outlines(one, 3, 3)) === '[[[1,1],[2,1],[2,2],[1,2]]]');
  const ring = new Uint8Array([1, 1, 1, 1, 0, 1, 1, 1, 1]);
  ok('a ring: the outside and the hole, the hole the other way round', JSON.stringify(card.outlines(ring, 3, 3)) === '[[[0,0],[3,0],[3,3],[0,3]],[[2,1],[1,1],[1,2],[2,2]]]');
  ok('two cells touching at a corner stay two loops', card.outlines(new Uint8Array([1, 0, 0, 1]), 2, 2).length === 2);
  ok('soften cuts each corner back half a cell, so a long side stays straight', JSON.stringify(card.soften([[0, 0], [4, 0], [4, 4], [0, 4]])) === '[[0,0.5],[0.5,0],[3.5,0],[4,0.5],[4,3.5],[3.5,4],[0.5,4],[0,3.5]]');
  const box = { x: 0, y: 0, w: 20, h: 10, transparent: false, edge: 'rgb(255,255,255)' };
  const traced = card.traceLogo(image([255, 255, 255, 255], [20, 20, 20, 255]), 20, box);
  ok('a dark mark on white traces to one path filled with currentColor, marked as the module\'s own', /^<svg [^>]*data-vcge-trace="1"[^>]*viewBox="0 0 20 10"><path fill="currentColor" fill-rule="evenodd" d="M[^"]+Z"\/><\/svg>$/.test(traced.svg || ''), traced.svg || traced.reason);
  const mixed = image([255, 255, 255, 255], [20, 20, 20, 255]);
  for (let x = 8; x < 10; x++) for (let y = 4; y < 6; y++) mixed.set([250, 240, 30, 255], (y * 20 + x) * 4);   // half the mark yellow
  ok('a mark of two colours is not traced (kept as is)', card.traceLogo(mixed, 20, box).reason === 'colours');
  ok('colour distance to the ink-to-background line: on it 0, off it the gap', card.distanceToInkLine([128, 128, 128], [0, 0, 0], [255, 255, 255]) === 0 && Math.round(card.distanceToInkLine([255, 0, 0], [0, 0, 0], [255, 255, 255])) === 208 && card.distanceToInkLine([10, 10, 10], [0, 0, 0], [0, 0, 0]) > 17);
  ok('the line runs on past the ink\'s average: the solid ink, darker than the average, is on it; nothing is on it behind the background', card.distanceToInkLine([17, 34, 51], [59, 72, 84], [255, 255, 255]) < 15 && Math.round(card.distanceToInkLine([255, 255, 255], [59, 72, 84], [255, 255, 255])) === 0 && card.distanceToInkLine([0, 0, 0], [255, 255, 255], [128, 128, 128]) > 200);
  // D1: the rim's tint, from the vCard photo (the corner is the background the logo was laid on)
  const photo = (back, mark, share = 0.25) => { const px = new Uint8ClampedArray(100 * 4); for (let i = 0; i < 100; i++) px.set(i >= 100 * (1 - share) ? mark : back, i * 4); return px; };
  ok('rim tint: a red mark on white gives red', card.logoTint(photo([255, 255, 255, 255], [220, 20, 20, 255]), 100) === 'rgb(220, 20, 20)');
  ok('rim tint: a blue mark on the dark slate behind a light logo gives blue, not the slate', card.logoTint(photo([30, 41, 59, 255], [29, 78, 216, 255]), 100) === 'rgb(29, 78, 216)');
  ok('rim tint: white lettering on an opaque red logo gives the red', card.logoTint(photo([200, 0, 0, 255], [255, 255, 255, 255]), 100) === 'rgb(200, 0, 0)');
  ok('rim tint: a grey logo on white gives its grey; a photo of its background only gives none', card.logoTint(photo([255, 255, 255, 255], [90, 90, 90, 255]), 100) === 'rgb(90, 90, 90)' && card.logoTint(photo([255, 255, 255, 255], [250, 250, 250, 255]), 100) === null);
  ok('a hold on a toast is 0.4 s or longer', card.TOAST_HOLD_MS === 400);
  const card3dSrc = (await import('node:fs')).readFileSync(`${R}/modules/mod06-gui/card3dView.js`, 'utf8');
  ok('a toast press is timed by its events (finger down to finger up), not by when the page ran the handler',
    card.isHold(1000, 1399) === false && card.isHold(1000, 1400) === true
    && /downAt = e\.timeStamp/.test(card3dSrc) && /upAt = e\.timeStamp/.test(card3dSrc)
    && !/downAt = Date\.now\(\)/.test(card3dSrc));
  ok('a blank image is too faint to trace', card.traceLogo(image([255, 255, 255, 255], [255, 255, 255, 255]), 20, box).reason === 'faint');
  const half = new Uint8ClampedArray(20 * 10 * 4).fill(255);
  for (let y = 0; y < 10; y++) for (let x = 0; x < 10; x++) half.set([20, 20, 20, 255], (y * 20 + x) * 4);   // the left half black
  const small = card.traceLogo(half, 20, box, { max: 4 });
  ok('the trace is downscaled to the grid limit (a 20 x 10 mark on a 4 x 2 grid)', /viewBox="0 0 4 2"/.test(small.svg || '') && /M0 0\.5L0\.5 0L1\.5 0L2 0\.5L2 1\.5L1\.5 2L0\.5 2L0 1\.5Z/.test(small.svg || ''), small.svg || small.reason);
  ok('the toast says what was done to the logo', card.logoMessage({ traced: true, whiteRemoved: true }).includes('white background removed') && card.logoMessage({ traced: false, whiteRemoved: false, reason: 'colours' }).includes('more than two colours'));

  // Motion: the shared ease (26 fps steps, 5 percent snap), the spin and the toast timings
  ok('ease starts at 0, ends at 1, snaps past 1 on the way', card.easeSnap(0) === 0 && card.easeSnap(1) === 1 && Math.max(...Array.from({ length: 101 }, (_, i) => card.easeSnap(i / 100))) > 1.03);
  // A flick (raven575's Android run, 2026-11-16): a drag let go fast goes on to the next face the way it was moving
  ok('flick: speed is read from the drag\'s last moves; a still or one-point trail is 0', card.flickSpeed([{ x: 0, t: 0 }, { x: 50, t: 50 }]) === 1 && card.flickSpeed([{ x: 0, t: 0 }]) === 0 && card.flickSpeed([{ x: 0, t: 5 }, { x: 9, t: 5 }]) === 0);
  ok('flick: a slow lift settles on the nearest face; a fast one goes on, never back against itself',
    card.settleAngle(40) === 0 && card.settleAngle(100) === 180 && card.settleAngle(40, 1) === 180 && card.settleAngle(220, 1) === 360
    && card.settleAngle(140, -1) === 0 && card.settleAngle(-30, -1) === -180 && card.settleAngle(180, 1) === 180 && card.settleAngle(40, card.FLICK_PX_PER_MS - 0.01) === 0);
  {
    let t = 0; const frames = []; const timers = [];
    const stop = card.tween(0, 180, 400, v => frames.push(v), { now: () => t, schedule: (fn, ms) => { timers.push([fn, ms]); return timers.length; }, cancel: () => {} });
    while (timers.length) { const [fn, ms] = timers.shift(); t += ms; fn(); }
    ok('a spin is stepped at 26 fps and lands exactly on the target', frames.length >= 9 && frames.length <= 12 && frames[frames.length - 1] === 180 && Math.max(...frames) > 180, JSON.stringify(frames.map(Math.round)));
    stop();
  }
  // 0.8 Card (gap list row 17): a flip takes the mock-up's 620 ms with its soft ease out, cubic-bezier(.2, .8, .2, 1)
  {
    const e = card.easeSoft, xs = Array.from({ length: 101 }, (_, i) => e(i / 100));
    ok('0.8 card: a flip is 620 ms at 60 fps, the safe-area guide shows 2.4 s', card.TAP_SPIN_MS === 620 && card.TAP_SPIN_FPS === 60 && card.SAFE_GUIDE_MS === 2400);
    ok('0.8 card: the soft ease out starts at 0, ends at 1, rises all the way, never passes 1, and is mostly there by half time',
      e(0) === 0 && e(1) === 1 && xs.every((v, i) => i === 0 || v >= xs[i - 1]) && Math.max(...xs) <= 1 && e(0.5) > 0.85 && e(0.1) > 0.2, JSON.stringify([e(0.1), e(0.5), e(0.9)]));
    ok('0.8 card: cubicBezier matches the CSS curve (linear is linear; ease-in starts slow)', Math.abs(card.cubicBezier(0, 0, 1, 1)(0.3) - 0.3) < 1e-6 && card.cubicBezier(0.42, 0, 1, 1)(0.25) < 0.1);
    let t = 0; const frames = []; const timers = [];
    card.tween(0, 180, card.TAP_SPIN_MS, v => frames.push(v), { now: () => t, schedule: (fn, ms) => { timers.push([fn, ms]); return timers.length; }, cancel: () => {}, ease: card.easeSoft, fps: card.TAP_SPIN_FPS });
    const gaps = []; while (timers.length) { const [fn, ms] = timers.shift(); gaps.push(ms); t += ms; fn(); }
    ok('0.8 card: a flip tween runs smoothly (about 37 frames of 16.7 ms), never past 180, and lands exactly on it', frames.length >= 34 && frames.length <= 40 && gaps.every(g => Math.abs(g - 1000 / 60) < 1e-9) && Math.max(...frames) === 180 && frames[frames.length - 1] === 180 && frames.every((v, i) => i === 0 || v >= frames[i - 1]), `${frames.length} frames`);
  }
  ok('spin, edge and toast numbers follow the plan: 26 fps, 5 percent, 48 px edge, 3 s toast', card.STEP_FPS === 26 && card.OVERSHOOT === 0.05 && card.EDGE_PX === 48 && card.TOAST_MS === 3000 && card.PRINT_LINES_EACH === 2);

  // iPad test video, 2026-10-17 (#74, #85, #86): the logo inset, the typefaces and sizes, the line icons and labels
  const css6 = fs6.readFileSync(`${R}/modules/mod06-gui/cardStyles.css`, 'utf8'), uiCss = fs6.readFileSync(`${R}/modules/mod01-shell/ui.css`, 'utf8');
  const px = (cls) => parseFloat(/^p-(\d+(?:\.\d+)?)$/.exec(cls)[1]) * 4;
  ok('#74 the logo inset is more than the rounding takes off (0.29 of the radius): 16 px tile corners, 12 px strip corners',
    px(card.LOGO_INSET) > 16 * (1 - Math.SQRT1_2) && px(card.LOGO_INSET_STRIP) > 12 * (1 - Math.SQRT1_2), `${card.LOGO_INSET} ${card.LOGO_INSET_STRIP}`);
  const families = card.CARD_FONTS.map(([cls]) => (new RegExp(`\\.${cls} \\{ font-family: '?([^',;]+)`).exec(css6) || [])[1]);
  ok('#85 eleven card typefaces, the original Sans, Serif and Mono first, each with its own rule', card.CARD_FONTS.length === 11 && card.CARD_FONTS.slice(0, 3).map(([c]) => c).join() === 'font-sans,font-serif,font-mono' && families.every(Boolean), JSON.stringify(families));
  ok('finishes (raven575, 2026-11-10): Paper grain first and the start at 70% with an 8% blur; Cotton, Watercolour and Light thatch added; two gradients kept; Flat last; each with a hint and a texture rule',
    card.CARD_FINISHES.map(f => f[0]).join() === 'paper,cotton,watercolour,thatch,linen,gradient,glow,dots,stripes,flat'
    && card.DEFAULT_FINISH === 'paper' && card.DEFAULT_FINISH_STRENGTH === 70 && card.DEFAULT_FINISH_BLUR === 8 && card.finishStartStrength('dots') === 15
    && card.CARD_FINISHES.every(f => f[3]) && card.CARD_FINISHES.filter(f => f[0] !== 'flat').every(([k]) => css6.includes(`[data-finish="${k}"] .card-face, .finish-sample[data-finish="${k}"]`))
    && /--tex-paper-grain: url\("data:image\/svg\+xml,/.test(css6) && card.stockName({ label: 'Slate Blue' }) === 'Slate Blue stock');
  const bundled = families.filter(f => !/^(system-ui|Georgia)$/.test(f));
  ok('#85 every bundled card typeface has its @font-face (here or in the app\'s font setting), no font host', bundled.length === 9 && bundled.every(f => new RegExp(`@font-face \\{ font-family: '${f}';[^}]*url\\('\\.\\./\\.\\./vendor/fonts/`).test(css6 + uiCss)) && !/https?:/.test(css6), bundled.join(','));
  ok('#85 four text sizes, medium by default, each scale defined', card.CARD_SIZES.map(([k]) => k).join() === 'sm,md,lg,xl' && card.DEFAULT_CARD_SIZE === 'md' && ['sm', 'lg', 'xl'].every(k => css6.includes(`.card-face.card-size-${k} { --card-scale:`)) && /@media screen \{\s*\.card-face \.text-2xl/.test(css6));
  ok('#86 line icons by kind: handset, mobile, fax, envelope, globe, house or building',
    card.lineIcon('phones', 'work') === 'phone' && card.lineIcon('phones', 'mobile') === 'device-mobile' && card.lineIcon('phones', 'pager') === 'device-mobile' && card.lineIcon('phones', 'workFax') === 'printer'
    && card.lineIcon('phones', 'homeFax') === 'printer' && card.lineIcon('phones', '') === 'phone' && card.lineIcon('emails', 'work') === 'mail' && card.lineIcon('websites', 'linkedin') === 'world'
    && card.lineIcon('address', 'home') === 'home' && card.lineIcon('address', 'work') === 'building' && card.lineIcon('address', 'other') === 'building');
  const sprite = fs6.readFileSync(`${R}/vendor/icons/app/sprite.svg`, 'utf8');
  ok('#86 every line icon is in the bundled sprite', ['phone', 'device-mobile', 'printer', 'mail', 'world', 'home', 'building'].every(id => sprite.includes(`<symbol id="${id}" viewBox="0 0 24 24">`)));
  ok('#86 labels: with icons the type alone; without, the line\'s noun joins a plain type, a telling one stays',
    card.lineLabel('phones', 'work', 'Work', true) === 'Work' && card.lineLabel('phones', 'work', 'Work', false) === 'Work phone' && card.lineLabel('phones', 'mobile', 'Mobile', false) === 'Mobile phone'
    && card.lineLabel('phones', 'workFax', 'Work fax', false) === 'Work fax' && card.lineLabel('emails', 'personal', 'Personal', false) === 'Personal email'
    && card.lineLabel('websites', 'linkedin', 'LinkedIn', false) === 'LinkedIn' && card.lineLabel('address', 'home', 'Home', false) === 'Home address' && card.lineLabel('emails', '', '', false) === '');
}

// MOD01 browser gate (browserGate.js, ES5): which missing feature blocks the app and which only warns
{
  const fs = await import('node:fs');
  const gate = require(`${R}/modules/mod01-shell/browserGate.js`);
  const ls = (line, boom) => ({ localStorage: { getItem: () => { if (boom) throw new Error('blocked'); return line; } } });
  ok('gate: reads the splash switch (splash=1 is Off) from vcge_settings, and only that; blocked storage keeps the splash',
    gate.splashOff(ls('hand=0;cb=0;theme=0;font=0;size=0;wipe=0;splash=1')) && gate.splashOff(ls('splash=1')) && !gate.splashOff(ls('splash=10'))
    && !gate.splashOff(ls('hand=0;splash=0')) && !gate.splashOff(ls(null)) && !gate.splashOff(ls('x', true)) && !gate.splashOff({}));
  const lockedFetch = () => {}; lockedFetch[Symbol.for('vcge.netLock')] = true;
  const env = (over = {}) => Object.assign({
    document: { createElement: () => ({ noModule: false }) }, SecurityPolicyViolationEvent: function () {}, isSecureContext: true,
    crypto: { subtle: {} }, WebAssembly: {}, Worker: function () {}, Symbol, fetch: lockedFetch,
    navigator: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36', mediaDevices: { getUserMedia() {} } },
    CSS: { supports: () => true }
  }, over);
  ok('gate: a current browser is neither blocked nor warned', gate.blockReasons(env()).length === 0 && gate.warnReasons(env()).length === 0);
  const cases = [['modules', { document: { createElement: () => ({}) } }], ['csp', { SecurityPolicyViolationEvent: undefined }], ['https', { isSecureContext: false }],
    ['crypto', { crypto: {} }], ['wasm', { WebAssembly: undefined }], ['worker', { Worker: undefined }], ['netlock', { fetch: () => {} }], ['netlock', { Symbol: undefined }]];
  ok('gate: each missing protection blocks with its own reason', cases.every(([code, over]) => gate.blockReasons(env(over)).join() === code), cases.map(([c, o]) => c + '=' + gate.blockReasons(env(o)).join('+')).join(' '));
  const ie11 = env({ document: { createElement: () => ({}) }, SecurityPolicyViolationEvent: undefined, crypto: undefined, WebAssembly: undefined, Symbol: undefined, fetch: undefined });
  ok('gate: an Internet Explorer 11-like browser is blocked for every missing protection', gate.blockReasons(ie11).join() === 'modules,csp,crypto,wasm,netlock', gate.blockReasons(ie11).join());
  const win7 = env({ navigator: { userAgent: 'Mozilla/5.0 (Windows NT 6.1; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0.0.0 Safari/537.36', mediaDevices: { getUserMedia() {} } } });
  ok('gate: Windows 7 with Chromium 109 warns (system and engine) but is not blocked', gate.warnReasons(win7).join() === 'oldos,oldengine' && gate.blockReasons(win7).length === 0, gate.warnReasons(win7).join());
  ok('gate: Firefox on Windows 8.1 warns about the system only', gate.warnReasons(env({ navigator: { userAgent: 'Mozilla/5.0 (Windows NT 6.3; Win64; x64; rv:115.0) Gecko/20100101 Firefox/115.0', mediaDevices: { getUserMedia() {} } } })).join() === 'oldos');
  ok('gate: no camera or no 3D flip only warns', gate.warnReasons(env({ navigator: { userAgent: 'x' }, CSS: { supports: () => false } })).join() === 'nocamera,no3d');
  ok('gate: every warning has its text', ['oldos', 'oldengine', 'nocamera', 'no3d'].every(k => typeof gate.WARNINGS[k] === 'string'));
  // Blocking stops this page first and opens the "cannot run" page only on the next turn, so WebKit's stop does not
  // also cancel that page's own files (CI 2026-11-23); it opens at once where there is no timer, and only once
  {
    const log = [], timers = [];
    const win = { stop: () => log.push('stop'), setTimeout: (fn, ms) => { log.push('timer ' + ms); timers.push(fn); }, location: { replace: (u) => log.push('open ' + u) } };
    gate.showUnsupported(win, ['netlock', 'wasm']);
    const before = log.join(' | ');
    timers.forEach(fn => fn());
    gate.showUnsupported(win, ['csp']);
    ok('gate: blocking stops the page, then opens the "cannot run" page on the next turn, once',
      before === 'stop | timer 0' && log.join(' | ') === `stop | timer 0 | open ${gate.UNSUPPORTED_PAGE}#netlock,wasm` && win.__vcgeGateBlocked === true, log.join(' | '));
    const bare = []; gate.showUnsupported({ location: { replace: (u) => bare.push(u) } }, ['modules']);
    ok('gate: with no timer the "cannot run" page opens at once', bare.join() === `${gate.UNSUPPORTED_PAGE}#modules`, bare.join());
  }
  // The gate starts the app itself, after the page has been read, and never once it has blocked
  const fakeDoc = (state, meta) => {
    const added = [], waiting = [];
    return { added, waiting, readyState: state, createElement: () => ({}), body: { appendChild: (el) => added.push(el) },
      querySelector: (sel) => (sel === 'meta[name="vcge-app"]' && meta ? { getAttribute: (a) => (a === 'content' ? meta : null) } : null),
      addEventListener: (type, fn) => waiting.push([type, fn]) };
  };
  ok('gate: the app entry is src/main.js, or the bundle the built page names', gate.APP_ENTRY === 'src/main.js' && gate.appEntry(fakeDoc('complete')) === 'src/main.js'
    && gate.appEntry(fakeDoc('complete', './assets/index-Ab1_c.js')) === './assets/index-Ab1_c.js');
  const docL = fakeDoc('loading', './assets/index-Ab1_c.js');
  gate.startApp({ document: docL });
  const waited = docL.added.length === 0 && docL.waiting.length === 1 && docL.waiting[0][0] === 'DOMContentLoaded';
  docL.waiting[0][1]();
  ok('gate: the app loads as an ES module only after the page has been read', waited && docL.added.length === 1 && docL.added[0].type === 'module' && docL.added[0].src === './assets/index-Ab1_c.js', JSON.stringify(docL.added));
  const docB = fakeDoc('loading'); const envB = { document: docB };
  gate.startApp(envB); envB.__vcgeGateBlocked = true; docB.waiting[0][1]();
  const docC = fakeDoc('complete'); gate.startApp({ document: docC, __vcgeGateBlocked: true });
  ok('gate: once blocked, the app is never loaded', docB.added.length === 0 && docC.added.length === 0);
  { const ev = []; const docS = fakeDoc('complete'); docS.createElement = () => ({ addEventListener: (t, fn) => ev.push([t, fn]) });
    let settled = 0; gate.startApp({ document: docS }, () => { settled++; });
    ev.find(([t]) => t === 'load')[1]();
    ok('gate: the syntax watch ends when the entry script has run or failed (its load or error), not on the page\'s load',
      docS.added.length === 1 && ev.map(([t]) => t).sort().join() === 'error,load' && settled === 1, JSON.stringify(ev.map(([t]) => t))); }
  const page = fs.readFileSync(`${R}/../index.html`, 'utf8');
  ok('index.html has no script tag for the app, only the one entry the gate reads, after the gate',
    !/<script[^>]*type="module"/.test(page) && !/<script[^>]*main\.js/.test(page) && page.split('<meta name="vcge-app" content="src/main.js">').length === 2
    && page.indexOf('mod01-shell/browserGate.js') < page.indexOf('name="vcge-app"'));
  // Both gate scripts must parse in very old browsers: no ES2015+ syntax (comments and strings stripped first)
  const es5 = (file) => {
    const code = fs.readFileSync(`${R}/modules/mod01-shell/${file}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/'(?:\\.|[^'\\])*'/g, "''");
    return !/=>|`|\.\.\.|\?\.|\?\?|\b(?:const|let|class|async|await|of)\b/.test(code);
  };
  ok('gate scripts use ES5 syntax only (browserGate.js, unsupported/unsupported.js)', es5('browserGate.js') && es5('unsupported/unsupported.js'));
}

// MOD01 welcome pop-up and tour (welcome.js): six steps, the card placed beside or under the area, nothing stored
{
  const fs = await import('node:fs');
  const welcome = await import(`${R}/modules/mod01-shell/welcome.js`);
  ok('welcome: six tour steps, each with a title, text and an area (a card, the Vault page or the header)', welcome.TOUR_STEPS.length === 6 && welcome.TOUR_STEPS.every(s => s.title && s.body && (s.card || s.sheet || s.header)));
  const deck = await import(`${R}/modules/mod01-shell/deck.js`);
  ok('deck: six cards in step order, the Welcome card first', deck.CARDS.join('|') === 'welcome|capture|read|fields|card|share');
  ok('deck: tour steps name real cards', welcome.TOUR_STEPS.every(s => !s.card || deck.CARDS.includes(s.card)));
  const welcomeCode = fs.readFileSync(`${R}/modules/mod01-shell/welcome.js`, 'utf8'), mainCode = fs.readFileSync(`${R}/main.js`, 'utf8');
  ok('warm reader: every camera opening warms the reader once the picture is live (a busy, virtual or missing camera starts none); closing the camera and leaving the app cool it; the photo is still kept out of view',
    mainCode.split('camera.initCamera()').length === 2 && /async function openCamera\(\) \{\s*await camera\.initCamera\(\);\s*if \(camera\.activeStream\) warmOCREngine\(\);\s*\}/.test(mainCode)
    && /stopCameraBtn'\)\.addEventListener\('click', \(\) => \{ camera\.closeCamera\(\); coolOCREngine\(\); \}\)/.test(mainCode)
    && /externalAppUntil\) return;[^\n]*\n\s*coolOCREngine\(\);/.test(mainCode) && /parkPhoto/.test(mainCode));
  ok('welcome: START OVER goes through the deck hook to the Vault\'s startFresh, never a reload', /thankYouStartOverBtn'\)\.addEventListener\('click', \(\) => requestStartOver\(\)\)/.test(welcomeCode)
    && !/location\.reload/.test(welcomeCode) && /startOver: startFresh/.test(mainCode));
  ok('deck: a sideways swipe of 80 px closes a sheet; 48 px edge kept for the browser back gesture', deck.SWIPE_PX === 80 && deck.EDGE_PX === 48);
  const deckCode = fs.readFileSync(`${R}/modules/mod01-shell/deck.js`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  ok('deck: stores nothing, imports only the bus, and publishes only CARD_CHANGED', !/localStorage|sessionStorage|indexedDB|document\.cookie|innerHTML|fetch\(/.test(deckCode)
    && (deckCode.match(/^import .* from '([^']+)'/gm) || []).every(l => l.includes('share/eventBus.js')) && (deckCode.match(/publish\(Events\.(\w+)/g) || []).every(m => m === 'publish(Events.CARD_CHANGED'));
  // A swipe goes one card on from where the deck rested, in the direction it moved, however far it was flung
  const names = ['a', 'b', 'c', 'd'], centres = [0, 700, 1400, 2100];
  ok('deck: a swipe longer than 24 px goes on one card; a shorter one goes back', deck.INTENT_PX === 24
    && deck.pickCard(names, centres, 700 - 30, 700) === 'a' && deck.pickCard(names, centres, 700 + 30, 700) === 'c'
    && deck.pickCard(names, centres, 700 - 20, 700) === 'b' && deck.pickCard(names, centres, 700 + 20, 700) === 'b');
  ok('deck: a fling past two cards still stops at the next one, either way', deck.pickCard(names, centres, 1950, 700) === 'c'
    && deck.pickCard(names, centres, 300, 1400) === 'b' && deck.pickCard(names, centres, 2050, 2100) === 'c' && deck.pickCard(names, centres, 40.5, 0) === 'b');
  ok('deck: a scroll that ends on a card\'s centre (a card scrolled into view) keeps that card', deck.pickCard(names, centres, 2100, 700) === 'd' && deck.pickCard(names, centres, 1, 1400) === 'a');
  // Layers: the tour sits over the sheets but under the padlock, the lock screen and every pop-up
  const z = (file, sel) => Number(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{[^}]*z-index:\\s*(\\d+)').exec(fs.readFileSync(`${R}/modules/${file}`, 'utf8'))[1]);
  const tourZ = z('mod01-shell/welcome.css', '.vcge-welcome'), sheetZ = z('mod01-shell/deck.css', '.vcge-sheet'), padlockZ = z('mod02-vault/vault.css', '.vault-handoff'), wipeZ = z('mod02-vault/vault.css', '.wipe-dialog');
  const indexHtml = fs.readFileSync(`${R}/../index.html`, 'utf8');
  const vaultCss = fs.readFileSync(`${R}/modules/mod02-vault/vault.css`, 'utf8');
  // A pop-up's layer is set either by its Tailwind class in index.html or by its own rule in vault.css
  const modalZ = ['vaultModal', 'quickSetupModal', 'leaveModal', 'ocrTimeoutModal'].map(id => Number((new RegExp(`#${id}\\s*\\{[^}]*z-index:\\s*(\\d+)`).exec(vaultCss) || new RegExp(`id="${id}"[^>]*\\bz-\\[?(\\d+)`).exec(indexHtml) || [])[1]));
  ok('welcome: the tour layer is over the sheets and under the padlock, the lock screen and every pop-up', tourZ > sheetZ && tourZ < padlockZ && tourZ < wipeZ && modalZ.every(m => tourZ < m), JSON.stringify({ tourZ, sheetZ, padlockZ, wipeZ, modalZ }));
  ok('welcome: the tour leaves keys typed into the lock screen or a pop-up alone', /e\.target !== document\.body && !layer\.contains\(e\.target\)/.test(fs.readFileSync(`${R}/modules/mod01-shell/welcome.js`, 'utf8')));
  ok('welcome: the tour gives no exact lock or wipe minutes (Vault owns the timers)', welcome.TOUR_STEPS.every(s => !/\d+\s*(min|minute|s\b|sec)/i.test(s.body)));
  const area = { left: 100, top: 100, right: 500, bottom: 300 };
  ok('welcome: on a wide screen the card goes beside the area', welcome.placeTip(area, 330, 200, 1440, 900).side === 'right' && welcome.placeTip({ left: 1000, top: 100, right: 1400, bottom: 300 }, 330, 200, 1440, 900).side === 'left');
  const phone = welcome.placeTip({ left: 16, top: 80, right: 374, bottom: 300 }, 358, 220, 390, 844);
  ok('welcome: on a phone the card goes under the area, inside the screen', phone.side === 'below' && phone.left >= 16 && phone.left + 358 <= 390 - 16 + 0.5 && phone.top === 316, JSON.stringify(phone));
  ok('welcome: a tall area puts the card above it, or over it as a last resort', welcome.placeTip({ left: 16, top: 600, right: 374, bottom: 830 }, 358, 220, 390, 844).side === 'above'
    && welcome.placeTip({ left: 16, top: 0, right: 374, bottom: 844 }, 358, 220, 390, 844).side === 'over');
  const code = fs.readFileSync(`${R}/modules/mod01-shell/welcome.js`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  ok('welcome: touches no storage itself (the tour flag goes through settings.js), publishes nothing', !/localStorage|sessionStorage|indexedDB|document\.cookie|globalEventBus|innerHTML/.test(code)
    && /rememberTourSeen\(\)/.test(code));
  // First-run tour (raven575, 2026-11-11): opens by itself only on the very first start, after the splash, on the Welcome card
  ok('first-run tour: opens only when never seen, still on the Welcome card and nothing open over it',
    welcome.shouldAutoTour({ seen: false, card: 'welcome', busy: false }) && !welcome.shouldAutoTour({ seen: true, card: 'welcome', busy: false })
    && !welcome.shouldAutoTour({ seen: false, card: 'capture', busy: false }) && !welcome.shouldAutoTour({ seen: false, card: 'welcome', busy: true }));
  ok('first-run tour: waits for the splash to go (2.25 s; 0.75 s under reduced motion; 0.3 s with the splash off)',
    welcome.firstRunDelay(false, false) === 2250 && welcome.firstRunDelay(false, true) === 750 && welcome.firstRunDelay(true, false) === 300 && welcome.firstRunDelay(true, true) === 300);
  {
    // A slow phone can start the splash fade after the timer: the tour then waits until the splash really is gone
    const realGCS = globalThis.getComputedStyle, realDoc = globalThis.document;
    const look = { display: 'grid', visibility: 'visible', opacity: '0.4' };
    globalThis.getComputedStyle = () => look;
    globalThis.document = { ...(realDoc || {}), documentElement: { dataset: {} } };
    const splash = (off) => ({ classList: { contains: (c) => off && c === 'vcge-splash-off' } });
    const fading = welcome.splashGone(splash(false));
    look.opacity = '0'; const faded = welcome.splashGone(splash(false));
    look.opacity = '1'; look.visibility = 'hidden'; const hidden = welcome.splashGone(splash(false));
    look.visibility = 'visible'; const tapped = welcome.splashGone(splash(true));
    globalThis.document.documentElement.dataset.splash = 'off'; const switchedOff = welcome.splashGone(splash(false));
    globalThis.getComputedStyle = realGCS; globalThis.document = realDoc;
    ok('first-run tour: a splash still fading counts as showing; faded, hidden, ended by a tap or switched off counts as gone',
      fading === false && faded && hidden && tapped && switchedOff, JSON.stringify({ fading, faded, hidden, tapped, switchedOff }));
  }
  ok('first-run tour: finishing or skipping (every way the tour closes) remembers it once', /if \(!tourSeen\(\)\) rememberTourSeen\(\);/.test(code));
  const art = await import(`${R}/modules/mod01-shell/tourArt.js`);
  ok('tour art: each of the six steps names a pilot with a slot (Iris, Pidge, Flipside, Airlock, Ghost, Cornerstone; CRTV-0059)',
    welcome.TOUR_STEPS.map(s => s.pilot).join() === 'iris,pidge,flipside,airlock,ghost,cornerstone' && welcome.TOUR_STEPS.every(s => art.TOUR_ART[s.pilot] && art.TOUR_ART[s.pilot].emoji));
  ok('tour art: every pilot has Creative\'s drawing, and each passes the safety check (no text, title, style, script or outside link)',
    Object.values(art.TOUR_ART).every(a => art.safeSvg(a.svg) && !/<(text|title)\b|\sstyle=|https?:\/\/(?!www\.w3\.org\/2000\/svg")/.test(a.svg)));
  { const allIds = Object.values(art.TOUR_ART).flatMap(a => [...a.svg.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
    const css = fs.readFileSync(`${R}/modules/mod01-shell/tour-art.css`, 'utf8');
    ok('tour art: no two drawings share an id; the sway lives in tour-art.css and stops under reduced motion', new Set(allIds).size === allIds.length
      && /@media \(prefers-reduced-motion:reduce\)/.test(css) && !/url\(|@import/.test(css)); }
  ok('tour art: a plain drawing is let in; scripts, handlers, outside links, foreignObject, animation and <style> are not',
    art.safeSvg('<svg viewBox="0 0 10 10"><defs><linearGradient id="g"/></defs><circle r="4" fill="url(#g)"/><use href="#g"/></svg>')
    && !art.safeSvg('<svg><script>x</script></svg>') && !art.safeSvg('<svg onload="x()"></svg>') && !art.safeSvg('<svg><image href="https://x.test/a.png"/></svg>')
    && !art.safeSvg('<svg><foreignObject/></svg>') && !art.safeSvg('<svg><animate/></svg>') && !art.safeSvg('<svg><style>*{}</style></svg>')
    && !art.safeSvg('<svg><rect fill="url(https://x.test/p)"/></svg>') && !art.safeSvg('<div></div>') && !art.safeSvg(''));
  { const svgs = await import(`${R}/modules/mod01-shell/tourArtSvgs.js`);
    ok('helper art: Creative\'s five helper drawings are built in and each passes the safety check',
      Object.keys(svgs.HELPER_SVGS).sort().join() === 'airlock-share-failed,ghost-pin-wrong,glyph-cant-read,iris-camera-busy,shutout-cannot-run'
      && Object.values(svgs.HELPER_SVGS).every(m => art.safeSvg(m) && !/<(text|title)\b|\sstyle=/.test(m))); }
  { const svgs = await import(`${R}/modules/mod01-shell/tourArtSvgs.js`);
    const m = svgs.MOVABLE_SVGS;
    ok('movable art: Creative\'s Ghost and Glyph (movable-v1) pass the safety check and name their moving parts by class, not id',
      Object.keys(m).sort().join() === 'ghost-lock-guard,glyph-reading-along' && Object.values(m).every(x => art.safeSvg(x) && !/<(text|title)\b|\sstyle=/.test(x))
      && ['ghost-eyes', 'ghost-wink', 'ghost-brows', 'ghost-shades', 'ghost-paw-right', 'ghost-paw-left'].every(c => m['ghost-lock-guard'].includes(`class="${c}"`))
      && ['glyph-pupils', 'glyph-eyes-closed'].every(c => m['glyph-reading-along'].includes(`class="${c}"`))
      && Object.values(m).every(x => [...x.matchAll(/\sid="([^"]+)"/g)].every(([, id]) => id.startsWith('c-')))); }
  { const html = fs.readFileSync(`${R}/../index.html`, 'utf8');
    ok('old pilot drawings are gone (raven575 2026-11-11, SWAP): Iris, Ghost and Glyph are Creative\'s (Ghost and the reading Glyph movable); no toast falcon',
      /id="capIris"[\s\S]{0,900}?class="o-01-scan-iris"/.test(html) && /id="vaultGhost"[^>]*>[\s\S]{0,3000}?class="ghost-eyes"/.test(html)
      && /id="ocrMorePhotoOwl"[^>]*>[\s\S]{0,1200}?class="o-glyph-cant-read"/.test(html) && /id="ocrReadOwl"[^>]*>[\s\S]{0,2500}?class="glyph-pupils"/.test(html) && !html.includes('id="toastFalcon"')
      && !/class="(owl-body|vg-head|falcon-body)"/.test(html)); }
  { // raven575's hand-drawn Ghost and Shutout (CRTV-0149, CRTV-0150, 2027-01-01): pictures inside the inline SVG
    const drawn = await import(`${R}/modules/mod01-shell/handDrawnArt.js`);
    const code = fs.readFileSync(`${R}/modules/mod01-shell/handDrawnArt.js`, 'utf8');
    const script = fs.readFileSync(`${R}/../scripts/hand_drawn_art.py`, 'utf8');
    const pinned = [...script.matchAll(/\('([\w-]+\.png)',\s*'([0-9a-f]{64})'\)/g)].map(m => `${m[1]} ${m[2]}`);
    ok('hand-drawn art: four Ghost poses and Shutout waving, each a WebP data: URL made from the PNGs on Creative\'s cards (sha256 pinned)',
      Object.keys(drawn.HAND_DRAWN).join() === 'ghost_down,ghost_up,ghost_left,ghost_right,shutout_wave'
      && Object.values(drawn.HAND_DRAWN).every(u => /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(u))
      && pinned.length === 5 && pinned.every(l => code.includes(`//   ${l}`))
      && pinned.some(l => l.startsWith('ghost-arms-up-transparent.png b6b551007aa1')) && pinned.some(l => l.startsWith('shutout-wave-transparent.png 3d9b548f1055')));
    ok('hand-drawn art: the tour\'s Ghost and Shutout are raven575\'s drawings inside the SVG, and pass the safety check',
      art.TOUR_ART.ghost.svg.includes(drawn.HAND_DRAWN.ghost_down) && art.TOUR_ART.shutout.svg.includes(drawn.HAND_DRAWN.shutout_wave)
      && art.safeSvg(art.TOUR_ART.ghost.svg) && art.safeSvg(art.TOUR_ART.shutout.svg) && /^<svg [^>]*viewBox="0 0 160 160"><circle /.test(art.TOUR_ART.ghost.svg));
    ok('hand-drawn art: the safety check lets in only a WebP or PNG data: picture with a place and size (no SVG picture, handler, outside link or extra attribute)',
      art.safeSvg('<svg><image href="data:image/webp;base64,QUJD" x="0" y="0" width="160" height="160"/></svg>')
      && art.safeSvg('<svg><image href="data:image/png;base64,QUJD"/></svg>')
      && !art.safeSvg('<svg><image href="data:image/svg+xml;base64,QUJD"/></svg>')
      && !art.safeSvg('<svg><image href="data:image/png;base64,QUJD" onload="x()"/></svg>')
      && !art.safeSvg('<svg><image href="data:image/png;base64,QUJD" class="a"/></svg>')
      && !art.safeSvg('<svg><image xlink:href="https://x.test/a.png"/></svg>')
      && !art.safeSvg('<svg><image href="data:image/png;base64,QUJD"/><use href="https://x.test/u"/></svg>'));
    const face = await import(`${R}/modules/mod02-vault/lockFace.js`);
    const made = [];
    const el = (tag) => { const n = { tag, attrs: {}, kids: [], setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.kids.push(c); } }; made.push(n); return n; };
    const svgs = { vaultGhost: { dataset: {}, kids: [], appendChild(c) { this.kids.push(c); } }, quickSetupGhost: { dataset: {}, kids: [], appendChild(c) { this.kids.push(c); } } };
    const doc = { getElementById: (id) => svgs[id] || null, createElementNS: (ns, tag) => ns === 'http://www.w3.org/2000/svg' ? el(tag) : null };
    const first = face.drawGhosts(doc), again = face.drawGhosts(doc);
    const poses = svgs.vaultGhost.kids[0] ? svgs.vaultGhost.kids[0].kids.map(i => i.attrs.class) : [];
    ok('hand-drawn Ghost: the lock screen and PIN setup each get the four poses once, every picture from the pinned art',
      first === 2 && again === 0 && svgs.vaultGhost.dataset.drawn === 'on' && svgs.quickSetupGhost.dataset.drawn === 'on'
      && svgs.vaultGhost.kids.length === 1 && svgs.vaultGhost.kids[0].attrs.class === 'ghost-drawn'
      && poses.join() === 'ghost-pose ghost-pose-down,ghost-pose ghost-pose-left,ghost-pose ghost-pose-up,ghost-pose ghost-pose-right'
      && made.filter(n => n.tag === 'image').every(n => Object.values(drawn.HAND_DRAWN).includes(n.attrs.href)), JSON.stringify({ first, again, poses }));
    const vcss = fs.readFileSync(`${R}/modules/mod02-vault/vault.css`, 'utf8');
    ok('hand-drawn Ghost: each of the five faces shows one pose (0 arms down, 1 one paw, 2 both paws, 3 the other paw, 4 arms down), the vector Ghost hides only once the poses are in',
      face.FACES.every(f => face.GHOST_POSES[f] && vcss.includes(`[data-face="${f}"] .vault-ghost .ghost-pose-${face.GHOST_POSES[f]}`))
      && Object.values(face.GHOST_POSES).join() === 'down,left,up,right,down'
      && vcss.includes('.vault-ghost[data-drawn="on"] > g:not(.ghost-drawn) { display: none; }')
      && vcss.includes('.vault-ghost:not([data-drawn="on"]) .ghost-drawn { display: none; }'));
    const wel = await import(`${R}/modules/mod01-shell/welcome.js`);
    const wsvg = { dataset: {}, kids: ['old'], replaceChildren(...k) { this.kids = k; } };
    const put = wel.drawShutout(wsvg, doc), put2 = wel.drawShutout(wsvg, doc);
    ok('hand-drawn Shutout: the welcome card\'s waving Shutout becomes raven575\'s drawing (disc + picture), once; plain still removes him',
      put && !put2 && wsvg.dataset.drawn === 'on' && wsvg.kids.map(k => k.tag).join() === 'circle,image' && wsvg.kids[1].attrs.href === drawn.HAND_DRAWN.shutout_wave
      && /if \(isPlain\(\)\) \['welcomeArt', 'welcomeTagline'\][^\n]*\n\s*else drawShutout\(document\.getElementById\('welcomeArt'\)\);/.test(fs.readFileSync(`${R}/modules/mod01-shell/welcome.js`, 'utf8')));
  }
  const fakeDoc = { createElement: () => ({ dataset: {}, setAttribute(k, v) { this[k] = v; }, className: '', textContent: '', innerHTML: '' }) };
  const slot = art.tourArtEl('iris', fakeDoc, false);
  ok('tour art: the slot holds the drawing, hidden from screen readers; none in plain or for no pilot',
    slot.innerHTML.startsWith('<svg') && slot.dataset.art === 'svg' && slot['aria-hidden'] === 'true' && art.tourArtEl('iris', fakeDoc, true) === null && art.tourArtEl(undefined, fakeDoc, false) === null);
  const artCode = fs.readFileSync(`${R}/modules/mod01-shell/tourArt.js`, 'utf8');
  ok('tour art: fetches and stores nothing', !/fetch\(|XMLHttpRequest|localStorage|sessionStorage|indexedDB|https?:\/\//.test(artCode.replace(/\/\*[\s\S]*?\*\//g, '')));
}

// MOD01 shared look (ui.js / ui.css): breakpoints, the near-miss rim, bundled fonts and icons with their licences
{
  const fs = await import('node:fs');
  const ui = await import(`${R}/modules/mod01-shell/ui.js`);
  ok('ui: Settings font list is alphabetical with Inter as the default', JSON.stringify(ui.UI_FONTS) === JSON.stringify([...ui.UI_FONTS].sort((x, y) => x.localeCompare(y))) && ui.UI_FONTS.length === 7 && ui.DEFAULT_UI_FONT === 'Inter' && ui.UI_FONTS.includes('Inter'));
  ok('ui: 599 px is a phone, 600-1199 a tablet, 1200 and up a desktop', ui.layoutFor(599) === 'phone' && ui.layoutFor(600) === 'tablet' && ui.layoutFor(1199) === 'tablet' && ui.layoutFor(1200) === 'desktop' && ui.layoutFor(3840) === 'desktop');
  const box = { left: 100, top: 100, right: 200, bottom: 144 };
  ok('ui: a tap within 4 px of a button edge is a near miss, the middle is not', ui.onRim(box, 101, 120) && ui.onRim(box, 150, 143) && !ui.onRim(box, 150, 122) && !ui.onRim(box, 104, 104) && !ui.onRim(box, 90, 120));
  const css = fs.readFileSync(`${R}/modules/mod01-shell/ui.css`, 'utf8');
  const fontUrls = [...css.matchAll(/url\('\.\.\/\.\.\/vendor\/fonts\/([^']+)'\)/g)].map(m => m[1]);
  ok('ui: every declared font is bundled (Sixtyfour plus the Settings fonts)', fontUrls.length === 12 && fontUrls.every(f => fs.existsSync(`${R}/vendor/fonts/${f}`)), fontUrls.join(' '));
  ok('ui: each new font ships with its SIL Open Font License', ['sixtyfour', 'atkinson-hyperlegible', 'lexend', 'opendyslexic', 'tinos', 'comic-neue', 'macondo'].every(n => /SIL OPEN FONT LICENSE/i.test(fs.readFileSync(`${R}/vendor/fonts/LICENSE-${n}.txt`, 'utf8'))));
  const icons = ['aperture', 'radar-2', 'lock', 'forms', 'id', 'qrcode', 'send', 'settings', 'trash', 'camera', 'upload', 'circle-check', 'home-shield'];
  ok('ui: every MOD tag names its pilot (the roster)', Object.entries(ui.PILOTS).map(([m, n]) => `${m} ${n}`).join() === 'MOD-01 Shutout,MOD-02 Ghost,MOD-03 Iris,MOD-04 Glyph,MOD-05 Pidge,MOD-06 Flipside,MOD-07 Checkers,MOD-08 Airlock');
  ok('ui: the tag is drawn at Sixtyfour\'s own stroke (SCAN 0, no bleed) with a crisp 27% shadow, from the full Sixtyfour file', /font-variation-settings:\s*'BLED' 0,\s*'SCAN' 0;/.test(css)
    && /text-shadow:\s*1px 1px 0 rgba\(0, 0, 0, 0\.27\)/.test(css) && css.includes('sixtyfour-latin-full.woff2') && /\.mod-tag\.is-faded\s*\{\s*opacity:\s*0\.36/.test(css));
  ok('ui: the thirteen app icons are bundled as SVG with the Tabler MIT licence', icons.every(n => fs.readFileSync(`${R}/vendor/icons/app/${n}.svg`, 'utf8').includes('<svg')) && /MIT License/.test(fs.readFileSync(`${R}/vendor/icons/app/LICENSE-tabler.txt`, 'utf8')));
  ok('ui: icon stroke 2.3 and buttons at least 44 px with a 2 px outline', /--vcge-icon-stroke:\s*2\.3;/.test(css) && /--vcge-tap:\s*2\.75rem;/.test(css) && /border-width:\s*2px/.test(css));
  ok('ui: no font or icon comes from a host (only bundled files)', !/https?:/.test(css.replace(/\/\*[\s\S]*?\*\//g, '')));
  const html = fs.readFileSync(`${R}/../index.html`, 'utf8');
  const logos = [...html.matchAll(/(?:href|src)="(src\/assets\/brand\/[^"]+)"/g)].map(m => m[1]);
  ok('logo: the tab and home-screen icons use the bundled brand files, every one present (ico, svg, 32 px, iPhone 180 px)', logos.length === 4 && logos.every(f => fs.existsSync(`${R}/../${f}`))
    && /rel="icon"[^>]*sizes="32x32"[^>]*href="src\/assets\/brand\/vcge-32\.png"/.test(html)
    && /rel="apple-touch-icon" sizes="180x180" href="src\/assets\/brand\/apple-touch-icon-180\.png"/.test(html) && !/rel="manifest"/.test(html));
  // Each icon file is the size its link (or Tauri) says, so a wrong export fails here (CRTV-0020 logo set, 2026-11-01)
  const pngSize = f => { const b = fs.readFileSync(f); return b.readUInt32BE(0) === 0x89504e47 ? [b.readUInt32BE(16), b.readUInt32BE(20)].join('x') : 'not a PNG'; };
  const sizes = { 'assets/brand/vcge-32.png': '32x32', 'assets/brand/apple-touch-icon-180.png': '180x180', 'assets/brand/vcge-app-icon-64.png': '64x64',
    'assets/brand/vcge-logo-192.png': '192x192', 'assets/brand/vcge-logo.png': '480x480', '../src-tauri/app-icon.png': '1024x1024' };
  const wrongSize = Object.entries(sizes).filter(([f, want]) => pngSize(`${R}/${f}`) !== want).map(([f]) => `${f} ${pngSize(`${R}/${f}`)}`);
  ok('logo: every icon PNG is the size it is used at (32, 64, 180, 192, 480, 1024 px)', !wrongSize.length, wrongSize.join(', '));
  const ico = fs.readFileSync(`${R}/assets/brand/favicon.ico`);
  ok('logo: favicon.ico holds the 16 and 32 px tab icons', ico.readUInt16LE(2) === 1 && [...Array(ico.readUInt16LE(4)).keys()].map(i => ico[6 + 16 * i] || 256).filter(w => w === 16 || w === 32).length === 2);
  const svgs = ['brand/vcge-logo.svg', 'brand/vcge-favicon.svg', 'brand/hoh-c1.svg', 'maker/vcge-wordmark.svg', 'maker/hoh-b2.svg'].map(f => [f, fs.readFileSync(`${R}/assets/${f}`, 'utf8')]);
  ok('logo: the SVG logos are flat vector art with no fonts, scripts, links or embedded metadata', svgs.every(([, t]) => t.startsWith('<svg') && !/<script|<text|<metadata|<image|href="http|c2pa:manifest/i.test(t)),
    svgs.filter(([, t]) => /<script|<text|<metadata|<image|href="http|c2pa:manifest/i.test(t)).map(([f]) => f).join());
  // The header, Welcome and Thank You logos are CSS backgrounds, drawn only in the branded edition (edition.js)
  const deckCss0 = fs.readFileSync(`${R}/modules/mod01-shell/deck.css`, 'utf8');
  const marks = [...html.matchAll(/<span class="([^"]*vcge-logo-mark[^"]*)" role="img" aria-label="vCGE"><\/span>/g)].map(m => m[1]);
  const markRule = css.match(/html:not\(\[data-edition="plain"\]\) \.vcge-logo-mark \{ background: url\('\.\.\/\.\.\/(assets\/brand\/[^']+)'\)/);
  ok('logo: the top bar\'s mark (0.8 shell) is the logo and "vCGE" in the Start button, and the Thank You page carries the logo named vCGE for screen readers, from the bundled file (branded edition only)',
    marks.join() === 'vcge-welcome-logo vcge-logo-mark' && !!markRule && fs.existsSync(`${R}/${markRule[1]}`)
    && /<button id="navWelcome"[^>]*class="vcge-mark"><span class="deck-logo vcge-logo-mark" aria-hidden="true"><\/span><span class="deck-wordmark vcge-wordmark" aria-hidden="true"><\/span><b class="vcge-mark-text">vCGE<\/b><\/button>/.test(html), marks.join());
  ok('logo: the top bar keeps "vCard Generator Engine" for screen readers, and the colour wordmark shows beside the app icon in every version (plain too: plain is not unbranded)',
    /<span class="deck-brand-text vcge-sr-only">vCard Generator Engine<\/span>/.test(html)
    && /html\[data-edition="plain"\] \.vcge-mark \.deck-wordmark \{ display: block;/.test(deckCss0) && /\n\.vcge-mark \.deck-wordmark \{ display: block; height: 22px; \}/.test(deckCss0) && /\n\.vcge-mark \.vcge-mark-text \{ display: none; \}/.test(deckCss0) && /html\[data-edition="plain"\] \.vcge-mark \.deck-logo\.vcge-logo-mark \{ display: block; background: url\('\.\.\/\.\.\/assets\/brand\/vcge-app-icon-64\.png'\)/.test(deckCss0) && /html\[data-edition="plain"\] \.vcge-mark \.vcge-mark-text \{ display: none; \}/.test(deckCss0));
  // 0.8 redo R2: the Welcome card is Creative's (markup in index.html): Shutout's art and the tagline, taken out in plain
  // (welcome.js removes them, screens-r2.css hides them before it runs); "Made by" and the maker mark in both. The main
  // logo stays on the Thank You page.
  const welcomeHtml = html.slice(html.indexOf('<section id="cardWelcome"'), html.indexOf('</section>', html.indexOf('<section id="cardWelcome"')));
  const r2Css = fs.readFileSync(`${R}/modules/mod01-shell/screens-r2.css`, 'utf8');
  ok('logo: the Welcome card shows Shutout and the tagline, both left out in plain; "Made by" and the maker mark show in both; the Thank You logo is the bundled file',
    /<svg id="welcomeArt" class="r2-art" xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 160 160" role="img" aria-label="Shutout the Box Turtle waving">/.test(welcomeHtml)
    && /<p id="welcomeTagline" class="r2-tag">Scan a card once. Keep the person for good.<\/p>/.test(welcomeHtml)
    && /if \(isPlain\(\)\) \['welcomeArt', 'welcomeTagline'\]\.forEach\(id => \{ const n = document\.getElementById\(id\); if \(n\) n\.remove\(\); \}\);/.test(fs.readFileSync(`${R}/modules/mod01-shell/welcome.js`, 'utf8'))
    && /html\[data-edition="plain"\] #welcomeArt, html\[data-edition="plain"\] #welcomeTagline \{ display: none; \}/.test(r2Css)
    && /<div class="vcge-maker"><small>Made by<\/small><span class="vcge-hoh" role="img" aria-label="Herd of Helpers"><\/span><\/div>/.test(welcomeHtml)
    && /html:not\(\[data-edition="plain"\]\) \.vcge-welcome-logo\.vcge-logo-mark \{ background-image: url\('\.\.\/\.\.\/assets\/brand\/vcge-logo\.svg'\); \}/.test(css));
  ok('welcome (0.8): the promise and the privacy line, no Start button of its own: the dock\'s primary reads "Scan a card" and moves on (empty data-next)',
    /<h3 id="welcomeTitle">Scan a card\. Keep the contact\.<\/h3>/.test(welcomeHtml) && welcomeHtml.includes('vCGE saves nothing. The card is erased when you close vCGE or after it locks.')
    && !/welcomeStartBtn/.test(html) && /<section id="cardWelcome"[^>]*data-next="" data-next-label="Scan a card"/.test(html));
  ok('splash and maker mark (0.8): the splash takes the theme\'s colours, and the C1 mark is drawn to its art (the mock-up\'s crop)',
    /\.vcge-splash \{[^}]*background: var\(--sh-bg\); color: var\(--sh-ink\);/.test(css) && /\.vcge-splash small \{[^}]*color: var\(--sh-muted\);/.test(css)
    && /\.vcge-hoh \{ display: block; width: 118px; aspect-ratio: 608 \/ 520;/.test(css) && fs.readFileSync(`${R}/assets/brand/hoh-c1.svg`, 'utf8').startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="96 40 608 520"'));
  // Plain may draw only assets/maker (the wordmark and the HoH Block mark, raven575 2026-11-01): every rule that
  // reaches assets/brand starts with html:not([data-edition="plain"])
  const brandRules = css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').filter(r => r.includes("assets/brand/"));
  ok('plain edition: no rule fetches a brand file there (only the maker files), and the tags (with their Sixtyfour font) are not shown',
    /html\[data-edition="plain"\] \.vcge-logo-mark, html\[data-edition="plain"\] \.mod-tag \{ display: none; \}/.test(css)
    && brandRules.length >= 4 && brandRules.every(r => r.trim().startsWith('html:not([data-edition="plain"])'))
    && [...css.matchAll(/url\('\.\.\/\.\.\/assets\/(?!brand\/|maker\/)/g)].length === 0, brandRules.filter(r => !r.trim().startsWith('html:not')).join(' | '));
  ok('splash: CSS alone fades it out (it can never stay up), it never takes a tap, and reduced motion shortens it with no zoom',
    /<div id="vcgeSplash" class="vcge-splash" aria-hidden="true">/.test(html) && /\.vcge-splash \{[^}]*pointer-events: none;[^}]*animation: vcge-splash-out 420ms ease 1\.8s both;/.test(css)
    && /@keyframes vcge-splash-out \{ to \{ opacity: 0; visibility: hidden; \} \}/.test(css)
    && /@media \(prefers-reduced-motion: reduce\) \{ \.vcge-splash \{ animation-delay: 0\.7s; animation-duration: 1ms; \} \.vcge-splash \.vcge-hoh \{ animation: none; \} \}/.test(css));
  ok('pilots: the Ghost chip (Vault) and the Cornerstone credit (Settings) are there, and hidden in plain; About carries the credits line',
    /id="vaultPageTitle"[\s\S]{0,300}<span class="vcge-pilot-chip vcge-sheet-pilot"[^>]*><i aria-hidden="true">🦝<\/i><span>Ghost<\/span><\/span>/.test(html)
    && /<div class="vcge-pm-credit"><span class="vcge-pilot-chip"><i aria-hidden="true">🐘<\/i><span>Cornerstone<\/span><\/span><p><b>Project manager<\/b>/.test(html)
    && /html\[data-edition="plain"\] \.vcge-pilot-chip, html\[data-edition="plain"\] \.vcge-pm-credit \{ display: none; \}/.test(css)
    && html.includes('<p>&copy; 2026 raven575, Herd of Helpers (claude) &amp; gemini</p>'));
  { const v = JSON.parse(fs.readFileSync(`${R}/../package.json`, 'utf8')).version, t = JSON.parse(fs.readFileSync(`${R}/../src-tauri/tauri.conf.json`, 'utf8')).version;
    ok('version: About shows the release (0.8, the redo to the Creative mock-up, 2026-11-02), the same as package.json, Tauri and Cargo', v === t && html.includes(`<p>vCGE ${v.split('.').slice(0, 2).join('.')}</p>`)
      && new RegExp(`^version = "${v}"`, 'm').test(fs.readFileSync(`${R}/../src-tauri/Cargo.toml`, 'utf8')), v + ' / ' + t); }
  const ed = await import(`${R}/modules/mod01-shell/edition.js`);
  const docOf = (edition) => ({ documentElement: { dataset: edition ? { edition } : {} } });
  ok('edition: branded unless index.html says data-edition="plain"', ed.isPlain(docOf('plain')) && !ed.isPlain(docOf()) && !ed.isPlain(docOf('branded')) && !ed.isPlain(null));
  ok('edition: plain names every dock step instead of its pilot, and the Thank You page says "Session ended."',
    Object.values(ed.PLAIN_NAV).join() === 'Capture,Read,Details,Card,Share,QR' && ed.PLAIN_THANKS === 'Session ended.'
    && (html.match(/id="nav(?:Capture|Read|Fields|Card|Qr|Share)"/g) || []).map(m => m.slice(4, -1)).join() === Object.keys(ed.PLAIN_NAV).join());
  {
    // Settings > Plain look (raven575, 2026-11-03): the Herd build reads look=1 from the saved entry before anything draws
    const rootOf = (dataset = {}) => ({ documentElement: { dataset } });
    const storeOf = (line) => ({ getItem: (k) => (k === 'vcge_settings' ? line : null) });
    const herdOn = rootOf(), herdOff = rootOf(), dl = rootOf({ edition: 'plain' }), blocked = rootOf();
    const on = ed.applySavedLook(herdOn, storeOf('hand=0;cb=0;theme=0;font=0;size=0;wipe=0;look=1'));
    const off = ed.applySavedLook(herdOff, storeOf('hand=0;cb=0;theme=0;font=0;size=0;wipe=0'));
    const dlOn = ed.applySavedLook(dl, storeOf('look=1'));
    const blockedOn = ed.applySavedLook(blocked, { getItem() { throw new Error('blocked'); } });
    ok('Plain look: look=1 in vcge_settings makes the Herd build plain (data-edition) and marks it as the look (data-look)',
      on && ed.isPlain(herdOn) && ed.isPlainLook(herdOn) && herdOn.documentElement.dataset.look === 'plain', JSON.stringify(herdOn));
    ok('Plain look: without look=1, or with storage blocked, the Herd build stays Herd', !off && !ed.isPlain(herdOff) && !ed.isPlainLook(herdOff) && !blockedOn && !ed.isPlain(blocked));
    ok('Plain look: the Plain download is plain by its html line and is never marked as the look', !dlOn && ed.isPlain(dl) && !ed.isPlainLook(dl));
    ok('Plain look: only an exact look=1 counts (look=10, xlook=1, a missing entry do not)', ed.savedLookPlain('look=1') && ed.savedLookPlain('hand=1;look=1;tex=1')
      && !ed.savedLookPlain('look=10') && !ed.savedLookPlain('xlook=1') && !ed.savedLookPlain('look=0') && !ed.savedLookPlain(null) && ed.SETTINGS_KEY === 'vcge_settings');
    ok('Plain look: ui.js applies the saved look just before the edition, so every plain rule runs as in the Plain download',
      /applySavedLook\(\);[^\n]*\n\s*applyEdition\(\);/.test(fs.readFileSync(`${R}/modules/mod01-shell/ui.js`, 'utf8')));
  }
  ok('logo: no icon link points at a host', ![...html.matchAll(/<link[^>]+rel="(?:icon|apple-touch-icon)"[^>]*>/g)].some(m => /https?:/.test(m[0])));
  // Shutout's touches (shellArt.js, the "make it cute" round): the turtle and the plates are pictures only, branded only
  const art = await import(`${R}/modules/mod01-shell/shellArt.js`);
  ok('shell art: the turtle is centred under a button, whatever the header\'s own left edge',
    art.turtleX({ left: 100, width: 44 }, { left: 0 }, 24) === 110 && art.turtleX({ left: 130, width: 44 }, { left: 30 }, 24) === 110);
  ok('shell art: the plate of the card in view is current, cards already seen are visited, the rest new',
    art.plateStates(['welcome', 'capture', 'read'], new Set(['welcome', 'read']), 'read').join() === 'visited,new,current'
    && art.plateStates(['welcome', 'capture'], new Set(), 'welcome').join() === 'current,new');
  let artTouched = false;
  art.initShellArt({ querySelector: () => { artTouched = true; return null; }, getElementById: () => null, documentElement: { dataset: { edition: 'plain' } } });
  art.initShellArt({ addEventListener() {} });
  ok('shell art: does nothing in the plain edition, or without a page', !artTouched);
  const deckCss = fs.readFileSync(`${R}/modules/mod01-shell/deck.css`, 'utf8');
  // 0.8 shell (raven575 2026-11-02: the mock-up exactly; the turtle and plates are shelved, their maths kept for later)
  {
    // The dock's five icons are Creative's own line icons (the mock-up's STEP_ICONS), drawn in the page so each platform style restyles them
    const dockHtml = fs.readFileSync(`${R}/../index.html`, 'utf8');
    const want = { navCapture: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>', navRead: '<path d="M5 6h14M5 11h10M5 16h12"/>',
      navFields: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c1-4 4-6 7-6s6 2 7 6"/>', navCard: '<rect x="3" y="6" width="18" height="12" rx="2.5"/><path d="M7 11h6M7 14h4"/>',
      navShare: '<path d="M12 15V4M8 8l4-4 4 4M6 12v7h12v-7"/>' };
    ok('0.8 dock: the five step icons are the mock-up\'s line icons (camera, lines, person, card, share), not the old sprite',
      Object.entries(want).every(([id, paths]) => new RegExp(`id="${id}"[^>]*>[^<]*<svg class="vcge-icon vcge-step-icon" viewBox="0 0 24 24"[^>]*>${paths.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</svg>`).test(dockHtml))
      && !/class="vcge-step"[^>]*>[^<]*<svg[^>]*><use href="[^"]*sprite\.svg/.test(dockHtml));
    const dockCss = fs.readFileSync(`${R}/modules/mod01-shell/deck.css`, 'utf8'), r5Css = fs.readFileSync(`${R}/modules/mod01-shell/screens-r5.css`, 'utf8');
    ok('0.8 dock: the icons draw at the mock-up\'s line weight (1.6, Material 2, iOS 1.9), not the sprite\'s 2.3',
      /\.vcge-step \.vcge-icon \{[^}]*stroke-width: 1\.6;/.test(dockCss) && /\.vcge-step \.vcge-step-icon \* \{ stroke-width: inherit; \}/.test(dockCss)
      && /html\[data-style="material"\] \.vcge-step \.vcge-icon \{ stroke-width: 2;/.test(r5Css) && /html\[data-style="ios"\] \.vcge-step \.vcge-icon \{ stroke-width: 1\.9; \}/.test(r5Css));
  }
  ok('0.8 shell: no turtle, no shell plates and no MOD tags in the page; the shell art finds nothing to draw',
    !/id="deckTurtle"|id="deckPlates"|class="mod-tag/.test(html) && !/\.deck-turtle|\.deck-plates/.test(deckCss));
  ok('0.8 shell: sheets slide up from the bottom (380 ms, the sheet ease) over a scrim that fades in (260 ms), with a grab bar in both editions; and slide down again; none under reduced motion',
    /\.vcge-sheet-panel \{[^}]*animation: vcgeSheetUp 380ms var\(--ease-sheet\) both;/.test(deckCss) && /@keyframes vcgeSheetUp \{ from \{ transform: translateY\(105%\); \} to \{ transform: none; \} \}/.test(deckCss)
    && /\.vcge-sheet::before \{[^}]*background: rgba\(8, 6, 14, \.42\); animation: vcgeScrimIn 260ms/.test(deckCss)
    && /\.vcge-sheet\.is-closing \.vcge-sheet-panel \{[^}]*transform: translateY\(105%\); transition: transform 380ms var\(--ease-sheet\);/.test(deckCss)
    && /\n\.vcge-sheet-panel::before \{/.test(deckCss) && /--ease-sheet: cubic-bezier\(\.32, \.72, 0, 1\)/.test(deckCss)
    && /@media \(prefers-reduced-motion: reduce\) \{ \.vcge-sheet::before, \.vcge-sheet-panel \{ animation: none; \} \}/.test(deckCss));
  ok('0.8 shell: a screen slides in from the side it comes from (280 ms, 28 px, the mock-up ease), and only fades under reduced motion',
    /@keyframes vcgeInF \{ from \{ opacity: 0; transform: translateX\(28px\); \}/.test(deckCss) && /@keyframes vcgeInB \{ from \{ opacity: 0; transform: translateX\(-28px\); \}/.test(deckCss)
    && /\.enter-f \{ animation: vcgeInF 280ms var\(--ease-out\) both; \}/.test(deckCss) && /--ease-out: cubic-bezier\(\.2, \.8, \.2, 1\)/.test(deckCss)
    && /@media \(prefers-reduced-motion: reduce\) \{ \.enter-f, \.enter-b \{ animation: vcgeFade 150ms linear both; \} \}/.test(deckCss));
  // The walk (raven575's test report 2026-10-22): a capped spring, simulated at 60 frames a second
  const walkFor = (from, to, seconds = 8) => {
    let st = { x: from, v: 0 }, t = 0, top = 0, past = 0, at01 = null, settledAt = null;
    while (t < seconds && settledAt === null) {
      st = art.stepWalk(st, to, 1 / 60); t += 1 / 60;
      top = Math.max(top, Math.abs(st.v)); past = Math.max(past, (st.x - to) * Math.sign(to - from));
      if (at01 === null && t >= 0.1) at01 = Math.abs(st.x - from) / Math.abs(to - from);
      if (st.settled) settledAt = t;
    }
    return { top, past, at01, settledAt, x: st.x };
  };
  const hop = walkFor(0, 120), far = walkFor(900, 0);
  ok('shell art: the turtle gains speed slowly, runs a little past the icon, eases back and stops exactly on it',
    hop.at01 < 0.1 && hop.past > 2 && hop.past < 0.2 * 120 && hop.settledAt !== null && hop.settledAt < 3 && hop.x === 120, JSON.stringify(hop));
  ok('shell art: the turtle has a top speed, so a long way takes him a while, and he still gets there',
    far.top <= art.WALK.maxSpeed && far.settledAt > 2 && far.settledAt < 6 && far.x === 0, JSON.stringify(far));
  // Easy + premium step 2 (cardTabs.js): one category at a time; the mini card once the box has scrolled 40% of the card
  const tabs = await import(`${R}/modules/mod06-gui/cardTabs.js`);
  ok('card tabs: Colour, Logo, Style and Paper, in that order', tabs.CARD_TABS.join() === 'colour,logo,style,paper');
  ok('card tabs: the mini card shows only once the box has scrolled more than 40% of the card\'s height',
    !tabs.miniWanted(0, 240) && !tabs.miniWanted(96, 240) && tabs.miniWanted(97, 240) && !tabs.miniWanted(500, 0));
  ok('card tabs: the band behind the mini card is as tall as the shrunk card plus a small gap, and none without a card',
    tabs.miniBandHeight(240) === Math.ceil(240 * tabs.MINI_SCALE) + 8 && tabs.miniBandHeight(0) === 0, String(tabs.miniBandHeight(240)));
  {
    const btn = (t) => ({ dataset: { tab: t }, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } });
    const bs = tabs.CARD_TABS.map(btn), body = { dataset: { tab: 'colour' } }, look = { open: false };
    const fakeDoc = { querySelector: () => body, querySelectorAll: () => bs, getElementById: (id) => id === 'cardLookPanel' ? look : null };
    const seen = ['logo', 'style', 'paper', 'nonsense', 'colour'].map(t => `${tabs.showCardTab(fakeDoc, t)}:${look.open}:${bs.filter(b => b.attrs['aria-pressed'] === 'true').map(b => b.dataset.tab)}`);
    ok('card tabs: a pick shows that category alone, opens the Paper & logo panel only for Logo and Paper, and ignores an unknown name',
      seen.join('|') === 'logo:true:logo|style:false:style|paper:true:paper|paper:true:paper|colour:false:colour', seen.join('|'));
  }
  // Easy + premium step 3 (guesses.js): two or three guesses from the letters the reader nearly read
  const gs = await import(`${R}/modules/mod04-ocr/guesses.js`);
  const swaps = gs.wordSwaps('Dana Wh1tlock', [{ at: 7, chars: ['1', 'i', 'l'] }]);
  ok('guesses: each letter the reader nearly read is a word swap, surest first, then all first choices at once (no repeat)',
    swaps.map(s => `${s.from}>${s.to}`).join('|') === 'Wh1tlock>Whitlock|Wh1tlock>Whltlock', JSON.stringify(swaps));
  ok('guesses: no alts, a letter that no longer matches, or a single choice give no swap',
    gs.wordSwaps('Dana', []).length === 0 && gs.wordSwaps('Dana', [{ at: 1, chars: ['x', 'y'] }]).length === 0 && gs.wordSwaps('Dana', [{ at: 1, chars: ['a'] }]).length === 0);
  const two = gs.wordSwaps('J0hn Sm1th', [{ at: 1, chars: ['0', 'o'] }, { at: 7, chars: ['1', 'i'] }]);
  ok('guesses: two shaky words give one guess each and one with both fixed, three at most',
    gs.guessesFor('J0hn Sm1th', two).join('|') === 'John Sm1th|J0hn Smith', gs.guessesFor('J0hn Sm1th', two).join('|'));
  ok('guesses: a swap whose word is gone from the shown line is dropped, the line itself is never a guess, and the cap holds',
    gs.guessesFor('Whitlock', swaps).length === 0 && gs.guessesFor('Wh1tlock', [{ from: 'Wh1tlock', to: 'Wh1tlock' }]).length === 0
    && gs.guessesFor('a b c d', [{ from: 'a', to: 'A' }, { from: 'b', to: 'B' }, { from: 'c', to: 'C' }, { from: 'd', to: 'D' }]).length === gs.MAX_GUESSES);
  {
    const { ContactFormMapper: FM } = await import(`${R}/modules/mod05-form/formMapper.js`);
    const lines = new FM().classifyLines([{ text: 'Dana Whitlcck', alts: [{ at: 10, chars: ['c', 'o', 'e'] }], unsure: ['Whitlcck'] }, { text: 'dana@example.com' }, { text: '616.555.0142' }]);
    const name = lines.find(l => l.role === 'name');
    ok('guesses: a name the reader was unsure of comes to the review with its check and its guesses; a sure line has none',
      !!name && !!name.check && (name.guesses || []).join('|') === 'Dana Whitlock|Dana Whitleck' && !lines.find(l => l.role === 'email').guesses, JSON.stringify(lines));
  }
  // Layout step 1 (tier.js): the screen tier is the width over the text size; 21:9 from monitor width is wide
  const tier = await import(`${R}/modules/mod01-shell/tier.js`);
  const tiers = (pairs, size) => pairs.map(([w, h]) => tier.tierFor(w, h, size)).join();
  ok('layout: each tier starts at its width (600, 900, 1200, 1600, 2200)',
    tiers([[320, 640], [599, 800], [600, 800], [899, 800], [900, 800], [1199, 800], [1200, 800], [1599, 1000], [1600, 1000], [2199, 1200], [2200, 1200]])
    === 'phone,phone,small-tablet,small-tablet,large-tablet,large-tablet,laptop,laptop,monitor,monitor,wide');
  ok('layout: larger text lays out like a smaller screen, smaller text like a bigger one',
    tier.tierFor(1000, 800, 1.25) === 'small-tablet' && tier.tierFor(1100, 800, 0.875) === 'laptop' && tier.tierFor(1000, 800, 0) === 'large-tablet');
  ok('layout: a 21:9 window counts as wide from monitor width on, not below it',
    tier.tierFor(2560, 1080) === 'wide' && tier.tierFor(1680, 720) === 'wide' && tier.tierFor(1400, 600) === 'laptop' && tier.tierFor(1920, 1080) === 'monitor');
  let fakeRaf = [], fakeObs = null, fakeRo = null, fakeRoOn = null;
  const fakeRoot = { dataset: {}, style: { getPropertyValue: () => '1.25' } };
  const fakeWin = { innerWidth: 1000, innerHeight: 450, document: { documentElement: fakeRoot }, addEventListener() {},
    requestAnimationFrame: (f) => fakeRaf.push(f), MutationObserver: class { constructor(f) { fakeObs = f; } observe() {} },
    ResizeObserver: class { constructor(f) { fakeRo = f; } observe(el) { fakeRoOn = el; } } };
  tier.initTier(fakeWin);
  const firstTier = `${fakeRoot.dataset.tier}/${fakeRoot.dataset.short}`;
  fakeWin.innerHeight = 800; fakeRoot.style.getPropertyValue = () => '1'; fakeObs(); fakeRaf.forEach(f => f());
  ok('layout: html gets its tier and the short mark at once, and both follow a new text size or window', firstTier === 'small-tablet/1'
    && fakeRoot.dataset.tier === 'large-tablet' && !('short' in fakeRoot.dataset), firstTier);
  fakeWin.innerWidth = 1366; fakeRo();
  ok('layout: a new page size seen by the resize observer updates the tier at once (WebKit can be late with the resize event)',
    fakeRoOn === fakeRoot && fakeRoot.dataset.tier === 'laptop', fakeRoot.dataset.tier);
  // iPad run 2026-11-20: the page opened slid sideways; the tier check puts it back at the left edge and runs again on
  // turning, coming back to the tab, load and the fonts arriving
  {
    const heard = [], moved = [];
    const w2 = { innerWidth: 970, innerHeight: 1389, scrollX: 240, scrollY: 0, scrollTo: (x, y) => moved.push([x, y]),
      document: { documentElement: { dataset: {}, style: { getPropertyValue: () => '' } }, fonts: { ready: Promise.resolve() } },
      addEventListener: (n) => heard.push(n), requestAnimationFrame: (f) => f() };
    tier.initTier(w2);
    ok('layout: a page slid sideways is put back at the left edge, and the check reruns on turn, pageshow, load and fonts',
      moved.length === 1 && moved[0][0] === 0 && ['resize', 'orientationchange', 'pageshow', 'load'].every(n => heard.includes(n)), JSON.stringify([moved, heard]));
    ok('layout: the page never scrolls sideways (html overflow-x: clip)', /html \{ overflow-x: clip; \}/.test(fs.readFileSync(`${R}/modules/mod01-shell/ui.css`, 'utf8')));
  }
  const uiCssL = fs.readFileSync(`${R}/modules/mod01-shell/ui.css`, 'utf8');
  ok('layout: screens measure their own width, the shell is one centred column (the mock-up is a phone), drop-downs are 44 px',
    /@supports \(container-type: inline-size\) \{\s*\.deck-card \{ container: deck-card \/ inline-size; \}/.test(deckCss)
    && /--sh-col: 40rem;/.test(deckCss) && /\.deck \{[^}]*max-width: var\(--sh-col\); margin: 0 auto;/.test(deckCss)
    && /\nselect \{ min-height: var\(--vcge-tap\); \}/.test(uiCssL));
}

// MOD01 saved settings (settings.js): the one localStorage entry, `name=number` pairs, preferences only
{
  const fs = await import('node:fs');
  const st = await import(`${R}/modules/mod01-shell/settings.js`);
  const ui = await import(`${R}/modules/mod01-shell/ui.js`);
  localStorage.clear();
  ok('settings: one key, defaults right hand, colour-blind off, dark theme, Inter, normal text size', st.SETTINGS_KEY === 'vcge_settings' && JSON.stringify(st.DEFAULTS) === '{"hand":0,"cb":0,"theme":0,"font":0,"size":0,"wipe":0,"mode":0,"style":0,"tex":0,"look":0,"tour":0,"splash":0,"easy":0,"tip":0,"lang":0,"read":0,"snd":0,"vol":5}' && st.fontFor(0) === 'Inter' && st.scaleFor(0) === 1);
  ok('settings: the wipe after the lock is 7, 10 or 15 minutes, codes 0, 1, 2; 7 is the default and an unknown code is 7', st.WIPE_TIMES.map(t => `${t.code}:${t.minutes}`).join() === '0:7,1:10,2:15'
    && st.wipeMinutesFor(0) === 7 && st.wipeMinutesFor(1) === 10 && st.wipeMinutesFor(2) === 15 && st.wipeMinutesFor(9) === 7);
  {
    const root = { dataset: {}, classList: { toggle() {} }, style: { setProperty() {}, removeProperty() {} } };
    const minutes = [0, 1, 2, 7].map(w => { st.applySettings({ wipe: w }, root); return root.dataset.wipe; }).join();
    ok('settings: applySettings puts the wipe time on html as data-wipe in minutes (7, 10, 15; out of range is 7)', minutes === '7,10,15,7', minutes);
  }
  ok('settings: wipe=3 or more is out of range and reads as 7 minutes', st.parseSettings('wipe=3').wipe === 0 && st.parseSettings('wipe=2').wipe === 2 && st.parseSettings('wipe=-1').wipe === 0);
  ok('settings: nine text sizes, Smallest to Largest, smallest first, each with its own fixed code (the first four keep theirs); an unknown code is Normal', st.TEXT_SIZES.map(t => t.name).join() === 'Smallest,Small,Normal,Large,Larger,Big,Bigger,Huge,Largest'
    && st.TEXT_SIZES.every((t, i) => i === 0 || t.scale > st.TEXT_SIZES[i - 1].scale) && new Set(st.TEXT_SIZES.map(t => t.code)).size === 9 && st.scaleFor(0) === 1 && st.scaleFor(3) === 0.875 && st.scaleFor(2) === 1.25 && st.scaleFor(8) === 1.75 && st.scaleFor(9) === 1);
  ok('settings: every Settings font has its own fixed code, Inter 0, no code shared', ui.UI_FONTS.every(n => Number.isInteger(st.FONT_CODES[n])) && new Set(Object.values(st.FONT_CODES)).size === ui.UI_FONTS.length && Object.keys(st.FONT_CODES).length === ui.UI_FONTS.length);
  ok('settings: a line of name=number pairs reads back', JSON.stringify(st.parseSettings('hand=1;cb=1;theme=1;font=3;size=2;wipe=1')) === '{"hand":1,"cb":1,"theme":1,"font":3,"size":2,"wipe":1,"mode":0,"style":0,"tex":0,"look":0,"tour":0,"splash":0,"easy":0,"tip":0,"lang":0,"read":0,"snd":0,"vol":5}');
  ok('settings: an entry saved before the text size and wipe time existed reads as Normal and 7 minutes', JSON.stringify(st.parseSettings('hand=1;cb=0;theme=0;font=2')) === '{"hand":1,"cb":0,"theme":0,"font":2,"size":0,"wipe":0,"mode":0,"style":0,"tex":0,"look":0,"tour":0,"splash":0,"easy":0,"tip":0,"lang":0,"read":0,"snd":0,"vol":5}');
  ok('settings: missing or unreadable means the defaults', JSON.stringify(st.parseSettings(null)) === JSON.stringify(st.DEFAULTS) && JSON.stringify(st.parseSettings('garbage')) === JSON.stringify(st.DEFAULTS) && JSON.stringify(st.parseSettings('')) === JSON.stringify(st.DEFAULTS));
  ok('settings: an unknown name, an out-of-range or non-numeric value falls back to its default, the rest is kept', JSON.stringify(st.parseSettings('hand=1;name=Maria;cb=9;theme=x;font=99;size=9')) === '{"hand":1,"cb":0,"theme":0,"font":0,"size":0,"wipe":0,"mode":0,"style":0,"tex":0,"look":0,"tour":0,"splash":0,"easy":0,"tip":0,"lang":0,"read":0,"snd":0,"vol":5}');
  ok('settings: serialises every name in a fixed order and clamps', st.serializeSettings({ font: 2, hand: 1, size: 3 }) === 'hand=1;cb=0;theme=0;font=2;size=3;wipe=0' && st.serializeSettings({ cb: 6 }) === 'hand=0;cb=0;theme=0;font=0;size=0;wipe=0');
  ok('settings: Plain look is look=1, written only while on (an entry nobody switched reads as before); look=2 is out of range',
    st.serializeSettings({ look: 1 }) === 'hand=0;cb=0;theme=0;font=0;size=0;wipe=0;look=1' && st.serializeSettings({ look: 0 }) === 'hand=0;cb=0;theme=0;font=0;size=0;wipe=0'
    && st.parseSettings('look=2').look === 0 && st.parseSettings('tex=1;look=1').look === 1);
  ok('settings: tour=1 (first-run tour seen) and splash=1 (opening splash Off) are written only once set; 2 is out of range',
    st.serializeSettings({ tour: 1, splash: 1 }) === 'hand=0;cb=0;theme=0;font=0;size=0;wipe=0;tour=1;splash=1' && st.serializeSettings({ tour: 0, splash: 0 }) === 'hand=0;cb=0;theme=0;font=0;size=0;wipe=0'
    && st.parseSettings('tour=2;splash=2').tour === 0 && st.parseSettings('tour=2;splash=2').splash === 0);
  {
    const mem = new Map([['vcge_settings', 'hand=1;cb=0;theme=0;font=0;size=0;wipe=0']]);
    const store2 = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
    const before = st.tourSeen(store2);
    st.rememberTourSeen(store2);
    ok('settings: the tour flag is kept with the other choices in the one entry', !before && st.tourSeen(store2) && mem.get('vcge_settings') === 'hand=1;cb=0;theme=0;font=0;size=0;wipe=0;tour=1' && mem.size === 1);
    const root = { dataset: {}, classList: { toggle() {} }, style: { setProperty() {}, removeProperty() {} } };
    st.applySettings({ splash: 1 }, root); const off = root.dataset.splash; st.applySettings({ splash: 0 }, root);
    ok('settings: splash Off puts html[data-splash="off"], On takes it away', off === 'off' && root.dataset.splash === undefined);
  }
  st.saveSettings({ hand: 1, font: 2 });
  ok('settings: colour vision (raven575, 2026-11-10) keeps cb as one number, 2 to 5, and each choice has a name and hint',
    st.parseSettings('cb=5').cb === 5 && st.parseSettings('cb=2').cb === 2 && st.COLOUR_VISION.map(v => v.code).join() === '0,2,3,4,5'
    && st.COLOUR_VISION.every(v => v.name && v.hint) && st.visionFor(3).id === 'deutan' && st.visionFor(1).id === 'typical');
  { const ps = fs.readFileSync(`${R}/modules/mod01-shell/pictureSelect.js`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    ok('picture drop-down: imports nothing, stores nothing, no network or innerHTML; a listbox the keyboard can drive',
      !/^import /m.test(ps) && !/fetch\(|localStorage|sessionStorage|indexedDB|innerHTML|document\.cookie/.test(ps)
      && /'listbox'/.test(ps) && /'option'/.test(ps) && ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape', 'Enter'].every(k => ps.includes(`'${k}'`))); }
  ok('settings: save writes the one key and nothing else', localStorage.getItem('vcge_settings') === 'hand=1;cb=0;theme=0;font=2;size=0;wipe=0' && store.size === 1);
  ok('settings (step 7): Easy touch is easy=1, written only once it is on', st.parseSettings('easy=1').easy === 1 && st.parseSettings('').easy === 0
    && !st.serializeSettings(st.parseSettings('')).includes('easy') && /(^|;)easy=1(;|$)/.test(st.serializeSettings({ ...st.parseSettings(''), easy: 1 })));
  ok('settings: load reads it back', JSON.stringify(st.loadSettings()) === '{"hand":1,"cb":0,"theme":0,"font":2,"size":0,"wipe":0,"mode":0,"style":0,"tex":0,"look":0,"tour":0,"splash":0,"easy":0,"tip":0,"lang":0,"read":0,"snd":0,"vol":5}');
  st.clearSettings();
  ok('settings: clear removes it', store.size === 0 && JSON.stringify(st.loadSettings()) === JSON.stringify(st.DEFAULTS));
  localStorage.setItem('vcge_theme_preference', 'light');
  ok('settings: the old theme key is carried over once and removed', JSON.stringify(st.loadSettings()) === '{"hand":0,"cb":0,"theme":1,"font":0,"size":0,"wipe":0,"mode":0,"style":0,"tex":0,"look":0,"tour":0,"splash":0,"easy":0,"tip":0,"lang":0,"read":0,"snd":0,"vol":5}' && localStorage.getItem('vcge_theme_preference') === null && store.size === 0);
  const code = fs.readFileSync(`${R}/modules/mod01-shell/settings.js`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  ok('settings: subscribes to SETTINGS_WIPE_REQUESTED, imports only the bus, ui.js, themes.js, edition.js, pictureSelect.js, settingLock.js and i18n.js, no network, cookies or markup', /subscribe\(Events\.SETTINGS_WIPE_REQUESTED/.test(code)
    && (code.match(/^import .* from '([^']+)'/gm) || []).every(l => l.includes('share/eventBus.js') || l.includes("'./ui.js'") || l.includes("'./themes.js'") || l.includes("'./edition.js'") || l.includes("'./pictureSelect.js'") || l.includes("'./settingLock.js'") || l.includes("'./i18n.js'")) && !/fetch\(|document\.cookie|sessionStorage|indexedDB|innerHTML|publish\(/.test(code));
  ok('settings: the only storage key named in the code is the settings key (plus the old theme key it removes)', [...code.matchAll(/(?:getItem|setItem|removeItem)\((\w+)/g)].every(m => m[1] === 'SETTINGS_KEY' || m[1] === 'OLD_THEME_KEY'));
  ok('settings: the Settings sheet and the Welcome card carry the one-file disclaimer', fs.readFileSync(`${R}/../index.html`, 'utf8').includes('vCGE keeps one small settings file on this device (hand, colors, theme, appearance, style, texture, font, text size, wipe time, Plain look, the opening splash, screen language, and whether you have seen the tour). Nothing you scan, upload or type is ever saved.')
    && /<section id="cardWelcome"[\s\S]*?remembers none of your sensitive data[\s\S]*?<\/section>/.test(fs.readFileSync(`${R}/../index.html`, 'utf8')) && !fs.existsSync(`${R}/modules/mod01-shell/themeManager.js`));
  // Settings padlocks (raven575 21:46:37 UTC 2026-12-10, "Padlock per control" 21:59:58 UTC; narrowed 17:54 UTC 2026-12-15:
  // "Settings in vCGE don't need locks unless there is a dial or slider"): only the sliders sit in a locked row with their own
  // padlock; switches, drop-downs, chip rows and the theme box have none. The live preview (21:47:20 UTC) is pinned first.
  { const html = fs.readFileSync(`${R}/../index.html`, 'utf8');
    const sheet = html.slice(html.indexOf('<div id="settingsSheet"'), html.indexOf('<div id="settingsAbout"'));
    const rows = sheet.split(/(?=<div id="\w+" class="[^"]*\br5-lockable\b)/).slice(1);
    const controls = [...sheet.matchAll(/<(?:input|select) id="(\w+)"/g)].map(m => m[1]).concat(['appearanceChips', 'styleChips', 'appThemes']);
    const sliders = [...sheet.matchAll(/<input id="(\w+)" type="range"/g)].map(m => m[1]);
    const padFor = controls.map(id => rows.filter(r => r.includes(`id="${id}"`) && r.includes(`class="r5-padlock" aria-controls="${id}"`)).length);
    ok('settings padlocks (12-15): of the 18 Settings controls only the 2 sliders (text size, sounds volume) have a locked row and padlock; switches, drop-downs, chips and the theme box have none',
      controls.length === 18 && sliders.join() === 'sizeRange,soundVol' && controls.every((c, i) => padFor[i] === (sliders.includes(c) ? 1 : 0))
      && (sheet.match(/class="r5-padlock"/g) || []).length === 2 && (sheet.match(/r5-lockable" data-locked="1"/g) || []).length === 2, JSON.stringify(controls.filter((c, i) => padFor[i] !== (sliders.includes(c) ? 1 : 0))));
    const pv = sheet.slice(sheet.indexOf('<div id="settingsPreview"'));
    ok('settings preview: pinned first in the Settings body, hidden from screen readers and inert, made of the app\'s own buttons', /<div class="r5-body">\s*<!--[\s\S]*?-->\s*<div id="settingsPreview" class="r5-preview" aria-hidden="true" inert>/.test(sheet)
      && /vcge-btn vcge-btn-primary" tabindex="-1"/.test(pv.slice(0, 1200)) && /\.r5-preview \{ position: sticky; top: 0;/.test(fs.readFileSync(`${R}/modules/mod01-shell/screens-r5.css`, 'utf8')));
    const lock = fs.readFileSync(`${R}/modules/mod01-shell/settingLock.js`, 'utf8'), st = fs.readFileSync(`${R}/modules/mod01-shell/settings.js`, 'utf8');
    ok('settings padlocks: Settings code fixes controls through setFixed, never by setting disabled itself, and the sheet closing locks every row', !/\.disabled\s*=/.test(st) && (st.match(/setFixed\(/g) || []).length === 4
      && /c\.disabled = locked \|\| c\.hasAttribute\('data-fixed'\)/.test(lock) && /if \(leaving\(\)\) lockAll\(\)/.test(lock) && /contains\('is-closing'\)/.test(lock));
  }
  // The tagline (Locked, raven575 01:43 UTC 2026-11-23, the Herd tagline contest's winner): "Scan a card once. Keep the person for
  // good." is the only one; the old "Operation: Never Lose Contact" is gone from the app, its docs and its store text
  { const roots = ['index.html', 'src', 'docs', 'store', 'README.md'].map(p => `${R}/../${p}`);
    const files = [];
    const walk = (p) => { if (!fs.existsSync(p)) return; if (fs.statSync(p).isDirectory()) { if (!/node_modules|vendor/.test(p)) fs.readdirSync(p).forEach(n => walk(`${p}/${n}`)); } else if (/\.(html|js|mjs|css|md|json|xml|txt)$/.test(p)) files.push(p); };
    roots.forEach(walk);
    const old = files.filter(f => /Never Lose Contact/i.test(fs.readFileSync(f, 'utf8'))).map(f => f.slice(R.length + 4));
    ok('tagline: only "Scan a card once. Keep the person for good." (Locked 11-23); the old tagline is nowhere in the app, docs or store text', old.length === 0 && files.length > 50, old.join());
  }
  // App themes (themes.js, theme step 1): fixed codes, readable colours, branded ones left out of plain
  const th = await import(`${R}/modules/mod01-shell/themes.js`);
  const lin = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const lumOf = (h) => { const [r, g, b] = lin(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lumOf(a), lumOf(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const weak = th.THEMES.filter(t => { const v = t.vars;
    return ratio(v.text, v.surface) < 4.5 || ratio(v.text, v.bg) < 4.5 || ratio(v.muted, v.surface) < 4.5 || ratio(v.onAccent, v.accent) < 4.5 || ratio(v.accent, v.surface) < 3; });
  ok('themes: every colour theme reads at 4.5:1 (text and muted text on its surface, text on its page, the lit icon\'s text) and its accent at 3:1', weak.length === 0, weak.map(t => t.id).join());
  const card3d = await import(`${R}/modules/mod06-gui/card3dView.js`);
  ok('MOD06 0.8 run: the card\'s address line ends with the state and ZIP', card3d.cardAddressLine({ street: '100 Sample Road', city: 'Springfield', state: 'OH', zip: '45501' }, 'Suite 12') === '100 Sample Road, Suite 12, Springfield, OH 45501');
  ok('MOD06: an address without a state still shows its ZIP, and an empty one stays empty', card3d.cardAddressLine({ city: 'Springfield', zip: '45501' }) === 'Springfield, 45501' && card3d.cardAddressLine({}) === '');
  ok('themes: Dark 0 and Light 1 as before, then the eight Autumn palettes, then a dark and a light for each of the nine characters, then Creative\'s 0.8 palettes from 28; codes fixed and unique',
    th.THEMES.map(t => t.code).join() === [...Array(50).keys()].join() && th.THEMES[0].id === 'dark' && th.THEMES[1].id === 'light'
    && th.THEMES.filter(t => t.group === 'Autumn').map(t => t.id).join() === Object.keys(card3d.THEMES).join()
    && th.THEMES.filter(t => t.group === 'Team vCGE').length === 18 && th.THEMES.filter(t => t.group === 'Team vCGE').every(t => t.branded)
    && new Set(th.THEMES.map(t => t.id)).size === 50);
  // Creative's 0.8 palettes (CRTV-0020): Herd is Dark and Light; 4 more everyday and 7 seasonal, each a light then a dark
  const cr = th.CREATIVE_THEMES;
  ok('themes 0.8: Dark and Light carry Creative\'s Herd colours; then Signal, Autumn, Evergreen, Graphite (everyday) and Snowfall to Holly (seasonal), each light then dark, in both editions',
    th.THEMES[0].vars.bg === '#18151f' && th.THEMES[1].vars.bg === '#f5f2fa' && th.THEMES[1].vars.accent === '#17736e'
    && cr.map(t => t.id).join() === ['signal', 'autumn', 'evergreen', 'graphite', 'snowfall', 'lantern', 'heartfelt', 'bloom', 'tidepool', 'pumpkin', 'holly'].flatMap(k => [`${k}-light`, `${k}-dark`]).join()
    && cr.every((t, i) => t.code === 28 + i && t.mode === (i % 2 ? 'dark' : 'light') && !t.branded && ['sunk', 'soft', 'softInk', 'good', 'warn', 'stop'].every(k => /^#[0-9a-f]{6}$/.test(t.vars[k])))
    && cr.filter(t => t.group === 'Everyday').length === 8 && cr.filter(t => t.group === 'Seasonal').length === 14
    && th.THEME_GROUPS.join() === 'Basic,Everyday,Seasonal,Autumn,Team vCGE', cr.map(t => t.id).join());
  ok('themes: plain lists Basic, Everyday, Seasonal and Autumn only, and reads a saved character theme as Dark or Light by its mode',
    th.themesFor(true).length === 32 && th.themesFor(false).length === 50 && th.themeFor(13, true).id === 'light' && th.themeFor(12, true).id === 'dark'
    && th.themeFor(12, false).id === 'shutout-dark' && th.themeFor(99).id === 'dark');
  const props = {}, cls = {};
  const troot = { dataset: {}, classList: { toggle: (c, on) => { cls[c] = on; } }, style: { setProperty: (k, v) => { props[k] = v; }, removeProperty: (k) => { delete props[k]; } } };
  th.applyTheme(troot, 5);   // Cranberry, a dark theme
  const cran = `${troot.dataset.appTheme}/${cls.dark}/${Object.keys(props).length}/${props['--vcge-accent']}`;
  th.applyTheme(troot, 1);
  const lightState = `${troot.dataset.appTheme}/${cls.dark}/${Object.keys(props).length}/${props['--vcge-sunk']}`;
  th.applyTheme(troot, 5);
  ok('themes: a colour theme puts its seven colours and its name on html and sets dark by its mode; Light puts Creative\'s Herd light (13 colours) in their place, and an older theme takes the extra six away again',
    cran === `cranberry/true/7/${th.themeFor(5).vars.accent}` && lightState === 'light/false/13/#ece7f5' && Object.keys(props).length === 7 && !('--vcge-sunk' in props), cran + ' ' + lightState);
  const em = await import(`${R}/modules/mod01-shell/emblems.js`);
  const deckCss = fs.readFileSync(`${R}/modules/mod01-shell/deck.css`, 'utf8');
  ok('0.8 emblems: one line-art emblem per card (Shutout, Iris, Glyph, Pidge, Flipside, Airlock), stroked in currentColor with no style attributes, scripts or links; hidden in forced colours',
    Object.entries(em.EMBLEMS).map(([c, e]) => `${c}:${e.pilot}`).join() === 'welcome:shutout,capture:iris,read:glyph,fields:pidge,card:flipside,share:airlock'
    && Object.values(em.EMBLEMS).every(e => { const t = em.emblemSvg(e); return t.includes('stroke="currentColor"') && t.includes('aria-hidden="true"') && !/style=|<script|href=|<text/i.test(t); })
    && /@media \(forced-colors: active\) \{ \.vcge-tex, \.vcge-emblem \{ display: none; \} \}/.test(deckCss)
    && /\.vcge-emblem \{[^}]*pointer-events: none/.test(deckCss) && /\.vcge-tex \{[^}]*pointer-events: none/.test(deckCss));
  ok('settings: theme codes up to the last theme read back; past it is Dark', st.parseSettings('theme=49').theme === 49 && st.parseSettings('theme=50').theme === 0);
  // 0.8 redo R5: Appearance, the six platform styles and the texture switch, in the same one entry
  ok('settings 0.8: mode, style and tex are written only once they differ from their defaults, after the six older names',
    st.serializeSettings({ hand: 1 }) === 'hand=1;cb=0;theme=0;font=0;size=0;wipe=0'
    && st.serializeSettings({ mode: 1, style: 3, tex: 1 }) === 'hand=0;cb=0;theme=0;font=0;size=0;wipe=0;mode=1;style=3;tex=1'
    && st.serializeSettings({ style: 9, tex: 2, mode: 5 }) === 'hand=0;cb=0;theme=0;font=0;size=0;wipe=0');
  ok('settings 0.8: the six styles keep fixed codes (Herd 0, Material 1, iOS 2, Windows 3, GNOME 4, KDE 5); an unknown code is Herd',
    st.STYLES.map(t => `${t.code}:${t.id}`).join() === '0:herd,1:material,2:ios,3:windows,4:gnome,5:kde' && st.styleFor(9).id === 'herd' && st.parseSettings('style=6').style === 0);
  ok('settings 0.8: an entry from 0.7 (no mode, style or tex) reads as the fixed theme, Herd style and the texture on',
    JSON.stringify(st.parseSettings('hand=0;cb=0;theme=1;font=0;size=0;wipe=0')) === '{"hand":0,"cb":0,"theme":1,"font":0,"size":0,"wipe":0,"mode":0,"style":0,"tex":0,"look":0,"tour":0,"splash":0,"easy":0,"tip":0,"lang":0,"read":0,"snd":0,"vol":5}'
    && st.effectiveTheme(st.parseSettings('theme=1'), true) === 1 && st.effectiveTheme(st.parseSettings('theme=0'), false) === 0);
  ok('settings 0.8: Appearance System shows the family\'s light or dark code by the device; a one-version theme stays itself',
    st.effectiveTheme({ theme: 1, mode: 1 }, true) === 0 && st.effectiveTheme({ theme: 0, mode: 1 }, false) === 1
    && st.effectiveTheme({ theme: 46, mode: 1 }, true) === 47 && st.effectiveTheme({ theme: 12, mode: 1 }, false) === 13 && st.effectiveTheme({ theme: 5, mode: 1 }, false) === 5);
  {
    const fam = th.THEME_FAMILIES, codes = fam.flatMap(f => [f.light, f.dark]).filter(c => c !== null).sort((a, b) => a - b);
    ok('themes 0.8: the families use every fixed code exactly once (Herd = Light 1 + Dark 0), the mock-up\'s 5 everyday and 7 seasonal first',
      codes.join() === th.THEMES.map(t => t.code).sort((a, b) => a - b).join() && fam[0].id === 'herd' && fam[0].light === 1 && fam[0].dark === 0
      && fam.filter(f => f.group === 'Everyday').map(f => f.label).join() === 'Herd,Signal,Autumn,Evergreen,Graphite'
      && fam.filter(f => f.group === 'Seasonal').map(f => f.label).join() === 'Snowfall,Lantern,Heartfelt,Bloom,Tidepool,Pumpkin,Holly'
      && th.familyOf(47).id === 'pumpkin' && th.familyOf(2).id === 'card-pumpkin' && th.familyCode(th.familyOf(3), 'light') === 3, fam.map(f => f.id).join());
    const r0 = { dataset: {}, classList: { toggle: () => {} }, style: { setProperty: () => {}, removeProperty: () => {} } };
    st.applySettings({ style: 1, tex: 1, theme: 1, mode: 1 }, r0, true);
    const a = `${r0.dataset.style}/${r0.dataset.tex}/${r0.dataset.appTheme}`;
    st.applySettings({}, r0, true);
    ok('settings 0.8: applySettings puts the style and the texture on html (data-style, data-tex) and System picks Herd dark on a dark device',
      a === 'material/off/dark' && `${r0.dataset.style}/${r0.dataset.tex}/${r0.dataset.appTheme}` === 'herd/on/dark', a);
    const html5 = fs.readFileSync(`${R}/../index.html`, 'utf8'), css5 = fs.readFileSync(`${R}/modules/mod01-shell/screens-r5.css`, 'utf8');
    const vault5 = html5.slice(html5.indexOf('<div id="vaultPage"'), html5.indexOf('<div id="settingsSheet"'));
    const set5 = html5.slice(html5.indexOf('<div id="settingsSheet"'), html5.indexOf('<div id="exportQrSheet"'));
    ok('R5 Vault sheet: the lock ring, the two switches, the lock chips (2 min only offered), the wipe chips 7/10/15, Activity, Lock now and the wipe with the trash',
      /id="vaultRingArc"/.test(vault5) && /id="pinSwitch"/.test(vault5) && /id="biometricSwitch"/.test(vault5)
      && /aria-pressed="true">2 min<\/button><button[^>]* disabled>5 min<\/button><button[^>]* disabled>15 min<\/button>/.test(vault5)
      && [...vault5.matchAll(/data-wipe="(\d)"[^>]*>(\d+) min</g)].map(m => `${m[1]}:${m[2]}`).join() === '0:7,1:10,2:15'
      && /id="auditLog"/.test(vault5) && /id="vaultLockNowBtn"/.test(vault5) && /id="wipeVaultBtn"[^>]*>.*sprite\.svg#trash/.test(vault5)
      && vault5.indexOf('id="wipeVaultBtn"') > vault5.indexOf('id="auditLog"'));
    ok('R5: the trash left the cards (it is the Vault sheet\'s wipe button now)', !/class="vcge-trash"/.test(html5));
    ok('R5 Settings sheet: theme swatches, Appearance System / Light / Dark, the six styles, the text-size slider, the Comfort switches, a live Plain look switch with its ask, the credit and About',
      /id="appThemes"/.test(set5) && [...set5.matchAll(/data-v="(\w+)"/g)].map(m => m[1]).join() === 'system,light,dark'
      && [...set5.matchAll(/data-style="(\w+)"/g)].map(m => m[1]).join() === st.STYLES.map(t => t.id).join()
      && /<input id="sizeRange" type="range"/.test(set5) && ['handToggle', 'cbToggle', 'texToggle'].every(id => new RegExp(`<input id="${id}" type="checkbox" role="switch"`).test(set5))
      && /<input id="plainToggle" type="checkbox" role="switch" class="r5-toggle" aria-describedby="plainNote">/.test(set5) && /id="plainConfirm" class="r5-plain-confirm hidden"/.test(set5)
      && /class="vcge-pm-credit"/.test(set5) && /id="settingsAbout"/.test(set5));
    // raven575 (2026-11-03): the theme box starts closed with 3 quick picks; the Dyslexia, Colour-blind and Left-handed switches are one Accessibility group
    ok('Settings: the theme box is one closed details (summary shows the theme in use) holding the swatches and More themes',
      /<details id="themePicker" class="r5-picker">\s*<summary id="themeSummary"[^>]*><i id="themeSummarySwatch"[^>]*><\/i><span id="themeSummaryName">Herd<\/span><\/summary>\s*<div id="appThemes"[^>]*><\/div>\s*<details id="moreThemes"/.test(set5)
      && !/id="themePicker"[^>]* open/.test(set5));
    ok('Settings: the quick picks are Herd, Signal, Graphite; every other palette is under More themes, none twice', st.QUICK_THEMES.join() === 'herd,signal,graphite'
      && st.SWATCH_GROUPS.map(g => `${g.label}:${g.more}`).join() === 'Quick picks:false,Everyday:true,Seasonal:true,Autumn:true,Team vCGE:true'
      && st.swatchFamilies(th.THEME_FAMILIES, 'Quick').map(f => f.id).join() === 'herd,signal,graphite'
      && st.swatchFamilies(th.THEME_FAMILIES, 'Everyday').map(f => f.id).join() === 'autumn,evergreen'
      && st.SWATCH_GROUPS.flatMap(g => st.swatchFamilies(th.THEME_FAMILIES, g.group)).length === th.THEME_FAMILIES.length);
    // Phone test 562 (11-23): Cornerstone and Shutout both showed amber over near-black; the Team shows its light page
    const swFam = (id) => th.THEME_FAMILIES.find(f => f.id === id), page = (id) => { const f = swFam(id); return st.swatchPage(f, f.light !== null ? th.themeFor(f.light) : null, f.dark !== null ? th.themeFor(f.dark) : null); };
    const teamPages = st.swatchFamilies(th.THEME_FAMILIES, 'Team vCGE').map(f => page(f.id));
    ok('Settings: a Team vCGE swatch shows its light page (each character its own tint), every other palette its dark page',
      page('cornerstone') === th.themeFor(11).vars.bg && page('shutout') === th.themeFor(13).vars.bg && page('cornerstone') !== page('shutout')
      && new Set(teamPages).size === teamPages.length && page('herd') === th.themeFor(0).vars.bg, JSON.stringify(teamPages));
    // Premium controls (raven575 11-23): a slider's track is filled with the accent up to its value
    const rf = await import(`${R}/modules/mod01-shell/rangeFill.js`);
    ok('premium sliders: the fill is the value\'s share of min to max (0% at min, 100% at max, clamped, 0.1% steps; 0 to 100 when unset)',
      rf.fillPercent(0, 0, 100) === '0%' && rf.fillPercent(100, 0, 100) === '100%' && rf.fillPercent(50, 0, 100) === '50%'
      && rf.fillPercent(1, 0, 3) === '33.3%' && rf.fillPercent(-5, 0, 10) === '0%' && rf.fillPercent(15, 0, 10) === '100%'
      && rf.fillPercent(25, '', '') === '25%' && rf.fillPercent(5, 10, 10) === '0%' && rf.fillPercent('0.9', '0.8', '1.4') === '16.7%');
    ok('premium sliders: the Settings text size and the card\'s Paper sliders are the ones painted', rf.RANGE_SELECTOR === '.r5-range input[type="range"], .r4-strength input[type="range"]');
    const a11y = set5.indexOf('id="a11yLabel">Accessibility</h4>'), comfort = set5.indexOf('<h4>Comfort</h4>');
    ok('Settings: Accessibility holds Dyslexia-friendly font, Colour-blind mode and Left-handed, in that order, before Comfort (texture and Plain look)', a11y > 0 && comfort > a11y
      && ['dyslexiaToggle', 'cbToggle', 'handToggle'].map(id => set5.indexOf(`<input id="${id}" type="checkbox" role="switch"`)).every((i, n, a) => i > a11y && i < comfort && (n === 0 || i > a[n - 1]))
      && ['texToggle', 'plainToggle'].every(id => set5.indexOf(`<input id="${id}"`) > comfort));
    ok('Settings: the dyslexia switch sets the font code only (OpenDyslexic on, Inter off), so nothing new is stored', st.DYSLEXIA_FONT === st.FONT_CODES['OpenDyslexic'] && st.dyslexiaFont(true) === 3 && st.dyslexiaFont(false) === 0
      && st.serializeSettings({ font: st.dyslexiaFont(true) }) === 'hand=0;cb=0;theme=0;font=3;size=0;wipe=0');
    {
      const ui = fs.readFileSync(`${R}/modules/mod01-shell/ui.css`, 'utf8'), deck = fs.readFileSync(`${R}/modules/mod01-shell/deck.css`, 'utf8');
      ok('iPad run 11-20: OpenDyslexic (code 3) is pulled in to a normal width, buttons and fields too',
        /html\[data-font="3"\] body \{ letter-spacing: -0\.05em; word-spacing: -0\.15em; \}/.test(ui) && /html\[data-font="3"\] body :is\(button, input, select, textarea\) \{ letter-spacing: inherit;/.test(ui));
      ok('iPad run 11-20: a button picture sits beside its word (inline, not the block every svg gets from the base styles)',
        /\.vcge-icon\.ic-btn \{ display: inline-block;/.test(deck));
    }
    ok('R5: the texture switch hides the dot texture, and each of the five other styles has its own look',
      /html\[data-tex="off"\] \.vcge-tex \{ display: none; \}/.test(css5) && ['material', 'ios', 'windows', 'gnome', 'kde'].every(k => css5.includes(`html[data-style="${k}"]`)));
    ok('R5: the Vault and Settings sheets carry Ghost\'s and Shutout\'s emblems', Object.entries(em.SHEET_EMBLEMS).map(([id, e]) => `${id}:${e.pilot}`).join() === 'vaultPage:ghost,settingsSheet:shutout'
      && Object.values(em.SHEET_EMBLEMS).every(e => !/style=|<script|href=/i.test(em.emblemSvg(e))));
  }
  localStorage.clear();
}

// MOD02 padlock hand-off: pure frame maths (the drawing itself is checked in the browser suite)
{
  const h = await import(`${R}/modules/mod02-vault/lockHandoff.js`);
  ok('hand-off cycle is 1.25 to 1.5 s, stepped at 24 to 30 fps', h.HANDOFF_MS >= 1250 && h.HANDOFF_MS <= 1500 && h.HANDOFF_FPS >= 24 && h.HANDOFF_FPS <= 30);
  ok('a hand-off is a move between step cards, never from or onto Welcome or at boot', h.isHandoff('read', 'fields') && h.isHandoff('card', 'share') && !h.isHandoff(null, 'capture') && !h.isHandoff('welcome', 'capture') && !h.isHandoff('share', 'welcome') && !h.isHandoff('read', 'read'));
  let max = 0; for (let x = 0; x <= 1; x += 0.0005) max = Math.max(max, h.easeOvershoot(x));
  ok('the shackle lands with a 4 to 6 percent overshoot and settles', h.easeOvershoot(0) === 0 && h.easeOvershoot(1) === 1 && max >= 1.04 && max <= 1.06, max.toFixed(4));
  const start = h.frameAt(0), mid = h.frameAt(0.5), end = h.frameAt(1);
  ok('starts unlocked and orange, invisible', !start.locked && start.colour === 0 && start.opacity === 0 && start.shackle < 0);
  ok('mid-cycle it is locked and green: the shackle is down, the dial has turned', mid.locked && mid.colour === 1 && mid.shackle === 0 && mid.dial > 0 && mid.opacity === 1);
  ok('ends unlocked and orange again, faded out', !end.locked && end.colour === 0 && end.opacity === 0 && end.shackle === start.shackle && end.dial > mid.dial);
  ok('the shackle position changes with the colour, so colour is never the only cue', h.frameAt(0.2).locked === (h.frameAt(0.2).colour > 0) || h.frameAt(0.3).locked);
  ok('frames snap to the grid', h.quantize(0.5) === Math.floor(0.5 * Math.round(h.HANDOFF_MS / 1000 * h.HANDOFF_FPS)) / Math.round(h.HANDOFF_MS / 1000 * h.HANDOFF_FPS) && h.quantize(1) === 1 && h.quantize(0) === 0);
  ok('end state under reduce motion is the open orange lock, shown still', !h.END_STATE.locked && h.END_STATE.colour === 0 && h.END_STATE.opacity === 1);
  ok('orange to green mix', h.mixColour(0) === 'rgb(249, 115, 22)' && h.mixColour(1) === 'rgb(34, 197, 94)');
}

// MOD02 hold-to-wipe: hold timing (the dialog itself is checked in the browser suite)
{
  const w = await import(`${R}/modules/mod02-vault/wipeDialog.js`);
  ok('Yes must be held 1.5 s', w.HOLD_MS === 1500);
  ok('hold progress runs 0 to 1 and clamps', w.holdProgress(0, 1000) === 0 && w.holdProgress(1000, 1000) === 0 && w.holdProgress(1000, 1750) === 0.5 && w.holdProgress(1000, 2500) === 1 && w.holdProgress(1000, 9000) === 1);
  ok('the settings-wipe signal exists and carries no data by name', share.Events.SETTINGS_WIPE_REQUESTED === 'SETTINGS_WIPE_REQUESTED');
}

// MOD05 Fields card (fieldsCard.js): the pop-in timing and the "Insert Fake Contact?" labels
{
  const fc = await import(`${R}/modules/mod05-form/fieldsCard.js`);
  ok('the pop-in is 320 ms stepped at 26 fps (8 steps), like the padlock and the shimmer', fc.POP_MS === 320 && fc.POP_FPS === 26 && fc.POP_STEPS === 8);
  ok('the list prompt and the green button read as raven575 asked (#61: "Sample vCGE pilot contact")', fc.SAMPLE_PROMPT === 'Sample vCGE pilot contact' && fc.DONE_LABEL === "Everything's correct");
  ok('#61: a pilot is listed by name with their animal in front', fc.sampleLabel({ firstName: 'Pidge', lastName: 'the Octopus', organization: 'Team vCGE', logo: 'src/vendor/icons/animals/octopus.svg' }) === '🐙 Pidge the Octopus'
    && fc.sampleLabel({ firstName: 'Iris', lastName: 'the Lynx', logo: 'src/vendor/icons/animals/cat.svg' }) === '🐈 Iris the Lynx'
    && fc.sampleLabel({ firstName: 'Tally', lastName: 'the Hamster', logo: 'src/vendor/icons/animals/hamster.svg' }) === '🐹 Tally the Hamster' && Object.keys(fc.ANIMAL_EMOJI).length === 10);
  const { PRESETS } = await import(`${R}/modules/mod06-gui/card3dView.js`).catch(() => ({ PRESETS: null }));
  ok('#61: every pilot sample has an animal in the list', !PRESETS || PRESETS.every(p => /^\p{Extended_Pictographic} \S+(?: \S+)+$/u.test(fc.sampleLabel(p))), PRESETS && PRESETS.map(fc.sampleLabel).join('|'));
  ok('plain edition: the list reads "Sample contact" and names each person with their company', fc.PLAIN_SAMPLE_PROMPT === 'Sample contact'
    && (await import(`${R}/modules/mod06-gui/card3dView.js`)).PLAIN_PRESETS.map(fc.sampleLabel)[0] === 'Avery Collins, Northwind Design');
  ok('a sample without an animal is listed by name and company, never by its emoji label', fc.sampleLabel({ label: '🤖 AI Research Lead', firstName: 'Elena', lastName: 'Rostova', organization: 'NeuralShift AI' }) === 'Elena Rostova, NeuralShift AI'
    && fc.sampleLabel({ label: '🎨 Solo', firstName: 'Kai' }) === 'Kai' && fc.sampleLabel({ label: ' Plain label ' }) === 'Plain label' && fc.sampleLabel({}) === 'Sample contact');
  // Make it cute (2026-10-21): the "Unknown" tray (F4, video review #53), the pigeonhole tabs (F1), the FILED stamp (F2)
  ok('F4: the tray takes the Ignore lines only, trimmed, each once, in card order', JSON.stringify(fc.unplacedLines([
    { text: 'Jane Doe', role: 'name' }, { text: '  Ask about the  spring promo ', role: 'ignore' }, { text: 'Since 1998', role: 'notes' },
    { text: 'yr. O/ NE', role: 'ignore' }, { text: 'Ask about the spring promo', role: 'ignore' }, { text: '   ', role: 'ignore' }, { text: 'no role' }
  ])) === JSON.stringify(['Ask about the spring promo', 'yr. O/ NE', 'no role']) && fc.unplacedLines(null).length === 0);
  ok('F4: a line filed into an empty box fills it; a filled box gets it added (Notes on a new line)', fc.fileText('', 'Suite 405') === 'Suite 405' && fc.fileText('  ', 'x') === 'x'
    && fc.fileText('4120 Lakeshore Rd ', 'Suite 405') === '4120 Lakeshore Rd Suite 405' && fc.fileText('Met at expo', 'Ask about the spring promo', true) === 'Met at expo\nAsk about the spring promo');
  ok('F1: every vest pocket has a tab (NAME, TITLE, CO., TEL, MAIL, WEB, ADDR, NOTE)', [...new Set(Object.values(fc.SLOT_OF))].sort().join() === 'addr,co,mail,name,note,tel,title,web');
  const fieldsCss = (await import('node:fs')).readFileSync(`${R}/modules/mod05-form/fields.css`, 'utf8');
  ok('F2: the stamp press is 180 ms in the code and the style sheet, and reduce motion turns it off', fc.STAMP_MS === 180 && /\.fields-ok\.is-stamping \.fields-stamp \{ animation: fields-stamp 180ms/.test(fieldsCss)
    && /prefers-reduced-motion: reduce\) \{\s*\.fields-ok\.is-stamping \.fields-stamp \{ animation: none; \}/.test(fieldsCss));
  ok('F1/F2: the plain edition hides the tabs and the stamp', fieldsCss.includes('html[data-edition="plain"] .fields-slot, html[data-edition="plain"] .fields-stamp { display: none; }'));
  ok('0.8 "+ Add a field": the rarer boxes are prefix, suffix, middle name, nickname, pronouns (12-15) and birthday', fc.MORE_FIELDS.join() === 'namePrefix,nameSuffix,middleName,nickname,pronouns,birthday');
  ok('0.8 "+ Add a field": the boxes show once pressed open, or while one holds something (spaces do not count)', !fc.moreFieldsShown(false, ['', '  ', undefined]) && fc.moreFieldsShown(true, []) && fc.moreFieldsShown(false, ['', 'Dr.']));
  {
    const html = (await import('node:fs')).readFileSync(`${R}/../index.html`, 'utf8');
    const details = html.slice(html.indexOf('<section id="cardFields"'), html.indexOf('<section id="cardCard"'));
    const read = html.slice(html.indexOf('<section id="cardRead"'), html.indexOf('<section id="cardFields"'));
    const groups = [...details.matchAll(/<h4[^>]*class="fields-group"[^>]*>([^<]+)<\/h4>/g)].map(m => m[1]);
    ok('0.8 Details: grouped Name, Work, Reach, Notes (then the "More" boxes), "+ Add a field" after the form, the sample list and Clear form last',
      groups.join() === 'Name,Work,Reach,Notes,More' && details.indexOf('id="fieldsAddBtn"') > details.indexOf('id="fieldsUnknown"')
      && details.indexOf('id="fakeContactSelect"') > details.indexOf('id="fieldsAddBtn"') && details.indexOf('id="clearFormBtn"') > details.indexOf('id="fieldsAddBtn"')
      && /data-next="#fieldsDoneBtn" data-next-label="Make the card"/.test(details), groups.join());
    ok('0.8 Read: the thumbnail, then the lines, then the tip that more fields come next; Fill details is the dock\'s',
      read.indexOf('id="ocrThumb"') > 0 && read.indexOf('id="ocrThumb"') < read.indexOf('id="ocrLines"') && read.indexOf('id="ocrLines"') < read.indexOf('id="ocrMoreFields"')
      && /more fields, like a birthday or a second email, on the next step/.test(read) && /data-next="#applyOcrBtn" data-next-label="Fill details"/.test(read));
    const r3css = (await import('node:fs')).readFileSync(`${R}/modules/mod01-shell/screens-r3.css`, 'utf8');
    ok('0.8 Read and Details: colours come from the shell\'s tokens (no hard-coded colour outside the fallbacks and the chevron)',
      !/#[0-9a-f]{3,8}\b/i.test(r3css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/var\(--vcge-[a-z]+, #[0-9a-f]+\)/gi, '').replace(/url\("data:[^"]*"\)/g, '')));
  }
  ok('the tray titles read as approved', fc.UNKNOWN_TITLE === 'Unknown: tap to file' && /Tap one, then tap the box it belongs in\./.test(fc.UNKNOWN_HELP));
}

// MOD08 Export (Airlock), redesign step 10: file names from the contact, the QR pop-up's choices, the logo through the Vault
{
  const { EgressController, safeFileName, FILE_NAME_MAX } = await import(`${R}/modules/mod08-egress/egressController.js`);
  const { cleanChoices, defaultChoices, previewNote, renderOptions, QR_FRAMES, QR_DOTS, QR_EYES, QR_DOT_SIZES, QR_PAIR_NAMES, QR_COLOURS, QR_PRINT_CM } = await import(`${R}/modules/mod08-egress/exportDialogs.js`);
  const M7 = await import(`${R}/modules/mod07-qr/qrGenerator.js`);
  const { QR_FRAMES: MOD07_FRAMES, QR_DOTS: MOD07_DOTS } = M7;
  ok('MOD08 safe file names keep spaces and drop what Windows, macOS and Linux forbid', safeFileName('Jane Doe') === 'Jane Doe' && safeFileName(' Smith / Jones: "Co" <*?> |x| ') === 'Smith Jones Co x' && safeFileName('a\u0000b\u001fc') === 'abc');
  ok('MOD08 leading and trailing dots and spaces go; an empty name gives the fallback', safeFileName('.. hidden ..') === 'hidden' && safeFileName('   ') === 'Contact' && safeFileName('///', 'Card') === 'Card');
  ok('MOD08 very long names are cut', safeFileName('x'.repeat(200)).length === FILE_NAME_MAX);
  const e = new EgressController();
  e.setPayload('BEGIN:VCARD', { namePrefix: 'Dr.', firstName: 'Jane', middleName: 'Q.', lastName: 'Doe', nameSuffix: 'PhD', organization: 'Acme' }, { hasDetails: true });
  ok('MOD08 files are named after the full name', e.baseName() === 'Dr. Jane Q. Doe, PhD' && e.fileName('.vcf') === 'Dr. Jane Q. Doe, PhD.vcf' && e.fileName(' QR.png') === 'Dr. Jane Q. Doe, PhD QR.png');
  e.setPayload('BEGIN:VCARD', { organization: 'Smith, Jones & Co', firstName: '  ' }, { hasDetails: true });
  ok('MOD08 without a name the company names the files', e.baseName() === 'Smith, Jones & Co' && e.fileName('.vcf') === 'Smith, Jones & Co.vcf');
  e.setPayload('BEGIN:VCARD', { phones: [{ type: 'work', value: '555' }] }, { hasDetails: true });
  ok('MOD08 with neither, "Contact"', e.baseName() === 'Contact' && e.fileName('.vcf') === 'Contact.vcf' && e.fileName(' QR.png') === 'Contact QR.png');
  // Quick Scan's hand-off (raven575 11-24): the Android Create contact screen gets the name, address lines and typed lists
  e.setPayload('BEGIN:VCARD', { firstName: 'Alex', lastName: 'Sample', organization: 'Example Co', jobTitle: ' Owner ', street: '1 Main St', unitType: 'Suite', unitNumber: '4',
    city: 'Springfield', state: 'IL', zip: '62701', country: 'United States', addressType: 'work',
    phones: [{ type: 'mobile', value: '555-0100' }, { type: 'work', value: '  ' }], emails: [{ type: 'work', value: 'alex@example.com' }], websites: [] }, { hasDetails: true });
  const nc = e.newContactFields();
  ok('MOD08 Quick Scan: the new-contact fields carry the name, company, title and the address as lines (no default country)',
    nc.name === 'Alex Sample' && nc.organization === 'Example Co' && nc.jobTitle === 'Owner' && nc.address === '1 Main St Suite 4\nSpringfield, IL 62701' && nc.addressType === 'work', JSON.stringify(nc));
  ok('MOD08 Quick Scan: blank entries are left out; each phone and email keeps its type', nc.phones.length === 1 && nc.phones[0].type === 'mobile' && nc.emails[0].value === 'alex@example.com' && nc.websites.length === 0);
  const windowBefore = globalThis.window;
  globalThis.window = { vcgeAndroid: { newContact: (json) => { globalThis.__nc = JSON.parse(json); return true; } } };
  ok('MOD08 Quick Scan: in the Android app the hand-off opens its Create contact screen', e.newContact() === 'contacts' && globalThis.__nc.name === 'Alex Sample');
  globalThis.window = windowBefore; delete globalThis.__nc;
  e.setPayload('BEGIN:VCARD', { firstName: 'A/B', lastName: 'C:D' }, { hasDetails: true });
  ok('MOD08 a name with path characters still makes a safe file name', e.fileName('.vcf') === 'AB CD.vcf');
  ok('MOD08 the share-sheet File carries the same name', typeof File === 'undefined' || e.vcfFile().name === 'AB CD.vcf');
  // The logo for the card goes through the Vault's logo slot (mod08 writes, mod06 reads), never to the card view.
  const { VaultStore } = await import(`${R}/modules/mod02-vault/vaultStore.js`);
  const store = new VaultStore({ isUserGesture: () => false });
  const seen = []; store.handle('mod06').onChange('logo', (n) => seen.push(n));
  ok('MOD08 no Vault handle: the logo is not offered anywhere', e.offerLogoToCard({ photo: 'data:image/jpeg;base64,AAA', display: 'data:image/png;base64,BBB' }) === false);
  e.setVault(store.handle('mod08'));
  ok('MOD08 "Also use this logo on my card" writes the Vault logo slot; the card view sees the change by slot name only', e.offerLogoToCard({ photo: 'data:image/jpeg;base64,AAA', display: 'data:image/png;base64,BBB' }) === true
    && JSON.stringify(seen) === '[{"slot":"logo"}]' && store.handle('mod06').get('logo').display === 'data:image/png;base64,BBB');
  ok('MOD08 a logo without a photo is refused; the display falls back to the photo', e.offerLogoToCard({ display: 'x' }) === false && e.offerLogoToCard({ photo: 'p' }) === true && store.handle('mod06').get('logo').display === 'p');
  store.clear('logo');
  ok('MOD08 Export still has no standing read of the contact through its handle', (() => { try { store.handle('mod08').get('contact'); return false; } catch (err) { return err.message.startsWith('VAULT_DENIED'); } })());
  // The pop-up's choices: themed, square, no frame, no logo by default; anything unknown falls back
  ok('MOD08 QR pop-up defaults: Themed, square dots, no frame, no logo, not on the card', JSON.stringify(defaultChoices()) === '{"colour":"themed","dots":"square","eyes":"square","dotSize":1,"frame":"none","printCm":3.5,"logo":"none","useOnCard":false}');
  ok('MOD08 QR pop-up: every frame and dot style MOD07 draws is offered', QR_FRAMES.join() === 'none,square,rounded,circle,stripes,checkers,polka' && QR_DOTS.join() === 'square,rounded,round,diamond,bars' && QR_FRAMES.join() === MOD07_FRAMES.join() && QR_DOTS.join() === MOD07_DOTS.join());
  ok('MOD08 QR pop-up: every corner style, dot size and colour pair MOD07 draws is offered, with the same names',
    QR_EYES.join() === M7.QR_EYES.join() && QR_DOT_SIZES.join() === M7.QR_DOT_SIZES.join()
    && Object.keys(QR_PAIR_NAMES).join() === Object.keys(M7.QR_PAIRS).join() && Object.entries(QR_PAIR_NAMES).every(([id, name]) => M7.QR_PAIRS[id].name === name)
    && Object.keys(QR_PAIR_NAMES).every(id => QR_COLOURS.includes(id)));
  ok('MOD08 QR pop-up: a pair choice reaches MOD07 as a pair (not a theme or ink), with the shape and sizes',
    JSON.stringify(renderOptions({ ...defaultChoices(), colour: 'mint-plum', dots: 'bars', eyes: 'circle', dotSize: 0.9 })) === '{"themed":false,"ink":null,"pair":"mint-plum","dots":"bars","eyes":"circle","dotSize":0.9,"frame":"none"}'
    && renderOptions(defaultChoices()).themed === true && renderOptions({ ...defaultChoices(), colour: 'navy' }).ink === '#1e3a8a');
  {
    const html = (await import('node:fs')).readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const optionsOf = (id) => { const m = html.match(new RegExp(`<select id="${id}"[\\s\\S]*?</select>`)); return m ? [...m[0].matchAll(/<option value="([^"]+)"(?: data-hint="([^"]*)")?/g)].map(x => ({ value: x[1], hint: x[2] || '' })) : []; };
    const values = (id) => optionsOf(id).map(o => o.value).join();
    ok('MOD08 Export QR drop-downs offer exactly the lists (colours, dots, corners, dot size, frame, print size)',
      values('qrColourSelect').split(',').sort().join() === [...QR_COLOURS].sort().join() && values('qrDotsSelect') === QR_DOTS.join() && values('qrEyesSelect') === QR_EYES.join()
      && values('qrDotSizeSelect') === QR_DOT_SIZES.join() && values('qrFrameSelect') === QR_FRAMES.join() && values('qrPrintSizeSelect') === QR_PRINT_CM.join(), values('qrColourSelect'));
    const hints = optionsOf('qrColourSelect').filter(o => QR_PAIR_NAMES[o.value]);
    ok('MOD08 each colour pair\'s "Contrast N to 1" line matches what MOD07 measures', hints.length === 10 && hints.every(o => o.hint === `Contrast ${Math.round(M7.pairPalette(o.value).ratio)} to 1`), JSON.stringify(hints.map(o => [o.value, o.hint, M7.pairPalette(o.value).ratio.toFixed(2)])));
  }
  ok('MOD08 print sizes 2.5, 3.5 and 5 cm; an unknown size or dot size falls back', QR_PRINT_CM.join() === '2.5,3.5,5' && cleanChoices({ printCm: 9, dotSize: 0.5 }).printCm === 3.5 && cleanChoices({ dotSize: '0.8' }).dotSize === 0.8);
  const { readyLights, readyLightsText } = await import(`${R}/modules/mod08-egress/airlockTouches.js`);
  ok('MOD08 runway lights: none for an empty card, then a name, a way to reach them and a scannable code', readyLights({}, false).join() === 'false,false,false' && readyLights({ organization: 'B' }, true).join() === 'true,false,true' && readyLights({ firstName: ' ', emails: [{ value: 'a@b.c' }] }, false).join() === 'false,true,false');
  ok('MOD08 runway lights read the same in words', readyLightsText([false, false, false]) === 'Lit: none yet.' && readyLightsText([true, true, true]) === 'Lit: a name, a way to reach them, a scannable QR code.' && readyLightsText([true, false, true]) === 'Lit: a name, a scannable QR code.');
  ok('MOD08 QR pop-up: unknown choices fall back to the defaults, known ones stay', JSON.stringify(cleanChoices({ colour: 'neon', dots: 'round', frame: 'circle', logo: 'upload', useOnCard: 'yes' })) === '{"colour":"themed","dots":"round","eyes":"square","dotSize":1,"printCm":3.5,"frame":"circle","logo":"upload","useOnCard":false}');
  ok('MOD08 QR pop-up note: a code that does not fit, a theme that is not scannable, or nothing to say', /Too much contact data/.test(previewNote({ ok: false, themed: false }, defaultChoices()))
    && /Black & White is used/.test(previewNote({ ok: true, themed: false }, defaultChoices())) && previewNote({ ok: true, themed: true }, defaultChoices()) === '' && previewNote({ ok: true, themed: false }, { ...defaultChoices(), colour: 'bw' }) === '');
}

// MOD08 Export, video review 2026-10-17 (#76, #77, #98, Commandment 6): folded .vcf files, the share sheet, the readable summary, signal-only audit events
{
  const { EgressController, withoutPhoto } = await import(`${R}/modules/mod08-egress/egressController.js`);
  const { foldVCardLines, VCARD_LINE_OCTETS } = await import(`${R}/share/vcardFormatter.js`);
  const octets = (l) => new TextEncoder().encode(l).length;
  const unfold = (t) => t.replace(/\r\n[ \t]/g, '');
  ok('vCard folding: short lines stay as they are and the file ends with CRLF', foldVCardLines('BEGIN:VCARD\r\nFN:A\r\nEND:VCARD') === 'BEGIN:VCARD\r\nFN:A\r\nEND:VCARD\r\n');
  const photo = share.formatVCard({ firstName: 'A', lastName: 'B', avatarBase64: `data:image/jpeg;base64,/9j/${'Q'.repeat(5000)}` });
  const folded = foldVCardLines(photo);
  ok('vCard folding: no line is longer than 75 octets (RFC 2425 §5.8.1), continuations start with a space', folded.split('\r\n').every(l => octets(l) <= VCARD_LINE_OCTETS) && folded.split('\r\n').filter(l => l.startsWith(' ')).length > 60, String(Math.max(...folded.split('\r\n').map(octets))));
  ok('vCard folding: unfolding gives back the vCard exactly', unfold(folded) === `${photo}\r\n`);
  const accents = foldVCardLines(`NOTE:${'é'.repeat(100)}`);
  ok('vCard folding never splits a UTF-8 character', accents.split('\r\n').every(l => octets(l) <= VCARD_LINE_OCTETS && !l.includes('�')) && unfold(accents) === `NOTE:${'é'.repeat(100)}\r\n`);
  ok('vCard folding: folding twice changes nothing', foldVCardLines(folded) === folded);
  ok('the QR text (formatVCard) stays unfolded', !share.formatVCard({ firstName: 'A', lastName: 'B', notes: 'x'.repeat(200) }).includes('\r\n '));

  const contact = { firstName: 'Dana', lastName: 'Quill', jobTitle: 'Owner & General Manager', organization: 'PeakLogicIT',
    phones: [{ type: 'work', value: '+1 (616) 555-0140' }, { type: 'mobile', value: '+1 (616) 555-0143' }, { type: 'workFax', value: '555' }],
    emails: [{ type: 'work', value: 'dquill@PeakLogicIT.com' }], websites: [{ type: 'work', value: 'PeakLogicIT.com/KalamazooMI' }, { type: 'linkedin', value: 'linkedin.com/in/dq' }],
    addressType: 'work', street: '1200 Maplebridge Road', unitType: 'Suite', unitNumber: '405', city: 'Portage', state: 'MI', zip: '49024', country: 'United States' };
  const e = new EgressController();
  e.setPayload(share.formatVCard(contact), contact, { hasDetails: true, qrReal: true });
  ok('MOD08 the payload is the folded vCard', e.currentVCard === foldVCardLines(share.formatVCard(contact)) && e.currentVCard.endsWith('END:VCARD\r\n'));
  ok('MOD08 summary: name, title and company on their own lines, labelled details, two spaces after each colon (#98)', e.contactSummary() === [
    'Dana Quill', 'Owner & General Manager', 'PeakLogicIT', 'Work phone:  +1 (616) 555-0140', 'Mobile phone:  +1 (616) 555-0143', 'Work fax:  555',
    'Work email:  dquill@PeakLogicIT.com', 'Work website:  PeakLogicIT.com/KalamazooMI', 'LinkedIn:  linkedin.com/in/dq',
    'Work address:  1200 Maplebridge Road, Suite 405, Portage, MI 49024, United States'].join('\n'), JSON.stringify(e.contactSummary()));
  const withLogo = new EgressController();
  withLogo.setPayload(share.formatVCard({ ...contact, avatarBase64: `data:image/jpeg;base64,/9j/${'Q'.repeat(10000)}` }), contact, { hasDetails: true, qrReal: true });
  const mailBody = decodeURIComponent(withLogo.mailtoUrl().split('&body=')[1]);
  ok('MOD08 email: the .vcf keeps the logo, the email body leaves the PHOTO out and stays short (Android drops long mailto: links)',
    withLogo.currentVCard.includes('PHOTO') && !mailBody.includes('PHOTO') && !mailBody.includes('QQQQ') && mailBody.includes('BEGIN:VCARD') && mailBody.includes('END:VCARD')
      && mailBody.includes('TEL;TYPE=WORK') && withLogo.mailtoUrl().length < 2000, String(withLogo.mailtoUrl().length));
  ok('MOD08 email: without a logo the vCard text is unchanged', withoutPhoto(e.currentVCard) === e.currentVCard);
  const homeOnly = new EgressController();
  homeOnly.setPayload('BEGIN:VCARD', { firstName: 'Kai', addressType: 'other', city: 'Boise', websites: [{ type: 'other', value: 'kai.dev' }] }, { hasDetails: true });
  ok('MOD08 summary: an "Other" website and address read "Website" and "Address"', homeOnly.contactSummary() === 'Kai\nWebsite:  kai.dev\nAddress:  Boise', JSON.stringify(homeOnly.contactSummary()));
  const countryOnly = new EgressController();
  countryOnly.setPayload('BEGIN:VCARD', { firstName: 'Kai', addressType: 'work', country: 'United States', phones: [{ type: 'work', value: '555-0100' }] }, { hasDetails: true });
  ok('MOD08 summary: a country alone writes no address line (Play 562 phone test: "Work address:  United States")', countryOnly.contactSummary() === 'Kai\nWork phone:  555-0100', JSON.stringify(countryOnly.contactSummary()));
  const cityOnly = new EgressController();
  cityOnly.setPayload('BEGIN:VCARD', { firstName: 'Kai', addressType: 'work', city: 'Boise', country: 'United States' }, { hasDetails: true });
  ok('MOD08 summary: a city with the country still writes the address', cityOnly.contactSummary() === 'Kai\nWork address:  Boise, United States', JSON.stringify(cityOnly.contactSummary()));

  // Save .vcf in the Android app (raven575's phone run, 2026-11-14: "saved", but no contact): the WebView cannot download,
  // so the card goes to the phone's Contacts app through MainActivity.kt's "vcgeAndroid"
  {
    const handed = [];
    const androidEvents = [];
    const offA = share.globalEventBus.subscribe(share.Events.EXPORT_DISPATCHED, (d) => androidEvents.push(d));
    globalThis.vcgeAndroid = { addContact: (vcard, name) => { handed.push({ vcard, name }); return true; } };
    const opened = e.downloadVcf();
    ok('MOD08 Android app: Save .vcf hands the folded vCard and "Dana Quill.vcf" to Contacts, and says so', opened === 'contacts' && handed.length === 1
      && handed[0].vcard === e.currentVCard && handed[0].name === 'Dana Quill.vcf', JSON.stringify({ opened, n: handed.length, name: handed[0] && handed[0].name }));
    globalThis.vcgeAndroid = { addContact: () => false };
    ok('MOD08 Android app: when no app opens a contact card, Save .vcf says it failed (no false "Saved")', e.downloadVcf() === 'failed');
    ok('MOD08 Android app: the audit event names the action and whether Contacts opened, never the contact',
      androidEvents.map(d => `${d.method}:${d.opened}`).join() === 'android_contact:true,android_contact:false' && !JSON.stringify(androidEvents).includes('Dana'), JSON.stringify(androidEvents));
    delete globalThis.vcgeAndroid;
    offA();
    ok('MOD08 Android app: an empty card hands nothing over', new EgressController().downloadVcf() === false && handed.length === 1);
  }

  // raven575's second phone run (2026-11-14 22:2x UTC): Email and Text message replaced the app with "Webpage not
  // available" (mailto:/sms: in the WebView), Share said "not available", Save QR image saved nothing. The bridge does them.
  {
    const calls = [];
    let answer = true;
    const androidEvents = [];
    const offA = share.globalEventBus.subscribe(share.Events.EXPORT_DISPATCHED, (d) => androidEvents.push(d));
    globalThis.vcgeAndroid = {
      shareContact: (vcard, name, title) => { calls.push({ m: 'share', vcard, name, title }); return answer; },
      email: (subject, body) => { calls.push({ m: 'email', subject, body }); return answer; },
      sms: (body) => { calls.push({ m: 'sms', body }); return answer; },
      savePng: (b64, name) => { calls.push({ m: 'png', b64, name }); return answer; }
    };
    let navigated = 0;
    const realNavigate = e.navigate;
    e.navigate = () => { navigated++; };
    const shared = await e.triggerQuickShare();
    ok('MOD08 Android app: Share hands the folded vCard as "Dana Quill.vcf" to the share menu', shared.success && shared.method === 'android_file'
      && calls[0].m === 'share' && calls[0].vcard === e.currentVCard && calls[0].name === 'Dana Quill.vcf' && calls[0].title === 'Contact: Dana Quill', JSON.stringify(shared));
    const mailed = await e.triggerEmailShare();
    ok('MOD08 Android app: Email opens the mail app with the subject and the mailto body (no PHOTO), never a mailto: page', mailed.success && calls[1].m === 'email'
      && calls[1].subject === 'Contact: Dana Quill' && calls[1].body === e.emailParts().body && calls[1].body.includes('BEGIN:VCARD') && !/^PHOTO/m.test(calls[1].body)
      && decodeURIComponent(e.mailtoUrl().split('body=')[1]) === calls[1].body && navigated === 0);
    const texted = await e.triggerSmsShare();
    ok('MOD08 Android app: Text message opens the messaging app with the readable summary, never an sms: page', texted.success && calls[2].m === 'sms'
      && calls[2].body === e.contactSummary() && navigated === 0);
    const canvas = { toDataURL: () => 'data:image/png;base64,iVBORw0KGgo=' };
    const png = e.exportQRPNG(canvas, { real: true });
    ok('MOD08 Android app: Save QR image hands the PNG bytes (base64, no data: prefix) and "Dana Quill QR.png" to Downloads', png.success
      && calls[3].m === 'png' && calls[3].b64 === 'iVBORw0KGgo=' && calls[3].name === 'Dana Quill QR.png', JSON.stringify(png));
    answer = false;
    const failed = [await e.triggerQuickShare(), await e.triggerEmailShare(), await e.triggerSmsShare(), e.exportQRPNG(canvas, { real: true })];
    ok('MOD08 Android app: when no app takes it (or the save fails) each one says so, never a false success',
      failed.map(r => `${r.success}:${r.reason}`).join() === 'false:share_failed,false:no_app,false:no_app,false:save_failed', JSON.stringify(failed));
    ok('MOD08 Android app: the audit events say what was done and whether it worked, never the contact',
      androidEvents.map(d => `${d.method}:${d.opened ?? d.saved}`).join() === 'android_share:true,email:true,sms:true,android_png:true,android_share:false,email:false,sms:false,android_png:false'
      && !JSON.stringify(androidEvents).includes('Dana'), JSON.stringify(androidEvents));
    const qrOnlyNoCode = await e.triggerPhysicalPrint({ content: 'qr', qrCanvas: null });
    ok('MOD08 print: QR only with no code that fits is refused (never an empty page)', qrOnlyNoCode.success === false && qrOnlyNoCode.reason === 'qr_too_large', JSON.stringify(qrOnlyNoCode));
    e.navigate = realNavigate;
    delete globalThis.vcgeAndroid;
    offA();
  }

  // raven575's phone run (2026-11-16, item 14): Email and Text offer "attach the .vcf file" or "inline text"
  {
    const calls = [];
    let answer = true;
    globalThis.vcgeAndroid = {
      email: (subject, body) => { calls.push({ m: 'email', subject, body }); return answer; },
      sms: (body) => { calls.push({ m: 'sms', body }); return answer; },
      emailFile: (vcard, name, subject, body) => { calls.push({ m: 'emailFile', vcard, name, subject, body }); return answer; },
      smsFile: (vcard, name, body) => { calls.push({ m: 'smsFile', vcard, name, body }); return answer; }
    };
    const realNavigate = e.navigate;
    let navigated = 0;
    e.navigate = () => { navigated++; };
    ok('MOD08 attach: the Android app can always attach the .vcf', e.canAttachFile() === true);
    const mailFile = await e.triggerEmailShare({ attach: true });
    ok('MOD08 attach: Email with the file hands the folded vCard as "Dana Quill.vcf", the subject and the readable details (not the raw vCard) to a mail app', mailFile.method === 'android_email_file'
      && calls[0].m === 'emailFile' && calls[0].vcard === e.currentVCard && calls[0].name === 'Dana Quill.vcf' && calls[0].subject === 'Contact: Dana Quill' && calls[0].body === e.contactSummary() && !calls[0].body.includes('BEGIN:VCARD'), JSON.stringify(mailFile));
    const textFile = await e.triggerSmsShare({ attach: true });
    ok('MOD08 attach: Text with the file hands the .vcf and the readable details to the messaging app', textFile.method === 'android_sms_file'
      && calls[1].m === 'smsFile' && calls[1].vcard === e.currentVCard && calls[1].name === 'Dana Quill.vcf' && calls[1].body === e.contactSummary(), JSON.stringify(textFile));
    const mailText = await e.triggerEmailShare({ attach: false }), textText = await e.triggerSmsShare();
    ok('MOD08 inline text: Email and Text without the file still send the details in the message (no file handed over)', mailText.method === 'android_email' && textText.method === 'android_sms'
      && calls[2].m === 'email' && calls[3].m === 'sms' && navigated === 0);
    answer = false;
    const none = [await e.triggerEmailShare({ attach: true }), await e.triggerSmsShare({ attach: true })];
    ok('MOD08 attach: when no app takes the file, each says so', none.map(r => `${r.success}:${r.reason}`).join() === 'false:no_app,false:no_app', JSON.stringify(none));
    delete globalThis.vcgeAndroid;
    // A browser: the file goes through the share sheet where it can (iPhone); where it cannot (Android Chrome) nothing opens
    const realNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const sent = [];
    Object.defineProperty(globalThis, 'navigator', { value: { share: async (d) => { sent.push(d); }, canShare: () => true }, configurable: true, writable: true });
    const iosMail = await e.triggerEmailShare({ attach: true }), iosText = await e.triggerSmsShare({ attach: true });
    ok('MOD08 attach (iPhone): Email and Text share the .vcf with the readable details through the share sheet', e.canAttachFile() && iosMail.method === 'attachment' && iosText.method === 'attachment'
      && sent.length === 2 && sent.every(d => d.files.length === 1 && d.files[0].name === 'Dana Quill.vcf' && d.text === e.contactSummary()), JSON.stringify(sent.map(d => d.files.length)));
    Object.defineProperty(globalThis, 'navigator', { value: { share: async (d) => { sent.push(d); }, canShare: () => false }, configurable: true, writable: true });
    const chrome = [await e.triggerEmailShare({ attach: true }), await e.triggerSmsShare({ attach: true })];
    ok('MOD08 attach (Android Chrome, no file sharing): refused with a reason, nothing shared or opened', !e.canAttachFile() && chrome.every(r => r.success === false && r.reason === 'no_attach') && sent.length === 2 && navigated === 0, JSON.stringify(chrome));
    if (realNav) Object.defineProperty(globalThis, 'navigator', realNav); else delete globalThis.navigator;
    e.navigate = realNavigate;
  }

  // The share sheet and the audit events, with a stand-in navigator
  const realNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const setNavigator = (nav) => Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true, writable: true });
  const events = [];
  const off = share.globalEventBus.subscribe(share.Events.EXPORT_DISPATCHED, (d) => events.push(d));
  const shared = [];
  setNavigator({ share: async (data) => { shared.push(data); }, canShare: () => true, clipboard: { writeText: async () => {} } });
  const fileShare = await e.triggerQuickShare();
  ok('MOD08 file share (iOS): the .vcf goes alone, no text that arrives as a stray ".txt" file (#77)', fileShare.method === 'native_file' && shared[0].files.length === 1 && shared[0].files[0].name === 'Dana Quill.vcf' && !('text' in shared[0]), JSON.stringify(Object.keys(shared[0])));
  ok('MOD08 the shared .vcf holds the folded vCard', await shared[0].files[0].text() === e.currentVCard);
  setNavigator({ share: async (data) => { shared.push(data); }, canShare: () => false, clipboard: { writeText: async () => {} } });
  const textShare = await e.triggerQuickShare();
  ok('MOD08 no file sharing (Android Chrome): the readable summary goes as text, never the raw vCard (#76)', textShare.method === 'native_text' && shared[1].text === e.contactSummary() && !shared[1].text.includes('BEGIN:VCARD') && shared[1].title === 'Contact: Dana Quill', JSON.stringify(shared[1]).slice(0, 120));
  await e.copyVCard();
  e.navigate = () => {};
  await e.triggerSmsShare();
  await e.triggerEmailShare();
  if (realNavigator) Object.defineProperty(globalThis, 'navigator', realNavigator); else delete globalThis.navigator;
  off();
  const methods = events.map(d => d.method).join();
  const leaks = ['Dana', 'Quill', 'PeakLogic', '616', 'dquill', 'Maplebridge', '.vcf', '.png'];
  const { printPageHeight, PRINT_PAGE_IN } = await import(`${R}/modules/mod08-egress/egressController.js`);
  ok('MOD08 print page: 3.5 in for a sheet that fits, taller (rounded up to 0.01 in) for a card that grows', PRINT_PAGE_IN.height === 3.5 && printPageHeight(278) === 3.5 && printPageHeight(0) === 3.5
    && printPageHeight(450) === 5.29 && printPageHeight(451) === 5.3, [printPageHeight(278), printPageHeight(450), printPageHeight(451)].join());
  const { printPageWidth, PRINT_QR_CM } = await import(`${R}/modules/mod08-egress/egressController.js`);
  ok('MOD08 print page: 6 in wide for a 2.5 or 3.5 cm QR (the default), wider (6.37 in) for a 5 cm QR', PRINT_QR_CM === 3.5 && printPageWidth() === 6 && printPageWidth(2.5) === 6 && printPageWidth(3.5) === 6 && printPageWidth(5) === 6.37, [printPageWidth(2.5), printPageWidth(5)].join());
  // raven575 2026-11-10: a PDF with the card and a blank square where the QR goes. The print dialog waits for the pictures.
  const { picturesReady } = await import(`${R}/modules/mod08-egress/egressController.js`);
  const decodedLater = (ms) => { const img = { complete: false, naturalWidth: 0, decode: () => new Promise(done => setTimeout(() => { img.complete = true; img.naturalWidth = 600; done(); }, ms)) }; return img; };
  const sheetOf = (...imgs) => ({ querySelectorAll: (sel) => (sel === 'img' ? imgs : []) });
  const slow = decodedLater(30);
  await picturesReady(sheetOf({ complete: true, naturalWidth: 600 }, slow), 1000);
  ok('MOD08 print: picturesReady waits until a QR picture still decoding is ready', slow.complete && slow.naturalWidth === 600);
  const broken = { complete: false, naturalWidth: 0, decode: () => Promise.reject(new Error('EncodingError')) };
  const stuck = { complete: false, naturalWidth: 0, decode: () => new Promise(() => {}) };
  const t0 = Date.now();
  const settled = await picturesReady(sheetOf(broken, stuck), 50).then(() => 'resolved', () => 'rejected');
  ok('MOD08 print: a picture that fails or never loads does not stop printing (resolves after the wait, never rejects)', settled === 'resolved' && Date.now() - t0 < 1000, settled);
  ok('MOD08 print: no sheet or no pictures resolves at once', (await picturesReady(null).then(() => true)) && (await picturesReady(sheetOf()).then(() => true)));
  ok('MOD08 audit events name what happened: share_file, share_text, clipboard, sms, email', methods === 'share_file,share_text,clipboard,sms,email', methods);
  ok('MOD08 audit events carry signals only: no file name, name, number or address (Commandment 6)', events.every(d => Object.keys(d).every(k => ['module', 'method', 'timestamp', 'themed'].includes(k)))
    // the timestamp is left out of the search: its digits are never contact data, and "269" turned up in one now and then
    && !leaks.some(w => JSON.stringify(events.map(({ timestamp, ...signal }) => signal)).includes(w)), JSON.stringify(events));
}

{
  // README front door (MKTG-0015): plain claims only, and a feedback route to GitHub Issues
  const fsR = await import('node:fs');
  const readme = fsR.readFileSync(`${R}/../README.md`, 'utf8');
  const overclaims = ['zero-trust', 'high-security', 'audited egress', 'TTL zero-fill', 'local contact management'];
  ok('README makes no claims beyond what the app does (no outside audit)', !overclaims.some(w => readme.toLowerCase().includes(w.toLowerCase())), overclaims.filter(w => readme.toLowerCase().includes(w.toLowerCase())).join());
  ok('README keeps the tagline and credits Claude and Gemini', readme.includes('Scan a card once. Keep the person for good.') && readme.includes('Team vCGE (Claude)') && readme.includes('Gemini'));
  const forms = ['bug-report.yml', 'feedback.yml'].map(f => fsR.readFileSync(`${R}/../.github/ISSUE_TEMPLATE/${f}`, 'utf8'));
  ok('README links feedback to GitHub Issues, and every issue form warns against real card photos or contact data', /\]\(https:\/\/github\.com\/real-raven575\/vCGE-Master\/issues\/new\/choose\)/.test(readme) && forms.every(f => /never (attach|include) a real business card photo/.test(f)));
}

{
  // Printed QR code on a card (accuracy round 1, raven575's yes 2026-11-10): its vCard, MECARD or web address is exact
  // data, so it fills its fields first and the reader's lines for the same fields are set to Ignore. Made-up data only.
  const qr = await import(`${R}/modules/mod07-qr/qrReader.js`);
  const vcard = 'BEGIN:VCARD\r\nVERSION:3.0\r\nN:Rivera;Jane;Q;Dr.;\r\nFN:Dr. Jane Q Rivera\r\nORG:Northwind Studio\\, LLC;Design\r\nTITLE:Studio Manager\r\n'
    + 'TEL;TYPE=WORK,VOICE:+1 206 555 0142\r\nTEL;TYPE=CELL:206.555.0199\r\nitem1.EMAIL;TYPE=INTERNET:jane@northwind.example\r\nURL:https://northwind.example/jane\r\n'
    + 'ADR;TYPE=WORK:;;1200 Maplebridge Rd\\, Ste 3;Seattle;WA;98101;USA\r\nNOTE:a long note that is fol\r\n ded here\r\nEND:VCARD';
  const c = qr.parseQrPayload(vcard);
  ok('QR read: a vCard gives name, company (escaped comma kept), title, typed phones, email, web and address',
    c && c.name === 'Dr. Jane Q Rivera' && c.organization === 'Northwind Studio, LLC' && c.jobTitle === 'Studio Manager'
    && JSON.stringify(c.phones) === JSON.stringify([{ role: 'phoneWork', value: '+1 206 555 0142' }, { role: 'phoneMobile', value: '206.555.0199' }])
    && c.emails.join() === 'jane@northwind.example' && c.websites.join() === 'https://northwind.example/jane' && c.street === '1200 Maplebridge Rd, Ste 3' && c.cityStateZip === 'Seattle, WA 98101', JSON.stringify(c));
  const n = qr.parseQrPayload('BEGIN:VCARD\nVERSION:3.0\nN:Takahashi;Kai;;;\nTEL;TYPE=FAX:+44 20 7946 0958\nADR:;;12 Long Lane;London;;EC1A 9ZZ;United Kingdom\nEND:VCARD');
  ok('QR read: with no FN the name comes from N; a fax and an address outside the US/Canada are kept whole',
    n && n.name === 'Kai Takahashi' && n.phones[0].role === 'phoneFax' && n.address === '12 Long Lane, London, EC1A 9ZZ, United Kingdom' && !n.street, JSON.stringify(n));
  const m = qr.parseQrPayload('MECARD:N:Doe,Jane;TEL:6165550140;EMAIL:jane@example.com;URL:http://example.com;ORG:Acme\\; Co;;');
  ok('QR read: a MECARD gives name (last,first), phone, email, web and company', m && m.name === 'Jane Doe' && m.phones[0].value === '6165550140' && m.emails[0] === 'jane@example.com' && m.websites[0] === 'http://example.com' && m.organization === 'Acme; Co', JSON.stringify(m));
  ok('QR read: a bare web address is a website; plain text, wifi and empty codes give nothing',
    qr.parseQrPayload('https://example.com/jane').websites[0] === 'https://example.com/jane' && qr.parseQrPayload('www.example.com').websites.length === 1
    && qr.parseQrPayload('hello there') === null && qr.parseQrPayload('WIFI:S:x;T:WPA;P:y;;') === null && qr.parseQrPayload('') === null && qr.parseQrPayload('BEGIN:VCARD\nVERSION:3.0\nEND:VCARD') === null);
  const read = [
    { text: 'Jane Rivera', role: 'name' }, { text: 'Studio Manger', role: 'jobTitle' }, { text: 'T 206.555.0142', role: 'phoneWork' },
    { text: 'F 206.555.0100', role: 'phoneFax' }, { text: 'E: Jane@Northwind.example', role: 'email' }, { text: 'www.northwind.example/jane', role: 'website' },
    { text: '1200 Maplebridge Rd', role: 'street' }, { text: 'Seattle, WA 98101', role: 'cityStateZip' }, { text: 'Design that lasts', role: 'notes' }];
  const out = qr.withQrLines(read, c);
  const ignored = out.filter(l => l.role === 'ignore' && l.check === qr.QR_DUPLICATE_NOTE).map(l => l.text);
  ok('QR read: the code\'s lines come first with their roles set', out.slice(0, 3).map(l => l.role).join() === 'name,jobTitle,organization' && out[0].text === 'Dr. Jane Q Rivera' && out.filter(l => l.qr).length === 9, JSON.stringify(out.slice(0, 10)));
  ok('QR read: the reader\'s name, title, address and the same phone, email and web lines are set to Ignore with a note',
    JSON.stringify(ignored) === JSON.stringify(['Jane Rivera', 'Studio Manger', 'T 206.555.0142', 'E: Jane@Northwind.example', 'www.northwind.example/jane', '1200 Maplebridge Rd', 'Seattle, WA 98101']), JSON.stringify(ignored));
  ok('QR read: a second phone and a tagline the code lacks stay as read', out.some(l => l.text === 'F 206.555.0100' && l.role === 'phoneFax') && out.some(l => l.text === 'Design that lasts' && l.role === 'notes'));
  ok('QR read: no code, no change', qr.withQrLines(read, null) === read && qr.qrLines(null).length === 0);
  const fm = new (await import(`${R}/modules/mod05-form/formMapper.js`)).ContactFormMapper();
  const f = fm.buildFields(out).fields;
  ok('QR read + field mapping: the form gets the code\'s exact data plus the extra fax from the print',
    f.firstName === 'Jane' && f.lastName === 'Rivera' && f.organization === 'Northwind Studio, LLC' && f.jobTitle === 'Studio Manager' && f.city === 'Seattle' && f.state === 'WA' && f.zip === '98101'
    && f.emails.some(e => e.value === 'jane@northwind.example') && f.phones.length === 3 && f.phones.some(p => /fax/i.test(p.type)), JSON.stringify(f));
  ok('QR read: with no decoder, or nothing to read, the search quietly finds nothing', (await qr.readCardQr('data:image/png;base64,x', null)) === null && (await qr.readCardQr('', () => ({ data: 'x' }))) === null);
  const grown = qr.grownCorners([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], 0.2);
  ok('QR read: the cover over the code grows about its centre to take in the quiet zone', JSON.stringify(grown) === JSON.stringify([{ x: -1, y: -1 }, { x: 11, y: -1 }, { x: 11, y: 11 }, { x: -1, y: 11 }]), JSON.stringify(grown));
  ok('QR read: with no corners the photo goes to the reader unchanged', (await qr.withoutQr('data:image/png;base64,x', null)) === 'data:image/png;base64,x');
  const fsQ = await import('node:fs');
  const html = fsQ.readFileSync(`${R}/../index.html`, 'utf8');
  ok('QR read: the bundled jsQR loads from the app\'s own files, after the QR maker', /<script src="src\/vendor\/qrcode-generator\/qrcode\.js"><\/script>\s*<script src="src\/vendor\/jsqr\/jsQR\.js"><\/script>/.test(html) && fsQ.existsSync(`${R}/vendor/jsqr/jsQR.js`) && fsQ.existsSync(`${R}/vendor/jsqr/LICENSE`));
}

// Buttons that explain themselves (easy + premium step 5): every action button carries a line picture from the app's own
// Tabler sprite and a word (its spoken label); no emoji stands in for a picture, and every picture asked for is in the sprite.
{
  const fsB = await import('node:fs');
  const html = fsB.readFileSync(`${R}/../index.html`, 'utf8');
  const sprite = fsB.readFileSync(`${R}/vendor/icons/app/sprite.svg`, 'utf8');
  const have = new Set([...sprite.matchAll(/<symbol id="([^"]+)"/g)].map(m => m[1]));
  const used = [...new Set([...html.matchAll(/sprite\.svg#([\w-]+)/g)].map(m => m[1]))];
  ok('icons: every picture the page asks the sprite for is in it', used.length > 0 && used.every(n => have.has(n)), JSON.stringify(used.filter(n => !have.has(n))));
  const ACTIONS = ['captureBtn', 'runOcrBtn', 'retakePhotoBtn', 'snapCardBtn', 'typeItInBtn', 'applyOcrBtn', 'addPhoneBtn', 'addEmailBtn', 'addWebsiteBtn',
    'fieldsAddBtn', 'clearFormBtn', 'flipCardBtn', 'downloadVcfBtn', 'shareNativeBtn', 'exportQrBtn', 'printCardBtn', 'copyVcardBtn', 'readyToShareBtn',
    'welcomeTourBtn', 'welcomePinBtn', 'welcomeSampleBtn', 'reopenScanBtn', 'ocrBackBtn', 'exportQrSaveBtn', 'printThemedBtn', 'printBwBtn',
    'ocrTryAgainBtn', 'ocrFixByHandBtn', 'ocrAnotherPhotoBtn', 'thankYouStartOverBtn', 'lockVaultBtn', 'goFancyBtn', 'goPlainBtn'];
  const bad = ACTIONS.filter(id => {
    const m = new RegExp(`<button\\b[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)</button>`).exec(html);
    if (!m) return true;
    const word = m[1].split(/<[^>]*>/).join('').trim();   // the text between the tags (the icons carry none)
    const label = /aria-label="[^"]+"/.test(m[0]);
    return !/<svg\b/.test(m[1]) || !(word || label) || /[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}]/u.test(word);
  });
  ok('icons: every action button has a line picture and a spoken word, and no emoji in place of a picture', bad.length === 0, JSON.stringify(bad));
}

// Colour vision re-tint (easy + premium step 6): every go / stop colour is a step of the named set (colourSet.css), so a
// colour-vision choice swaps it whole; in each choice go and stop stay far apart for that person (Machado et al. 2009
// simulation, full strength, CIE76 distance); and nothing lays a filter over the page (the photo and card stay true).
{
  const fsC = await import('node:fs');
  const css = fsC.readdirSync(`${R}/modules`).flatMap(d => fsC.readdirSync(`${R}/modules/${d}`).filter(f => f.endsWith('.css')).map(f => `${R}/modules/${d}/${f}`));
  const GOSTOP = /#(16a34a|15803d|22c55e|4ade80|bbf7d0|86efac|14532d|052e16|dcfce7|dc2626|b91c1c|ef4444|fca5a5|fecaca|991b1b|fee2e2)\b/i;
  const stray = [];
  for (const f of css.filter(f => !f.endsWith('colourSet.css'))) {
    fsC.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      const bare = line.replace(/var\(--[\w-]+,\s*#[0-9a-f]{3,8}\)/gi, '');   // a fallback inside var() is fine
      if (GOSTOP.test(bare)) stray.push(`${f.split('/modules/')[1]}:${i + 1}`);
    });
  }
  ok('colour set: every go and stop colour in the app\'s styles is a step of the named set, none a hex of its own', stray.length === 0, JSON.stringify(stray.slice(0, 8)));
  const set = fsC.readFileSync(`${R}/modules/mod01-shell/colourSet.css`, 'utf8');
  const block = sel => { const i = set.indexOf(sel); const b = set.slice(i, set.indexOf('}', i)); return n => (new RegExp(`--${n}:\\s*(#[0-9a-f]{6})`, 'i').exec(b) || [])[1]; };
  const M = { protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
    deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
    tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]] };
  const lin = c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4, gam = c => c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  const lab = (hex, m) => { let c = [0, 2, 4].map(k => parseInt(hex.slice(1 + k, 3 + k), 16) / 255);
    if (m) { const l = c.map(lin); c = m.map(r => gam(Math.min(1, Math.max(0, r[0] * l[0] + r[1] * l[1] + r[2] * l[2])))); }
    const [r, g, b] = c.map(lin), f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
    const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)]; };
  const dE = (a, b, m) => { const A = lab(a, m), B = lab(b, m); return Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]); };
  const typical = block(':root'), rg = block('html:is([data-cvd="protan"]'), tri = block('html[data-cvd="tritan"]');
  const gap = { typicalSeenDeutan: dE(typical('good-600'), typical('stop-600'), M.deutan), protan: dE(rg('good-600'), rg('stop-600'), M.protan),
    deutan: dE(rg('good-600'), rg('stop-600'), M.deutan), tritan: dE(tri('good-600'), tri('stop-600'), M.tritan) };
  ok('colour set: in each colour-vision choice go and stop stay far apart for that person (simulated), farther than red and green do for green-weak eyes',
    gap.protan >= 40 && gap.deutan >= 40 && gap.tritan >= 40 && [gap.protan, gap.deutan].every(g => g > gap.typicalSeenDeutan), JSON.stringify(gap));
  const filtered = css.filter(f => /data-cvd[^{]*\{[^}]*filter\s*:/.test(fsC.readFileSync(f, 'utf8')));
  ok('colour set: no colour-vision choice lays a filter over the page', filtered.length === 0, JSON.stringify(filtered));
}

// MOD04 logo guess (raven575, 2026-11-16): the finder moved from the lab's logo bench, on drawn cards (no photos)
{
  const { backgroundOf, contactTextBoxes, findLogoCandidates, overlap, scoreBlob } = await import(`${R}/modules/mod04-ocr/logoFinder.js`);
  const { cutBox, LOGO_GUESS_MIN_SCORE } = await import(`${R}/modules/mod04-ocr/logoGuess.js`);
  const { readerScale } = await import(`${R}/modules/mod04-ocr/ocrWorker.js`);
  const card = (w, h, paint, back = [255, 255, 255]) => {
    const px = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) { px.set(back, i * 4); px[i * 4 + 3] = 255; }
    paint((x, y, c) => { if (x >= 0 && y >= 0 && x < w && y < h) px.set(c, (y * w + x) * 4); });
    return px;
  };
  const disc = (set, cx, cy, r, c) => { for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) set(x, y, c); };
  const rect = (set, x0, y0, w, h, c) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) set(x, y, c); };
  const textRow = (set, x0, y0, letters) => { for (let i = 0; i < letters; i++) rect(set, x0 + i * 10, y0, 7, 12, [20, 20, 20]); };
  const W = 600, H = 340;
  const drawn = card(W, H, set => { disc(set, 85, 75, 45, [200, 30, 40]); textRow(set, 300, 60, 20); textRow(set, 300, 90, 14);
    textRow(set, 60, 220, 22); textRow(set, 60, 250, 25); textRow(set, 60, 280, 18); });
  ok('logo finder: the card colour is its most common colour', backgroundOf(drawn, W, H).join() === '255,255,255' && backgroundOf(card(50, 30, () => {}, [10, 40, 90]), 50, 30).join() === '10,40,90');
  const red = findLogoCandidates(drawn, W, H);
  ok('logo finder: a red round logo is the first pick, in colour, and scores above the guess line', red.length >= 2 && overlap(red[0], { x: 39, y: 29, w: 93, h: 93 }) > 0.8
    && red[0].reasons.includes('in colour') && red[0].score > red[1].score && red[0].score >= LOGO_GUESS_MIN_SCORE, JSON.stringify(red[0]));
  const black = card(W, H, set => { rect(set, 40, 30, 70, 70, [15, 15, 15]); rect(set, 60, 50, 30, 30, [255, 255, 255]); textRow(set, 300, 60, 20); textRow(set, 60, 220, 22); textRow(set, 60, 250, 25); });
  const lines = [{ text: 'Sam Sample', confidence: 90, bbox: { x0: 300, y0: 60, x1: 500, y1: 72 } }, { text: '+1 (555) 555-0100', confidence: 91, bbox: { x0: 60, y0: 220, x1: 280, y1: 232 } },
    { text: 'sam@example.com', confidence: 88, bbox: { x0: 60, y0: 250, x1: 310, y1: 262 } }];
  const blackPick = findLogoCandidates(black, W, H, { textBoxes: contactTextBoxes(lines) });
  ok('logo finder: a black logo is the only pick once the reader blanks the contact lines', blackPick.length === 1 && overlap(blackPick[0], { x: 40, y: 30, w: 70, h: 70 }) > 0.8, JSON.stringify(blackPick));
  const big = [{ text: 'ACME', confidence: 95, bbox: { x0: 0, y0: 0, x1: 200, y1: 60 } }, { text: 'Sam Sample', confidence: 92, bbox: { x0: 0, y0: 80, x1: 150, y1: 92 } },
    { text: 'x7Qz', confidence: 30, bbox: { x0: 0, y0: 100, x1: 60, y1: 112 } }, { text: 'sam@example.com', confidence: 90, bbox: { x0: 0, y0: 120, x1: 200, y1: 132 } }];
  ok('logo finder: big type (a wordmark) and unsure lines stay possible logos; boxes scale to the finder\'s pixels',
    contactTextBoxes(big).map(b => b.text).join() === 'Sam Sample,sam@example.com' && JSON.stringify(contactTextBoxes(big, 0.5)[0]) === JSON.stringify({ x: 0, y: 40, w: 75, h: 6, text: 'Sam Sample' }) && contactTextBoxes([]).length === 0);
  const ruled = card(W, H, set => { rect(set, 0, 0, W, 6, [30, 60, 160]); rect(set, 0, H - 6, W, 6, [30, 60, 160]); rect(set, 40, 170, 520, 3, [200, 30, 40]); disc(set, 300, 80, 40, [20, 120, 60]); });
  const rulePick = findLogoCandidates(ruled, W, H);
  ok('logo finder: a rule or a coloured frame is not the logo', overlap(rulePick[0], { x: 260, y: 40, w: 81, h: 81 }) > 0.7
    && scoreBlob({ x: 40, y: 170, w: 520, h: 3, ink: 1560, saturation: 0.8 }, W, H, 12).reasons.includes('a thin line, probably a rule or border'), JSON.stringify(rulePick[0]));
  const textOnly = card(W, H, set => { textRow(set, 60, 60, 20); textRow(set, 60, 90, 14); textRow(set, 60, 220, 22); textRow(set, 60, 250, 25); });
  const textLines = [60, 90, 220, 250].map((y, i) => ({ text: ['Sam Sample', 'Owner', '+1 (555) 555-0100', 'sam@example.com'][i], confidence: 90, bbox: { x0: 60, y0: y, x1: 60 + [200, 140, 220, 250][i], y1: y + 12 } }));
  const tp = findLogoCandidates(textOnly, W, H, { textBoxes: contactTextBoxes(textLines) });
  ok('logo guess: a card with only text offers no logo (nothing left, or nothing over the guess line)', !tp.length || tp[0].score < LOGO_GUESS_MIN_SCORE, JSON.stringify(tp[0] || null));
  ok('logo finder: an empty card has no candidates', findLogoCandidates(card(200, 120, () => {}), 200, 120).length === 0);
  const cut = cutBox({ x: 39, y: 29, w: 93, h: 93 }, 0.5, 1200, 680), edge = cutBox({ x: 0, y: 0, w: 50, h: 40 }, 0.5, 1200, 680);
  ok('logo guess: the cut-out is the pick in photo pixels with a little card around it, kept on the photo',
    cut.x < 78 && cut.y < 58 && cut.x + cut.w > 264 && cut.y + cut.h > 244 && cut.w < 220 && edge.x === 0 && edge.y === 0 && edge.w <= 1200, JSON.stringify({ cut, edge }));
  ok('logo guess: the reader\'s scale matches its photo preparation (small photos enlarged, big ones shrunk)', readerScale(600) === 3 && readerScale(1500) === 1 && readerScale(4800) === 0.5);
}

// Field-mapping slips from the Card Inbox run (2026-11-19), with made-up cards in the same shapes.
{
  const { ContactFormMapper } = await import(`${R}/modules/mod05-form/formMapper.js`);
  const fm = new ContactFormMapper();
  const roles = (t) => fm.classifyLines(t).map(l => l.role).join();
  const debris = fm.classifyLines('Dana Whitlock a Bq\nOwner\nT 616.555.0142\nBrightPathIT.com');
  ok('mapping: a name with OCR debris after it is still the name, without the debris', debris[0].role === 'name' && debris[0].text === 'Dana Whitlock' && fm.buildFields(debris).fields.lastName === 'Whitlock', JSON.stringify(debris[0]));
  const own = fm.classifyLines('Dana Whitlock a Bq\nDana Whitlock Studio\nwww.danawhitlock.com');
  ok('mapping: a name with debris is the name on a card with a personal domain too', own[0].role === 'name' && own[0].text === 'Dana Whitlock', JSON.stringify(own.map(l => l.role)));
  const rival = fm.classifyLines('Dana Whitlock a Bq\nOwner\nBrightpath Tech\nT 616.555.0142\nwww.brightpathtech.com');
  ok('mapping: a company line that spells the domain does not beat a name with debris to the name', rival[0].role === 'name' && rival[2].role === 'organization', JSON.stringify(rival.map(l => l.role)));
  const rival2 = fm.classifyLines('Dana Whitlock;\nBrightpath Tech\nbrightpathtech.com');
  ok('mapping: the same with a trailing mark', rival2[0].role === 'name' && rival2[0].text === 'Dana Whitlock' && rival2[1].role === 'organization', JSON.stringify(rival2.map(l => l.role)));
  const two = fm.classifyLines('Dana Whitlock;\nOwner\nSecond Wave\nT 616.555.0142');
  ok('mapping: a name with a trailing mark, above a name-shaped company and no domain, is the name', two[0].role === 'name' && two[0].text === 'Dana Whitlock' && two[2].role === 'organization', JSON.stringify(two.map(l => l.role)));
  const logoLetter = fm.classifyLines('B Dana R Whitlock.\nOwner\nT 616.555.0142');
  ok('mapping: a logo letter read in front of a name is dropped', logoLetter[0].role === 'name' && logoLetter[0].text === 'Dana R Whitlock', JSON.stringify(logoLetter[0]));
  const semi = fm.classifyLines('Dana Whitlock;\nOwner\nT 616.555.0142');
  ok('mapping: a name with a trailing mark is the name', semi[0].role === 'name' && semi[0].text === 'Dana Whitlock', JSON.stringify(semi[0]));
  ok('mapping: a phrase is not trimmed into a name ("Serving Ohio since 1998")', fm.classifyLines('Dana Whitlock\nServing Ohio since 1998')[1].role !== 'name');
  ok('mapping: a company line that matches the domain is not trimmed into a name', roles('Jo Ames\nBrightpath Tech a Co\njo@brightpath.com').startsWith('name,organization'), roles('Jo Ames\nBrightpath Tech a Co\njo@brightpath.com'));
  ok('mapping: a printed name keeps its particles ("Maria de la Cruz")', fm.classifyLines('Maria de la Cruz\nOwner')[0].text === 'Maria de la Cruz');
  const comma = fm.classifyLines('Cell 616.555,0187\nT 312-555,0100');
  ok('mapping: a phone number with a comma slip is found and repaired', comma[0].role === 'phoneMobile' && fm.buildFields(comma).fields.phones.map(p => p.type + p.value.replace(/\D/g, '')).join() === 'mobile16165550187,work13125550100' && comma[0].text === '616.555.0187', JSON.stringify(fm.buildFields(comma).fields.phones));
  const marks = fm.classifyLines('Dana Whitlock\nBrightpath\\Tw\'\ndana@brightpath.com');
  ok('mapping: a company with OCR marks that matches the domain is the company, trimmed to the domain', marks[1].role === 'organization' && marks[1].text === 'Brightpath', JSON.stringify(marks[1]));
  ok('mapping: logo debris without a domain match stays out', fm.classifyLines('Dana Whitlock\nya\\O/|*!\ndana@brightpath.com').map(l => l.role).join() === 'name,email,website');
  const handle = fm.classifyLines('Dana Whitlock\n@brightpathtech\ndana@brightpath.com');
  ok('mapping: a bare @handle line is the social profile (website)', handle[1].role === 'website' && fm.buildFields(handle).fields.websites.some(w => w.value === '@brightpathtech'), JSON.stringify(fm.buildFields(handle).fields.websites));
  // raven575's phone run (2026-11-20), made-up card in the same shape: "Owner" read as "Ower" with a stray T in front
  const ower = fm.classifyLines('T Ower\nM Dan Manager\n12 Main Street, Suite 4\nT Portage, MI 49024\nE jo@acmetech.com\nT 269.555.0100\nW acmetech.com');
  const owerFields = fm.buildFields(ower).fields;
  ok('mapping: a title word missing a letter ("T Ower") is the title "Owner", never the name', ower[0].role === 'jobTitle' && ower[0].text === 'Owner' && !ower.some(l => l.role === 'name') && owerFields.jobTitle === 'Owner' && !owerFields.firstName && !owerFields.lastName, JSON.stringify(ower.map(l => [l.text, l.role])));
  ok('mapping: a stray capital in front of the city line is dropped ("T Portage, MI")', owerFields.city === 'Portage' && ower.find(l => l.role === 'cityStateZip').text === 'Portage, MI 49024', JSON.stringify(owerFields.city));
  const feld = fm.classifyLines('Sam Feld\nOwner\nW Bloomfield, MI 48322\nN Charleston, SC 29405');
  ok('mapping: a 4-letter surname near a title-area word stays the name ("Feld" is not "field")', feld[0].role === 'name' && feld[0].text === 'Sam Feld', JSON.stringify(feld[0]));
  ok('mapping: a direction letter in front of a city stays ("W Bloomfield")', feld[2].text === 'W Bloomfield, MI 48322', JSON.stringify(feld[2]));
  ok('mapping: "Ower" alone in a title is repaired, other 4-letter words are left alone', fm.classifyLines('Jo Ames\nOwer & General Manager')[1].text === 'Owner & General Manager' && fm.classifyLines('Jo Ames\nHead Chef')[1].text === 'Head Chef' && fm.classifyLines('Jo Ames\nLead Tech')[1].text === 'Lead Tech', fm.classifyLines('Jo Ames\nOwer & General Manager')[1].text);
  ok('mapping: "@acme.com" is not taken as a handle', fm.classifyLines('Dana Whitlock\n@acme.com')[1].role !== 'website' || fm.classifyLines('Dana Whitlock\n@acme.com')[1].text !== '@acme.com');
}

// Screen languages (i18n.js + lang/es.js; translation wave 1, Spanish first, raven575 2026-11-20)
{
  const fs = await import('node:fs');
  const i18n = await import(`${R}/modules/mod01-shell/i18n.js`);
  const es = (await import(`${R}/modules/mod01-shell/lang/es.js`));
  const pack = es.default, st = await import(`${R}/modules/mod01-shell/settings.js`);
  ok('i18n: fixed language codes, 0 device (the default), 1 English, 2 Español, 3 Português (Brasil), each in its own name', i18n.LANGUAGES.map(l => `${l.code}:${l.id}:${l.name}`).join() === '0:device:Device language,1:en:English,2:es:Español,3:pt:Português (Brasil)' && i18n.DEFAULT_LANG === 0 && st.DEFAULTS.lang === 0);
  ok('i18n: Device follows the first device language vCGE has a pack for, English when none; explicit picks win',
    i18n.resolveLanguage(0, ['es-MX', 'en-US']) === 'es' && i18n.resolveLanguage(0, ['en-GB', 'es']) === 'en' && i18n.resolveLanguage(0, ['ja-JP']) === 'en' && i18n.resolveLanguage(0, []) === 'en'
    && i18n.resolveLanguage(1, ['es-ES']) === 'en' && i18n.resolveLanguage(2, ['en-US']) === 'es' && i18n.resolveLanguage(99, ['es']) === 'es');
  ok('i18n: lang is saved only once it differs from Device, and an out-of-range code reads as Device', st.serializeSettings(st.DEFAULTS).includes('lang') === false && st.serializeSettings({ ...st.DEFAULTS, lang: 2 }).endsWith(';lang=2') && st.parseSettings('lang=2').lang === 2 && st.parseSettings('lang=3').lang === 3 && st.parseSettings('lang=9').lang === 0);
  ok('i18n: a known line translates with its spaces folded; an unknown line stays English (null); no pack means none', i18n.translateLine(pack, '  Settings \n') === 'Ajustes' && i18n.translateLine(pack, 'Some line nobody wrote') === null && i18n.translateLine(null, 'Settings') === null && i18n.t('Settings') === 'Settings');
  ok('i18n: patterns cover steps, themes, swatches and picture drop-downs, and say no when a part is unknown',
    i18n.translateLine(pack, 'Step 2 of 6') === 'Paso 2 de 6' && i18n.translateLine(pack, 'Step 4 of 5 · Card') === 'Paso 4 de 5 · Tarjeta'
    && i18n.translateLine(pack, 'Pumpkin theme, Oct (Seasonal)') === 'Tema Calabaza, oct (De temporada)' && i18n.translateLine(pack, 'Shutout theme (Team vCGE)') === 'Tema Shutout (Team vCGE)'
    && i18n.translateLine(pack, 'Maple stock') === 'Cartulina Arce' && i18n.translateLine(pack, 'Dot shape: Square') === 'Forma de los puntos: Cuadrado'
    && i18n.translateLine(pack, 'Tel: 555 0100') === null && i18n.translateLine(pack, 'Contrast 15 to 1') === 'Contraste 15 a 1' && i18n.translateLine(pack, '3.5 cm wide') === '3,5 cm de ancho');
  ok('i18n es: pilot names stay English with the animal in Spanish beside them (raven575, 2026-11-20)',
    i18n.translateLine(pack, '🐢 Shutout the Box Turtle') === '🐢 Shutout (la Tortuga de caja)' && i18n.translateLine(pack, 'Cornerstone the Elephant') === 'Cornerstone (la Elefanta)'
    && Object.keys(es.NAMES).length === 10 && Object.keys(es.NAMES).every(n => i18n.translateLine(pack, `${n} ${es.NAMES[n].en}`).startsWith(`${n} (`)));
  ok('i18n es round 2 (raven575 phone test, 2026-11-20): screen titles, dock buttons, camera, read-line chips, toasts and the Vault have Spanish',
    ['Hello there', 'Scan a card', 'Check the text', 'Contact details', 'Make the card', 'Share or save', 'Scan another', 'Hold still, then tap the shutter', 'Card found',
      'Check this line.', '⌨️ Type it', '📸 Take it again', 'Form filled. Please check the details.', 'City / State / ZIP', 'Work phone', 'Mobile phone', 'Ignore']
      .every(l => i18n.translateLine(pack, l) !== null)
    && i18n.translateLine(pack, 'Card colour: Spruce stock') === 'Color de la tarjeta: Cartulina Pícea' && i18n.translateLine(pack, 'Work email') === 'Correo del trabajo'
    && i18n.translateLine(pack, 'This would be photo 2 of 3.') === 'Esta sería la foto 2 de 3.' && i18n.translateLine(pack, 'Wrong PIN. 1 try left.') === 'PIN incorrecto. Queda 1 intento.'
    && /^Tenemos casi toda la tarjeta, pero no el nombre\./.test(i18n.translateLine(pack, 'We got most of this card, but not the name. Can you take one more photo? Try a different angle or more light.')));
  ok('i18n es: pilot chips and the country list translate only in their own places (a contact named Chad elsewhere is untouched)',
    pack.contexts.length === 2 && pack.contexts[0].strings.Shutout === 'Shutout (la Tortuga de caja)' && pack.contexts[0].strings.Cornerstone === 'Cornerstone (la Elefanta)'
    && pack.contexts[1].strings['United States'] === 'Estados Unidos' && pack.contexts[1].strings.Germany === 'Alemania'
    && i18n.translateLine(pack, 'Chad') === null && i18n.translateLine(pack, 'Shutout') === null);
  ok('i18n es: Go is IR, short enough for the round Go button', pack.strings.GO === 'IR' && pack.strings.Go === 'Ir');
  const keys = Object.keys(pack.strings), vals = Object.values(pack.strings);
  ok('i18n es: every key is one folded line and every value a non-empty string', keys.every(k => k === i18n.normalize(k) && k.length) && vals.every(v => typeof v === 'string' && v.trim().length), keys.find(k => k !== i18n.normalize(k)));
  ok('i18n es: the tagline is never translated (Locked) and the pack never says "local contact management"', !keys.includes('Scan a card once. Keep the person for good.') && !vals.some(v => /Scan a card once. Keep the person for good.|local contact management/i.test(v)) && i18n.translateLine(pack, 'Scan a card once. Keep the person for good.') === null);
  ok('i18n es: the pack is pure data (no imports, network, storage or markup), and i18n.js reaches no network or storage',
    !/^import |fetch\(|localStorage|innerHTML|XMLHttpRequest/m.test(fs.readFileSync(`${R}/modules/mod01-shell/lang/es.js`, 'utf8'))
    && !/fetch\(|localStorage|sessionStorage|innerHTML|XMLHttpRequest|https?:\/\//.test(fs.readFileSync(`${R}/modules/mod01-shell/i18n.js`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')));
  // Every line the Settings sheet and the Welcome card show in English is in the pack (index.html's own text)
  const html = fs.readFileSync(`${R}/../index.html`, 'utf8');
  const sheet = html.slice(html.indexOf('<div id="settingsSheet"'), html.indexOf('<div id="settingsAbout"'));
  const lines = [...sheet.split('<!--').map((part, i) => (i ? part.slice(part.indexOf('-->') + 3) : part)).join('').split('<svg').map((part, i) => (i ? part.slice(part.indexOf('</svg>') + 6) : part)).join('').matchAll(/>([^<>]*[A-Za-z][^<>]*)</g)].map(m => i18n.normalize(m[1])).filter(Boolean);
  const brand = new Set(['Herd', 'Material', 'iOS', 'Windows', 'GNOME', 'KDE', 'A', 'Cornerstone']);
  const missing = lines.filter(l => !brand.has(l) && i18n.translateLine(pack, l) === null);
  ok('i18n es: every line in the Settings sheet has its Spanish', lines.length > 40 && missing.length === 0, JSON.stringify(missing));
  // Whole-page coverage (raven575 2026-12-01: keep every language current): every line the page shows has the pack's
  // words, except what stays as written on purpose (brand, font, theme-style and pilot names, numbers, file names,
  // contact data such as name prefixes, countries and states, which the pack covers in its own contexts)
  const keepAsIs = new Set(['vCard Generator Engine (vCGE)', 'vCard Generator Engine', 'vCGE', 'Herd of Helpers', 'Team vCGE', 'Scan a card once. Keep the person for good.', 'VC', 'A',
    'Herd', 'Material', 'iOS', 'Windows', 'GNOME', 'KDE', 'Inter', 'Sans (Inter)', 'Serif (Playfair)', 'Mono (Fira Code)', 'Atkinson Hyperlegible', 'Lexend', 'Tinos', 'Comic Neue', 'Macondo', 'OpenDyslexic',
    'English', 'Español', 'Português (Brasil)', 'Contact.vcf', 'Contact QR.png', 'name@example.com', 'Mr., Dr., ...', 'Jr., PhD, ...',
    'LinkedIn', 'X / Twitter', 'Facebook', 'Instagram', 'GitHub', 'YouTube', 'TikTok', 'Reddit', ...Object.keys(es.NAMES)]);
  const contactLists = /<(select|datalist)\b[^>]*\bid="(country|stateSelect|namePrefixOptions|nameSuffixOptions|unitTypeOptions|websiteType\d+)"[\s\S]*?<\/\1>/g;
  // Cut every stretch from `open` to the end of `close` (our own index.html, read as text; nothing here is shown)
  const cut = (h, open, close) => { let out = '', at = 0, i; while ((i = h.indexOf(open, at)) !== -1) { const j = h.indexOf(close, i); out += h.slice(at, i); at = j === -1 ? h.length : j + close.length; } return out + h.slice(at); };
  const pageRaw = [['<!--', '-->'], ['<svg', '</svg>'], ['<script', '</script>'], ['<style', '</style>']].reduce((h, [o, c]) => cut(h, o, c), html).replace(contactLists, '');
  // Drop each translate="no" element whole (nested tags counted, so a long English-only block goes with its children)
  const dropNoTranslate = (h) => { const m = h.match(/<([a-z]+)\b[^>]*\btranslate="no"[^>]*>/); if (!m) return h;
    const tag = new RegExp(`<(/?)${m[1]}\\b[^>]*>`, 'g'); tag.lastIndex = m.index + m[0].length; let depth = 1, t;
    while (depth && (t = tag.exec(h))) depth += t[1] ? -1 : 1;
    return dropNoTranslate(h.slice(0, m.index) + h.slice(t ? tag.lastIndex : h.length)); };
  const page = dropNoTranslate(pageRaw);
  const pageLines = [...new Set([...[...page.matchAll(/>([^<>]*[A-Za-z][^<>]*)</g)].map(m => m[1]), ...[...page.matchAll(/\b(?:aria-label|title|placeholder|alt)="([^"]*[A-Za-z][^"]*)"/g)].map(m => m[1])]
    .map(l => i18n.normalize(l.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
      .replace(/&(amp|apos|quot|nbsp|copy|times);/g, (_, e) => ({ amp: '&', apos: "'", quot: '"', nbsp: ' ', copy: '©', times: '×' })[e])))
    .filter(l => l && !keepAsIs.has(l) && !/^[\d.,:x ]+(min|x)?$/.test(l) && l !== '✕' && !/^vCGE \d/.test(l) && !/^©/.test(l)))];
  const missingOnPage = (p) => pageLines.filter(l => i18n.translateLine(p, l) === null);
  const pageMissing = missingOnPage(pack);
  ok('i18n es: every line on the page has its Spanish, or is on the keep-as-written list', pageLines.length > 300 && pageMissing.length === 0, JSON.stringify(pageMissing.slice(0, 40)) + ` (${pageMissing.length} of ${pageLines.length})`);
  // pt-BR, wave 1's second pack (raven575 2026-12-01)
  const ptMod = await import(`${R}/modules/mod01-shell/lang/pt.js`), pt = ptMod.default;
  const esKeys = Object.keys(pack.strings), ptKeys = new Set(Object.keys(pt.strings));
  ok('i18n pt: a device set to Portuguese (Brazil or Portugal) opens in pt; explicit picks still win',
    i18n.resolveLanguage(0, ['pt-BR', 'en-US']) === 'pt' && i18n.resolveLanguage(0, ['pt-PT']) === 'pt' && i18n.resolveLanguage(3, ['es-MX']) === 'pt' && i18n.resolveLanguage(2, ['pt-BR']) === 'es' && pt.htmlLang === 'pt-BR');
  ok('i18n pt: the pack has every line the Spanish pack has, and no extra ones', esKeys.every(k => ptKeys.has(k)) && ptKeys.size === esKeys.length, JSON.stringify(esKeys.filter(k => !ptKeys.has(k)).slice(0, 10)));
  ok('i18n pt: every line on the page has its Portuguese, or is on the keep-as-written list', missingOnPage(pt).length === 0, JSON.stringify(missingOnPage(pt).slice(0, 40)));
  ok('i18n pt: a few lines read right (steps, PIN tries, themes, swatches, cm, line kinds)',
    i18n.translateLine(pt, 'Settings') === 'Configurações' && i18n.translateLine(pt, 'Step 2 of 6') === 'Etapa 2 de 6' && i18n.translateLine(pt, 'Wrong PIN. 1 try left.') === 'PIN errado. Resta 1 tentativa.'
    && i18n.translateLine(pt, 'Pumpkin theme, Oct (Seasonal)') === 'Tema Abóbora, out (Da estação)' && i18n.translateLine(pt, 'Card colour: Spruce stock') === 'Cor do cartão: Cartolina Abeto'
    && i18n.translateLine(pt, '3.5 cm wide') === '3,5 cm de largura' && i18n.translateLine(pt, 'Work email') === 'E-mail do trabalho' && i18n.translateLine(pt, 'Tel: 555 0100') === null && pt.strings.GO === 'IR');
  ok('i18n pt: pilot names stay English with the animal in Portuguese beside them (raven575, 2026-11-20)',
    i18n.translateLine(pt, '🐢 Shutout the Box Turtle') === '🐢 Shutout (a Tartaruga-de-caixa)' && i18n.translateLine(pt, 'Cornerstone the Elephant') === 'Cornerstone (a Elefanta)'
    && Object.keys(ptMod.NAMES).join() === Object.keys(es.NAMES).join() && Object.keys(ptMod.NAMES).every(n => i18n.translateLine(pt, `${n} ${ptMod.NAMES[n].en}`) === `${n} (${ptMod.NAMES[n].pt})`));
  ok('i18n pt: pilot chips and the country list translate only in their own places (a contact named Chad elsewhere is untouched)',
    pt.contexts.length === 2 && pt.contexts[0].strings.Shutout === 'Shutout (a Tartaruga-de-caixa)' && pt.contexts[1].strings['United States'] === 'Estados Unidos' && pt.contexts[1].strings.Germany === 'Alemanha'
    && pt.contexts[1].strings['Hong Kong'] === 'Hong Kong' && !Object.values(pt.contexts[1].strings).some(v => /RAE| - /.test(v)) && i18n.translateLine(pt, 'Chad') === null);
  const ptVals = Object.values(pt.strings);
  ok('i18n pt: every value is a non-empty string; the tagline is never translated and the pack never says "local contact management"',
    ptVals.every(v => typeof v === 'string' && v.trim().length) && !ptKeys.has('Scan a card once. Keep the person for good.') && !ptVals.some(v => /Scan a card once. Keep the person for good.|local contact management|gerenciamento local de contatos/i.test(v)) && i18n.translateLine(pt, 'Scan a card once. Keep the person for good.') === null);
  ok('i18n pt: the pack is pure data (no imports, network, storage or markup)', !/^import |fetch\(|localStorage|innerHTML|XMLHttpRequest/m.test(fs.readFileSync(`${R}/modules/mod01-shell/lang/pt.js`, 'utf8')));
  ok('i18n es: the welcome and Settings disclaimers name the screen language among the saved settings', html.includes('splash, tour seen, language)') && html.includes('the opening splash, screen language, and whether'));
}

// The e2e server keeps an idle connection open past Node's 5 s default, so a browser reusing it gets an answer
// (WebKit run 45043933837: a page drew nothing after a 22 s pause between pages)
{
  const { spawn } = await import('node:child_process');
  const http = await import('node:http');
  const port = 18000 + Math.floor(Math.random() * 900);
  const srv = spawn(process.execPath, [new URL('../scripts/serve.mjs', import.meta.url).pathname], { env: { ...process.env, PORT: String(port) } });
  await new Promise((resolve) => srv.stdout.once('data', resolve));
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const get = () => new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/index.html', agent }, (res) => { res.resume(); res.on('end', () => resolve({ status: res.statusCode, socket: req.socket })); });
    req.on('error', (e) => resolve({ status: 0, error: e.code }));
  });
  const first = await get();
  await new Promise((r) => setTimeout(r, 8000));
  const second = await get();
  ok('serve.mjs: an idle kept-alive connection still answers on the same connection after 8 s (Node closes it at about 5 s by default)', first.status === 200 && second.status === 200 && second.socket === first.socket, JSON.stringify({ first: first.status, second: second.status, error: second.error, same: second.socket === first.socket }));
  agent.destroy(); srv.kill();
}

// HQ-0427: the Herd's ideas for Glyph (raven575's go, 2026-11-27)
{
  const cb = await import(`${R}/modules/mod04-ocr/colourBands.js`);
  // A white card 400 x 200 with a blue band (rows 20-60) holding red "letters" of the same grey (rgb 220,40,40 on 40,110,160)
  const W = 400, H = 200, rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4; let c = [255, 255, 255];
    if (y >= 20 && y < 60) c = (y >= 30 && y < 50 && x > 40 && x < 300 && Math.floor(x / 8) % 2 === 0) ? [220, 40, 40] : [40, 110, 160];
    else if (y >= 100 && y < 120 && x > 40 && x < 300 && Math.floor(x / 8) % 2 === 0) c = [20, 20, 20];
    rgba[o] = c[0]; rgba[o + 1] = c[1]; rgba[o + 2] = c[2]; rgba[o + 3] = 255;
  }
  const grey = (c) => Math.round(0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]);
  ok('colour bands: the made-up red-on-blue band really is one grey (the reading sees nothing there)', Math.abs(grey([220, 40, 40]) - grey([40, 110, 160])) <= 2);
  ok('colour bands: the paper is white', cb.paperColour(rgba, W, H).every(v => v >= 240));
  const bands = cb.findColourBands(rgba, W, H, [{ x0: 40, y0: 100, x1: 300, y1: 120 }], 20);
  ok('colour bands: the unread band is found, the read black line is not a band', bands.length === 1 && bands[0].y0 === 20 && bands[0].y1 === 60, JSON.stringify(bands));
  ok('colour bands: a band a reading already covers is left alone', cb.findColourBands(rgba, W, H, [{ x0: 40, y0: 30, x1: 300, y1: 50 }], 20).length === 0);
  ok('colour bands: none without a line height', cb.findColourBands(rgba, W, H, [], 0).length === 0);
  const strip = cb.bandStrip(rgba, W, bands[0]);
  const at = (x, y) => strip.gray[(y - 20) * strip.width + x];
  ok('colour bands: the strip uses the red channel, flipped so the band is light and the letters dark', strip.channel === 'R' && strip.flipped && at(10, 25) > 200 && at(48, 40) < 50, JSON.stringify({ c: strip.channel, f: strip.flipped, band: at(10, 25), ink: at(48, 40) }));

  const { lineSize } = await import(`${R}/modules/mod04-ocr/ocrWorker.js`);
  const tiny = await import(`${R}/modules/mod04-ocr/ocrWorker.js`);
  const lk = (h, c) => ({ look: { box: { x0: 0, y0: 0, x1: 100, y1: h }, confidence: c } });
  const order = tiny.secondLookOrder([lk(30, 20), lk(10, 70), lk(30, 40), { text: 'sure' }, lk(9, 80)]);
  ok('tiny type: lines under 12 px go first in the second look, then least sure first, at most 3 (Creative, HQ-0427)',
    order.length === 3 && order[0].look.confidence === 70 && order[1].look.confidence === 80 && order[2].look.confidence === 20
    && tiny.isTinyType({ y0: 0, y1: 11 }) && !tiny.isTinyType({ y0: 0, y1: 12 }) && tiny.TINY_TYPE_SCALE > tiny.SECOND_LOOK_SCALE);
  const { lookWinsOfLastScan } = await import(`${R}/modules/mod04-ocr/ocrWorker.js`);
  const wins = lookWinsOfLastScan();
  wins.second = 99;
  ok('look-win log: five looks start at zero and the getter hands out a copy (HomeLab #8, HQ-0427)',
    JSON.stringify(lookWinsOfLastScan()) === JSON.stringify({ second: 0, digits: 0, email: 0, faint: 0, colour: 0 }));
  const ocrSrc = (await import('node:fs')).readFileSync(`${R}/modules/mod04-ocr/ocrWorker.js`, 'utf8');
  ok('look-win log: every extra look counts its wins, and a scan starts the count over',
    ['second', 'digits', 'email', 'faint', 'colour'].every(n => ocrSrc.includes(`countLookWin('${n}')`)) && /const started = generation;\n    resetLookWins\(\);/.test(ocrSrc));
  ok('line size: a line 1.5 times a usual line is size 1.5; unknown sizes give nothing', lineSize({ bbox: { y0: 0, y1: 45 } }, 30).size === 1.5 && Object.keys(lineSize({}, 30)).length === 0 && Object.keys(lineSize({ bbox: { y0: 0, y1: 45 } }, 0)).length === 0);

  const fm = await import(`${R}/modules/mod05-form/formMapper.js`);
  ok('name size: big type helps, small type hurts a little, unknown is neutral', fm.nameSizeBonus(1.5) === 0.75 && fm.nameSizeBonus(0.7) === -0.25 && fm.nameSizeBonus(1) === 0 && fm.nameSizeBonus(null) === 0);
  const mapper = new fm.ContactFormMapper();
  const roles = (lines) => Object.fromEntries(mapper.classifyLines(lines).map(l => [l.text, l.role]));
  const two = [{ text: 'Avery Collins' }, { text: 'Jordan Patel' }];
  ok('name size: with no sizes the first name-shaped line is the name (as before)', roles(two)['Avery Collins'] === 'name');
  ok('name size: the line printed largest wins the name over an earlier one', roles([{ text: 'Avery Collins', size: 1 }, { text: 'Jordan Patel', size: 1.6 }])['Jordan Patel'] === 'name');
  ok('name size: the email username still beats size', roles([{ text: 'Avery Collins', size: 1 }, { text: 'Jordan Patel', size: 1.6 }, { text: 'avery.collins@northwind.com' }])['Avery Collins'] === 'name');

  ok('name from email: jane.doe@ spells Jane Doe; a one-word user name or a match gives nothing (History, HQ-0427)',
    fm.nameFromEmail('Jone Dae', 'jane.doe@northwind.example') === 'Jane Doe' && fm.nameFromEmail('Jane Doe', 'jane.doe@northwind.example') === null
    && fm.nameFromEmail('Jone', 'jdoe@northwind.example') === null && fm.nameFromEmail('X', 'j.d@northwind.example') === null && fm.nameFromEmail('Ann Lee', 'ann_lee@northwind.example') === null);
  const unsureName = mapper.classifyLines([{ text: 'Jone Dae', unsure: ['Jone'], lowConfidence: false }, { text: 'jane.doe@northwind.example' }]).find(l => l.role === 'name');
  ok('name from email: an unsure name line offers the email\'s spelling first', !!unsureName && (unsureName.guesses || [])[0] === 'Jane Doe', JSON.stringify(unsureName));
  const fnl = await import(`${R}/modules/mod05-form/firstNames.js`);
  ok('first names: common names count, accents and capitals folded, other words do not (HQ-0427)',
    fnl.isCommonFirstName('José') && fnl.isCommonFirstName('AVERY') && fnl.isCommonFirstName('Jordan') && !fnl.isCommonFirstName('Northwind') && fnl.FIRST_NAMES.size > 400);
  ok('first names: with no other clue, a line starting with a common first name wins the name over an earlier one',
    roles([{ text: 'Quill Harbor' }, { text: 'Sarah Quinlan' }])['Sarah Quinlan'] === 'name');
  ok('first names: the list is plain data (no imports, network or storage)', !/^import |fetch\(|localStorage|https?:\/\//m.test((await import('node:fs')).readFileSync(`${R}/modules/mod05-form/firstNames.js`, 'utf8')));
  ok('phone checker: a 9-digit number after Tel, or in the 3-3-n shape, is asked about; ZIP+4, streets and whole numbers are not (9to5, HQ-0427)',
    /has 9 digits/.test(fm.phoneDigitCountAsk('616-555-014', false)) && /has 9 digits/.test(fm.phoneDigitCountAsk('616 555 014', true))
    && fm.phoneDigitCountAsk('49503-1234', false) === null && fm.phoneDigitCountAsk('1234 Main St', true) === null && fm.phoneDigitCountAsk('616-555-0140', true) === null);
  const shortPhone = mapper.classifyLines([{ text: 'Avery Collins' }, { text: 'Tel: 616-555-014' }, { text: 'Grand Rapids, MI 49503-1234' }]);
  ok('phone checker: the short number stays a work phone with its ask, and the ZIP+4 line keeps its role',
    shortPhone[1].role === 'phoneWork' && /has 9 digits/.test(shortPhone[1].check || '') && shortPhone[2].role === 'cityStateZip', JSON.stringify(shortPhone));
  ok('common domains: gmai1.com asks for gmail.com', (fm.commonDomainAsk('jo@gmai1.com') || {}).guesses?.[0] === 'jo@gmail.com');
  ok('common domains: hotmial.com asks for hotmail.com', (fm.commonDomainAsk('jo@hotmial.com') || {}).guesses?.[0] === 'jo@hotmail.com');
  ok('common domains: .corn asks for .com, on a web address too', (fm.commonDomainAsk('www.acme.corn') || {}).guesses?.[0] === 'www.acme.com' && (fm.commonDomainAsk('jo@acme.corn') || {}).guesses?.[0] === 'jo@acme.com');
  ok('common domains: right spellings and company domains are left alone', fm.commonDomainAsk('jo@gmail.com') === null && fm.commonDomainAsk('jo@acme.com') === null && fm.commonDomainAsk('northwind.net') === null && fm.commonDomainAsk('jo@mail.com') === null && fm.commonDomainAsk('jo@ymail.com') === null);

  const qr = await import(`${R}/modules/mod07-qr/qrReader.js`);
  const vcard = 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Avery Collins\r\nTEL;TYPE=WORK:+1 312 555 0147\r\nEND:VCARD';
  ok('QR first: a vCard with a name and a phone fills the card without reading', qr.isFullQrContact(qr.parseQrPayload(vcard)));
  ok('QR first: a vCard with a name only still has the card read', !qr.isFullQrContact(qr.parseQrPayload('BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Avery Collins\r\nEND:VCARD')));
  ok('QR first: a link or a coupon code never skips the read', !qr.isFullQrContact(qr.parseQrPayload('https://northwind.com/deal')) && qr.parseQrPayload('SAVE20 at checkout') === null && !qr.isFullQrContact(null));
  const link = qr.parseQrPayload('https://northwind.com/coupon');
  ok('QR links: a bare link is marked as a link only', link && link.linkOnly === true);
  const read = [{ text: 'northwind.com', role: 'website' }, { text: 'Avery Collins', role: 'name' }];
  const withLink = qr.withQrLines(read, link);
  ok('QR links: a link that is not the printed website goes last, set to Ignore, with a note', withLink.length === 3 && withLink[0] === read[0] && withLink[2].role === 'ignore' && withLink[2].check === qr.QR_OTHER_LINK_NOTE);
  ok('QR links: a link to the printed website adds nothing', qr.withQrLines(read, qr.parseQrPayload('https://northwind.com')).length === 2);
  const noSite = qr.withQrLines([{ text: 'Avery Collins', role: 'name' }], link);
  ok('QR links: with no printed website the link is offered first, as a website to check', noSite[0].role === 'website' && noSite[0].check === qr.QR_LINK_NOTE);

  const { findCardQuad, ASPECT_RANGE } = await import(`${R}/modules/mod03-camera/cardFinder.js`);
  const SW = 1200, SH = 1000, sq = new Uint8ClampedArray(SW * SH * 4);
  for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) {
    const inCard = x >= 350 && x < 850 && y >= 250 && y < 750;
    const ink = inCard && y > 300 && y < 700 && x > 400 && x < 800 && Math.floor(y / 50) % 2 === 0 && Math.floor(x / 14) % 3 !== 2;
    const v = inCard ? (ink ? 30 : 250) : 110, o = (y * SW + x) * 4;
    sq[o] = sq[o + 1] = sq[o + 2] = v; sq[o + 3] = 255;
  }
  const sqQuad = findCardQuad({ data: sq, width: SW, height: SH });
  ok('square cards: the card finder allows a 1 : 1 card (Creative, HQ-0427)', ASPECT_RANGE[0] === 1 && !!sqQuad && Math.abs(sqQuad[0].x - 350) < 15 && Math.abs(sqQuad[2].y - 750) < 15, JSON.stringify(sqQuad));
}

// Easy mode, the first-start page and Check it (raven575, 2026-12-01; plan https://claude.ai/artifact/3iJLnT57xiHpNcbGvkWbix)
{
  const fs = await import('node:fs');
  const st = await import(`${R}/modules/mod01-shell/settings.js`);
  ok('easy mode: easy=2 is Easy, 1 stays Expert with bigger buttons (old Easy touch entries read the same), 3 is out of range',
    st.isEasyMode(st.parseSettings('easy=2')) && !st.isEasyMode(st.parseSettings('easy=1')) && st.parseSettings('easy=1').easy === 1 && st.parseSettings('easy=3').easy === 0);
  ok('easy mode: Easy always has the bigger buttons; Expert has them only when that switch is on',
    st.easyCode(true, false) === 2 && st.easyCode(true, true) === 2 && st.easyCode(false, true) === 1 && st.easyCode(false, false) === 0);
  const root = { dataset: {}, classList: { toggle() {} }, style: { setProperty() {}, removeProperty() {} } };
  st.applySettings({ easy: 2 }, root); const easy = { ...root.dataset };
  st.applySettings({ easy: 1 }, root); const bigger = { ...root.dataset };
  st.applySettings({ easy: 0 }, root); const expert = { ...root.dataset };
  ok('easy mode: Easy puts data-easy and data-easymode on <html>; bigger buttons alone only data-easy; Expert neither',
    easy.easy === 'on' && easy.easymode === 'on' && bigger.easy === 'on' && !bigger.easymode && !expert.easy && !expert.easymode);
  const mem = new Map();
  const store = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  st.setEasyMode(true, store); const on = mem.get('vcge_settings');
  st.setEasyMode(false, store); const off = mem.get('vcge_settings');
  ok('easy mode: the first-start page saves the mode in the one vcge_settings entry, nothing else', on.endsWith(';easy=2') && !off.includes('easy=') && mem.size === 1, JSON.stringify({ on, off }));

  const welcome = await import(`${R}/modules/mod01-shell/welcome.js`);
  ok('easy tour: three steps (GO, a photo, Check it); Expert keeps the six-step tour',
    welcome.tourStepsFor(true).length === 3 && welcome.tourStepsFor(false) === welcome.TOUR_STEPS && welcome.TOUR_STEPS.length === 6
    && welcome.EASY_TOUR_STEPS[0].spot === '#welcomeGoBtn' && welcome.EASY_TOUR_STEPS[1].spot === '#easyPhotoBtn');
  const wcode = fs.readFileSync(`${R}/modules/mod01-shell/welcome.js`, 'utf8');
  ok('first-start page: the tour opened from it has no Skip, and a close X instead', /if \(!last && !firstRun\)/.test(wcode) && /firstRun \? el\('button', \{ type: 'button', id: 'tourCloseBtn'/.test(wcode));
  ok('first-start page: either button saves the mode and tour=1, so it never shows again', /setEasyMode\(firstRunEasy\);\s*rememberTourSeen\(\);/.test(wcode));
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  ok('first-start page: Easy is picked first, then Show me how and I\'ve used vCGE before',
    /id="firstRunEasy"[^>]*aria-checked="true"/.test(html) && /id="firstRunExpert"[^>]*aria-checked="false"/.test(html)
    && html.includes('>Show me how to use vCGE<') && html.includes(">I've used vCGE before<"));

  const ci = await import(`${R}/modules/mod05-form/checkIt.js`);
  const contact = { firstName: 'Avery', lastName: 'Collins', organization: 'Northwind Plumbing', jobTitle: '', phones: [{ type: 'cell', value: '555-0142' }, { type: 'work', value: '555-0100' }],
    emails: [{ type: 'work', value: 'avery@example.com' }], websites: [], street: '12 Main St', city: 'Springfield', state: 'IL', zip: '62701' };
  const lines = [{ text: 'M 555-0142', unsure: true }, { text: 'Avery Collins' }];
  const rows = ci.checkRows(contact, lines);
  ok('check it: one row per field found, in card order, empty fields left out',
    JSON.stringify(rows.map(r => r.key)) === '["name","organization","phones.0","phones.1","emails.0","street","city","state","zip"]' && rows[0].value === 'Avery Collins' && rows[2].label === 'Mobile', JSON.stringify(rows.map(r => r.key)));
  ok('check it: a line the reader was unsure about says Please check; the others do not', rows[2].unsure === true && rows[0].unsure === false && rows[3].unsure === false);
  const fixed = ci.applyRow(contact, 'name', 'Ana María Ruiz');
  ok('check it: a fixed name splits into first and last, as the phone shows it', fixed.firstName === 'Ana María' && fixed.lastName === 'Ruiz' && contact.firstName === 'Avery');
  const dropped = ci.applyRow(contact, 'phones.0', '  ');
  const edited = ci.applyRow(contact, 'emails.0', 'avery@northwind.example');
  ok('check it: an emptied row comes off the contact; an edited one keeps its type', dropped.phones.length === 1 && dropped.phones[0].value === '555-0100' && edited.emails[0].value === 'avery@northwind.example' && edited.emails[0].type === 'work' && contact.phones.length === 2);
  const cicode = fs.readFileSync(`${R}/modules/mod05-form/checkIt.js`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  ok('check it: keeps nothing, sends nothing, writes no markup from read text', !/localStorage|sessionStorage|indexedDB|document\.cookie|globalEventBus|innerHTML|fetch\(|XMLHttpRequest/.test(cicode));
  const main = fs.readFileSync(`${R}/main.js`, 'utf8');
  ok('check it: Quick Scan always opens Check it, and Save goes out only through MOD08 newContact', /\(quickMode \|\| \(goMode && easyMode\(\)\)\) && quickHandOff\(\)/.test(main) && /const lines = ocrReview\.lines;[\s\S]{0,120}closeReviewDialog\(\);\s*openCheckIt\(lines\)/.test(main) && /function checkItSave\(\)[\s\S]{0,400}egressController\.newContact\(\)/.test(main));
}

// Card reading in Spanish (languages plan step 3, raven575 2026-12-01): Settings > Card reading picks the models,
// MOD04 loads them from the bundle, and field mapping knows Spanish label words, names and job titles
{
  const fs = await import('node:fs');
  const i18n = await import(`${R}/modules/mod01-shell/i18n.js`);
  const st = await import(`${R}/modules/mod01-shell/settings.js`);
  const ocr = await import(`${R}/modules/mod04-ocr/ocrWorker.js`);
  const { ContactFormMapper } = await import(`${R}/modules/mod05-form/formMapper.js`);
  ok('reading: fixed codes 0 same as screens (the default), 1 English, 2 English + Español, 3 English + Português', i18n.READING.map(r => `${r.code}:${r.id}`).join() === '0:screens,1:eng,2:eng+spa,3:eng+por' && st.DEFAULTS.read === 0);
  ok('reading: Same as screens reads Spanish with Spanish screens and Portuguese with Portuguese ones; an explicit pick wins over the screens',
    i18n.readingModels(0, 'es') === 'eng+spa' && i18n.readingModels(0, 'en') === 'eng' && i18n.readingModels(0, 'pt') === 'eng+por' && i18n.readingModels(3, 'es') === 'eng+por' && i18n.readingModels(1, 'es') === 'eng' && i18n.readingModels(2, 'en') === 'eng+spa' && i18n.readingModels(9, 'es') === 'eng+spa');
  ok('reading: read is saved only once it differs from the default, and an out-of-range code reads as the default',
    !st.serializeSettings(st.DEFAULTS).includes('read') && st.serializeSettings({ ...st.DEFAULTS, read: 2 }).endsWith(';read=2') && st.parseSettings('read=2').read === 2 && st.parseSettings('read=7').read === 0);
  const page = (read) => ({ documentElement: { dataset: read === undefined ? {} : { read } } });
  ok('reading: MOD04 starts only the bundled models the page asks for, the card\'s language first and English always in (last)',
    ocr.readingModelsFromPage(page('eng+spa')) === 'spa+eng' && ocr.readingModelsFromPage(page('spa')) === 'spa+eng' && ocr.readingModelsFromPage(page()) === 'eng'
    && ocr.readingModelsFromPage(page('eng+xyz')) === 'eng' && ocr.readingModelsFromPage(null) === 'eng' && ocr.readingModelsFromPage(page('eng+por')) === 'por+eng' && ocr.READING_MODELS.join() === 'eng,spa,por');
  const worker = fs.readFileSync(`${R}/modules/mod04-ocr/ocrWorker.js`, 'utf8');
  ok('reading: the reader starts with the page\'s models and restarts when Card reading changes', /Tesseract\.createWorker\(models, 1,/.test(worker) && /tesseractModels !== models\) \{ const old = tesseractWorker; tesseractWorker = null; retire\(old\); \}/.test(worker));
  {
    // Changing Card reading between scans starts a reader with the new models, and never cancels the scan starting now
    const bus = await import(`${R}/share/eventBus.js`);
    bus.globalEventBus.publish(bus.Events.VAULT_WIPED, { reason: 'test' });
    await new Promise(r => setTimeout(r, 0));
    const asked = [];
    const hadDoc = 'document' in globalThis, oldDoc = globalThis.document;
    globalThis.document = { ...(oldDoc || {}), documentElement: { dataset: { read: 'eng' } } };
    globalThis.Tesseract = { createWorker: (l) => { asked.push(l); return Promise.resolve({ setParameters: async () => {}, recognize: async () => ({ data: { text: 'Ana Ruiz\nana@vcge.app', confidence: 88, words: Array.from({ length: 6 }, () => ({ text: 'word', confidence: 90 })) } }), terminate() {} }); } };
    const one = await ocr.executeOCRScan('data:image/png;base64,x');
    globalThis.document.documentElement.dataset.read = 'eng+spa';
    const two = await ocr.executeOCRScan('data:image/png;base64,x').catch(e => e);
    const three = await ocr.executeOCRScan('data:image/png;base64,x').catch(e => e);
    if (hadDoc) globalThis.document = oldDoc; else delete globalThis.document;
    bus.globalEventBus.publish(bus.Events.VAULT_WIPED, { reason: 'test' });
    ok('reading: switching to English + Español between scans starts one new reader with spa+eng and the scan still reads',
      one.text.startsWith('Ana Ruiz') && two && two.text && two.text.startsWith('Ana Ruiz') && three.text.startsWith('Ana Ruiz') && asked.join() === 'eng,spa+eng', JSON.stringify({ asked, two: two && (two.text || two.message) }));
  }
  ok('reading: every model MOD04 can ask for is bundled (same origin, no download)', ocr.READING_MODELS.every(m => fs.existsSync(`${R}/vendor/tesseract/lang/${m}.traineddata.gz`)));
  const fm = new ContactFormMapper();
  const card = 'Lucía Fernández\nDirectora Comercial\nGrupo Ejemplo\nTel. 55 1234 5678\nCel: 55 8765 4321\nCorreo: lucia@ejemplo.com.mx\nSitio web: www.ejemplo.com.mx';
  const roles = fm.classifyLines(card).map(l => l.role).join();
  ok('reading es: Tel., Cel:, Correo: and Sitio web: set the line kinds; an accented name and a Spanish job title are found',
    // "Grupo Ejemplo" was left on Ignore before 12-09; it is the company, now offered marked to check
    roles === 'name,jobTitle,organization,phoneWork,phoneMobile,email,website', roles);
  const f = fm.buildFields(fm.classifyLines(card)).fields;
  ok('reading es: the name keeps its accents and the email and web address fill in', f.firstName === 'Lucía' && f.lastName === 'Fernández' && f.jobTitle === 'Directora Comercial' && f.emails[0].value === 'lucia@ejemplo.com.mx', JSON.stringify(f));
  const atFix = (t) => fm.buildFields(fm.classifyLines(`Ana Ruiz\n${t}`)).fields.emails.map(e => e.value).join();
  ok('reading: after an email label, an @ read as O or Q is put back; a line without the label is left alone',
    atFix('Correo: ana Qvcge.app') === 'ana@vcge.app' && atFix('E-mail: ana Oexample.com') === 'ana@example.com' && atFix('Visit Overstock.com') === '', JSON.stringify([atFix('Correo: ana Qvcge.app'), atFix('Visit Overstock.com')]));
  const br = 'João Silva\nDiretor Comercial\nWhatsApp: (11) 98765-4321\nTel.: (11) 3456-7890\nE-mail: joao@vcge.app\nSite: www.herdofhelpers.com\nRua das Flores, 45 - Sala 12';
  const bf = fm.buildFields(fm.classifyLines(br)).fields;
  ok('reading pt: WhatsApp is the mobile, Tel. the work line, Site the web address, a Portuguese title keeps its spelling and a Rua line is the street',
    bf.firstName === 'João' && bf.jobTitle === 'Diretor Comercial' && JSON.stringify(bf.phones) === '[{"type":"mobile","value":"(11) 98765-4321"},{"type":"work","value":"(11) 3456-7890"}]'
    && bf.emails[0].value === 'joao@vcge.app' && bf.websites[0].value === 'www.herdofhelpers.com' && bf.street === 'Rua das Flores, 45 - Sala 12', JSON.stringify(bf));
  const num = (t) => fm.buildFields(fm.classifyLines(`Ana Ruiz\n${t}`)).fields.phones.map(p => p.value).join();
  ok('reading: a Brazilian (11) or Mexican 2-4-4 number is never given a +1; US numbers still are',
    num('Tel. (21) 3456-7890') === '(21) 3456-7890' && num('Tel.: 11) 3550-0107') === '(11) 3550-0107' && num('Tel. 55 1234 5678') === '55 1234 5678' && num('T 616.555.0140') === '+1 (616) 555-0140', JSON.stringify([num('Tel. (21) 3456-7890'), num('Tel. 55 1234 5678')]));
  const sp = fm.buildFields(fm.classifyLines('Lucía Fernández\nDirectora\nCalle Peñascos 120, Piso 1')).fields;
  ok('reading es: a street with its word first (Calle Peñascos 120) is the street', sp.street === 'Calle Peñascos 120, Piso 1', JSON.stringify(sp));
  const lone = fm.classifyLines('Ana Ruiz\nMÓVIL\n555 222 3333').map(l => l.role).join();
  ok('reading es: a label alone on its line (MÓVIL) types the number under it (the label line is dropped)', lone === 'name,phoneMobile', lone);
  const esPack = (await import(`${R}/modules/mod01-shell/lang/es.js`)).default, ptPack = (await import(`${R}/modules/mod01-shell/lang/pt.js`)).default;
  ok('reading: the Card reading setting has its Spanish and Portuguese', ['Card reading', 'Same as screens', 'English + Español', 'English + Português', 'Card reading languages'].every(l => i18n.translateLine(esPack, l) !== null && i18n.translateLine(ptPack, l) !== null));
}
// Handwritten mode reads with the AccuScan handwriting model (raven575's pick, 2026-12-03 21:17 UTC, after the bake-off)
{
  const hw = await import(`${R}/modules/mod04-ocr/handwritingLines.js`);
  const fs = await import('node:fs');
  const nodeCrypto = await import('node:crypto');
  // A made-up page: paper 235, ink 20. Two lines of "letters" (blocks with gaps), a dot above the first line, a second
  // column far to the right on line two, and a speck that must not count as a line.
  const W = 600, H = 220, page = new Uint8Array(W * H).fill(235);
  const fill = (x0, y0, x1, y1, v = 20) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) page[y * W + x] = v; };
  for (let x = 40; x < 300; x += 22) fill(x, 40, x + 14, 80);       // line 1
  fill(62, 28, 68, 33);                                                // the dot of an i, just above line 1
  for (let x = 40; x < 200; x += 22) fill(x, 130, x + 14, 170);      // line 2, left
  for (let x = 420; x < 560; x += 22) fill(x, 132, x + 14, 168);     // line 2, a second column far to the right
  fill(580, 10, 582, 12);                                              // a speck
  const boxes = hw.findHandwritingLines(page, W, H);
  ok('handwriting lines: two lines, the second split into two columns, in reading order', boxes.length === 3
    && boxes[0].y0 <= 28 && boxes[0].y1 >= 80 && boxes[0].x0 === 40
    && boxes[1].y0 === 130 && boxes[1].x1 === 208 && boxes[2].x0 === 420, JSON.stringify(boxes));
  ok('handwriting lines: an i\'s dot joins its line and a speck is dropped', boxes[0].y0 === 28 && boxes.every(b => !(b.x0 >= 570 && b.y1 <= 20)), JSON.stringify(boxes));
  ok('handwriting lines: a blank page has none', hw.findHandwritingLines(new Uint8Array(W * H).fill(235), W, H).length === 0);
  const inverted = page.map(v => 255 - v);
  ok('handwriting lines: light writing on a dark page is found the same way', JSON.stringify(hw.findHandwritingLines(inverted, W, H)) === JSON.stringify(boxes));
  ok('handwriting lines: Otsu splits paper from ink', (() => { const t = hw.otsuThreshold(page); return t >= 20 && t < 235; })());

  const line = hw.prepareLine(page, W, H, hw.padBox(boxes[0], W, H));
  const inkCount = line ? Array.from(line.data).filter(v => v > 0.5).length : 0;
  ok('handwriting line shape: 64 px high, width a multiple of 4, paper -1 and ink +1', !!line && line.width % 4 === 0 && line.data.length === 64 * line.width
    && Math.min(...line.data) >= -1 && Math.max(...line.data) <= 1 && line.data[0] === -1 && inkCount > 0, line && JSON.stringify({ w: line.width, inkCount }));
  ok('handwriting line shape: about as wide as the ink, scaled to 64 high', !!line && Math.abs(line.width - Math.round((260 + 8) * 64 / (52 + 9))) <= 8, line && line.width);
  const flipped = hw.prepareLine(inverted, W, H, hw.padBox(boxes[0], W, H));
  ok('handwriting line shape: light-on-dark gives the same line', !!flipped && flipped.width === line.width && flipped.data.every((v, i) => Math.abs(v - line.data[i]) < 1e-6));
  ok('handwriting line shape: a line with no contrast is skipped', hw.prepareLine(new Uint8Array(W * H).fill(200).map((v, i) => v + (i % 7)), W, H, { x0: 0, y0: 0, x1: 100, y1: 50 }) === null);

  // CTC with the model's 96 classes: frames "A A blank B blank B blank" read "ABB" (class = character code - 31).
  const C = 96, frames = [34, 34, 0, 35, 0, 35, 0];
  const lp = new Float32Array(frames.length * C).fill(Math.log(1e-4));
  frames.forEach((c, t) => { lp[t * C + c] = Math.log(0.9); });
  const read = hw.ctcDecode(lp, frames.length, C);
  ok('handwriting reader: repeats merge, blanks split, ASCII from the space up', read.text === 'ABB' && read.confidence === 90, JSON.stringify(read));
  ok('handwriting reader: an all-blank line reads as nothing', hw.ctcDecode(new Float32Array(4 * C).map((_, i) => (i % C === 0 ? 0 : -9)), 4, C).text === '');
  ok('handwriting reader: lines without a letter or digit, or a single character, are not shown', !hw.isReadableLine('I') && !hw.isReadableLine('-.') && hw.isReadableLine('Zoe') && hw.isReadableLine('67'));

  // The model is pinned in the worker, and the worker locks its network before it loads the engine.
  const workerCode = fs.readFileSync(`${R}/modules/mod04-ocr/handwritingWorker.js`, 'utf8');
  const model = fs.readFileSync(`${R}/vendor/accuscan/model.onnx`);
  ok('handwriting model pin: the worker pins the bundled model\'s sha256', (workerCode.match(/MODEL_SHA256 = '([0-9a-f]{64})'/) || [])[1] === nodeCrypto.createHash('sha256').update(model).digest('hex'));
  ok('handwriting worker: the network lock comes before the engine is imported, and only same-origin files load',
    workerCode.indexOf('self.fetch = function') > 0 && workerCode.indexOf('self.fetch = function') < workerCode.indexOf('await import(') && /isSameOrigin\(vendor\(''\)\)/.test(workerCode) && workerCode.includes("numThreads = 1"));
  ok('handwriting files: model, engine and their licences are bundled', ['accuscan/model.onnx', 'accuscan/LICENSE', 'onnxruntime/ort.wasm.min.mjs', 'onnxruntime/ort-wasm-simd-threaded.mjs', 'onnxruntime/ort-wasm-simd-threaded.wasm', 'onnxruntime/LICENSE', 'onnxruntime/ThirdPartyNotices.txt'].every(f => fs.existsSync(`${R}/vendor/${f}`)));
  const vendorScript = fs.readFileSync(new URL('../scripts/vendor.mjs', import.meta.url), 'utf8');
  const viteConfig = fs.readFileSync(new URL('../vite.config.mjs', import.meta.url), 'utf8');
  ok('handwriting files: npm run vendor keeps the AccuScan folder, and the build copies the worker and its helpers', /const KEEP = \['accuscan'\]/.test(vendorScript) && viteConfig.includes("['handwritingWorker.js', 'handwritingLines.js']"));

  // The handwriting reader's lines as a scan result: every line to check, no icons, and it says which reader read it.
  const ocr = await import(`${R}/modules/mod04-ocr/ocrWorker.js`);
  const result = ocr.handwritingResult({ lines: [{ text: 'call Juniper', confidence: 80 }, { text: '555 0119', confidence: 60 }], boxes: [] });
  ok('handwriting result: every line marked to check, confidence averaged, reader named', result.lowConfidence === true && result.reader === 'handwriting' && result.confidence === 70
    && result.text === 'call Juniper\n555 0119' && result.lines.every(l => l.lowConfidence === true && l.icon === null && Array.isArray(l.alts)), JSON.stringify(result));
}

// Handwriting on real paper (raven575's phone tests, 2026-12-04; fix plan yes 2026-12-05 01:48 UTC): ruled and margin
// lines come out before the lines of writing are found, the page is found inside a dark frame, lines whose tails touch
// are cut apart, and a weak reading is tried turned a quarter.
{
  const hw = await import(`${R}/modules/mod04-ocr/handwritingLines.js`);
  const ocr = await import(`${R}/modules/mod04-ocr/ocrWorker.js`);
  const W = 800, H = 400;
  const blank = (v = 235) => new Uint8Array(W * H).fill(v);
  const fill = (pic, x0, y0, x1, y1, v = 20) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) pic[y * W + x] = v; };
  const word = (pic, x0, x1, y0, y1) => { for (let x = x0; x < x1; x += 20) fill(pic, x, y0, x + 12, y1); };

  // A legal pad: ruled lines every 60 px, tilted (1 px down every 120 px across), 2 px thick and dark enough to count as ink,
  // a margin line down the page, and three lines of writing sitting on the ruled lines.
  const pad = blank();
  for (let r = 40; r < H; r += 60) for (let x = 0; x < W; x++) { const y = r + Math.floor(x / 120); if (y + 1 < H) { pad[y * W + x] = 90; pad[(y + 1) * W + x] = 90; } }
  fill(pad, 100, 0, 102, H, 80);
  word(pad, 130, 520, 72, 98); word(pad, 130, 420, 132, 158); word(pad, 130, 640, 192, 218);
  const padLines = hw.findHandwritingLines(pad, W, H);
  ok('lined paper: the ruled and margin lines are taken out and the three written lines found', padLines.length === 3
    && padLines.every(b => b.x0 >= 120 && b.x1 <= 660 && b.y1 - b.y0 < 40), JSON.stringify(padLines));
  const cleaned = hw.cleanPage(pad, W, H);
  ok('lined paper: a ruled line between words is painted over with the paper, and the margin line is not ink', cleaned.gray[(160 + Math.floor(700 / 120)) * W + 700] > 200 && cleaned.ink[300 * W + 101] === 0,
    `${cleaned.gray[(160 + Math.floor(700 / 120)) * W + 700]} ${cleaned.ink[300 * W + 101]}`);
  const runs = hw.findRuledLines(hw.localInk(pad, W, H, hw.localMean(pad, W, H, 27)), W, H, { x0: 0, y0: 0, x1: W, y1: H });
  ok('lined paper: a tilted ruled line is followed all the way across, the writing is not', runs[(40 + 6) * W + 790] === 1 && runs[85 * W + 135] === 0);

  // A note photographed on a dark desk (or an iPad's frame): the page is found, and two lines of writing on it.
  const desk = blank(30);
  fill(desk, 150, 60, 650, 360, 235);
  word(desk, 200, 560, 120, 150); word(desk, 200, 480, 200, 230);
  const deskPage = hw.findPage(desk, W, H);
  ok('dark frame: the page is found inside it', deskPage.found === true && Math.abs(deskPage.x0 - 150) <= 8 && Math.abs(deskPage.x1 - 650) <= 8 && Math.abs(deskPage.y0 - 60) <= 8, JSON.stringify(deskPage));
  const deskLines = hw.findHandwritingLines(desk, W, H);
  ok('dark frame: the two lines of writing are found, not the frame', deskLines.length === 2 && deskLines.every(b => b.x0 >= 190 && b.x1 <= 570), JSON.stringify(deskLines));

  // Ink touching the page's edge (a corner of the frame inside a tilted page's box) is dropped; writing inside stays.
  // A page lying inside the photo, 20 px in, with a corner of the frame in its box; and a page filling the photo, where
  // writing that runs off the photo's edge stays.
  const edge = new Uint8Array(W * H);
  for (let y = 300; y < 380; y++) for (let x = 20; x < 400 - y; x++) edge[y * W + x] = 1;
  for (let y = 300; y < 340; y++) edge[y * W + 700] = 1;
  for (let x = 300; x < 340; x++) edge[150 * W + x] = 1;
  const runOff = Uint8Array.from(edge);
  hw.dropEdgeInk(edge, W, { x0: 20, y0: 20, x1: W - 20, y1: H - 20 });
  ok('page edge: ink touching an edge of the page inside the photo is dropped, writing inside the page is kept', edge[379 * W + 20] === 0 && edge[320 * W + 50] === 0 && edge[150 * W + 320] === 1 && edge[320 * W + 700] === 1);
  hw.dropEdgeInk(runOff, W, { x0: 20, y0: 0, x1: W, y1: H });
  ok('page edge: a page edge at the photo\'s own edge is skipped (writing may run off it)', runOff[379 * W + 20] === 0 && runOff[150 * W + 320] === 1 && runOff[320 * W + 700] === 1);

  // Two lines whose tails touch make one band that is cut apart at its faintest row; one tall line is not cut.
  const tails = blank();
  word(tails, 100, 600, 60, 100); word(tails, 100, 600, 108, 148); word(tails, 100, 600, 200, 240);
  for (let x = 110; x < 600; x += 80) fill(tails, x, 100, x + 3, 108);
  const tailLines = hw.findHandwritingLines(tails, W, H);
  ok('touching lines: two lines joined by their tails are cut apart', tailLines.length === 3 && tailLines[0].y1 <= 104 && tailLines[1].y0 >= 100, JSON.stringify(tailLines));
  const tall = blank();
  word(tall, 100, 600, 60, 100); word(tall, 100, 600, 160, 216);
  const tallLines = hw.findHandwritingLines(tall, W, H);
  ok('touching lines: a taller line with no gap in it stays one line', tallLines.length === 2 && tallLines[1].y0 === 160 && tallLines[1].y1 === 216, JSON.stringify(tallLines));

  // Quarter turns: a weak handwriting reading (nothing, one line, or unsure) is tried turned; a strong one is kept.
  const strong = { lines: [{ text: 'Juniper Vale', confidence: 92 }, { text: '555 0119', confidence: 95 }], boxes: [] };
  const unsure = { lines: [{ text: 'pe Ei', confidence: 40 }, { text: 'iatens', confidence: 45 }], boxes: [] };
  ok('handwriting turns: the score counts letters and digits, weighted by sureness', Math.abs(ocr.handwritingScore(strong) - (11 * 0.92 + 7 * 0.95)) < 1e-9 && ocr.handwritingScore(null) === 0);
  ok('handwriting turns: tried for nothing read, one line or an unsure reading, not for a strong one',
    ocr.shouldTryHandwritingTurns(null) && ocr.shouldTryHandwritingTurns({ lines: [strong.lines[0]], boxes: [] }) && ocr.shouldTryHandwritingTurns(unsure) && !ocr.shouldTryHandwritingTurns(strong));
}

// raven575's phone run (2026-12-07): a clear two-column staffing card (contact lines left, a bulleted services list right)
// read almost word for word but filled the wrong fields. A made-up card in the same layout, with the same reading slips
// (logo's first letters lost, a company word's first letter lost, phone beside a misread web icon, town left on the
// street line, ZIP 9 read as 3). No real names, numbers or addresses.
{
  const order = await import(`${R}/modules/mod04-ocr/readingOrder.js`);
  const box = (x0, y0, x1, y1) => ({ x0, y0, x1, y1 });
  const ln = (text, x0, y0, x1) => ({ text, bbox: box(x0, y0, x1, y0 + 20) });
  // Tesseract hands the lines back row by row across both columns
  const rows = [ln('Point', 20, 20, 300), ln('SERVICES INCLUDE:', 420, 20, 700), ln('TAFFING PARTNERS', 20, 60, 330), ln('Light Industrial', 440, 60, 640),
    ln('616.555.0142', 60, 100, 260), ln('Temporary or Contract', 440, 100, 700), ln('grandrapidsmi@nexpointstaff.com', 60, 140, 380), ln('Evaluation Hire', 440, 140, 620),
    ln('4410 Maple Court Suite B Grand Rapids', 60, 180, 390), ln('Direct Hire', 440, 180, 580), ln('MI 43503', 60, 220, 160), ln('Office Services', 440, 220, 620)];
  const ordered = order.columnOrder(rows);
  ok('12-07 reading order: two columns side by side are read one at a time, left first, each line marked with its column',
    ordered.map(l => l.text).join('|') === 'Point|TAFFING PARTNERS|616.555.0142|grandrapidsmi@nexpointstaff.com|4410 Maple Court Suite B Grand Rapids|MI 43503|SERVICES INCLUDE:|Light Industrial|Temporary or Contract|Evaluation Hire|Direct Hire|Office Services'
    && ordered.slice(0, 6).every(l => l.column === 0) && ordered.slice(6).every(l => l.column === 1), ordered.map(l => `${l.column}:${l.text}`).join(' | '));
  const single = [ln('Jane Doe', 20, 20, 300), ln('Sales Manager', 20, 60, 280), ln('616.555.0140', 20, 100, 260), ln('jane@example.com', 20, 140, 330)];
  ok('12-07 reading order: a card with one column keeps its order and no column marks', order.columnOrder(single).map(l => l.text).join('|') === single.map(l => l.text).join('|') && order.columnOrder(single).every(l => l.column === undefined));
  const footer = [...rows.slice(0, 8), ln('4410 Maple Court, Grand Rapids, MI 49503 - open weekdays', 20, 400, 700)];
  ok('12-07 reading order: a line across both columns stays below them', order.columnOrder(footer).pop().text.startsWith('4410 Maple Court, Grand'));
  const wd = (w, h) => ({ text: 'word', bbox: box(0, 0, w, h) });
  ok('12-07 direction: words taller than wide mean the text runs sideways; short marks do not count',
    order.isSideways({ words: [wd(10, 50), wd(12, 60), wd(50, 10)] }) && !order.isSideways({ words: [wd(50, 10), wd(60, 12), { text: 'I', bbox: box(0, 0, 4, 20) }] }) && order.sidewaysShare({}) === 0);

  const sense = await import(`${R}/modules/mod05-form/cardSense.js`);
  const zt = await import(`${R}/modules/mod05-form/zipTowns.js`);
  const { ContactFormMapper } = await import(`${R}/modules/mod05-form/formMapper.js`);
  const fm = new ContactFormMapper();
  fm.setZipTowns(zt.parseZipTowns(`Grand Rapids,MI\n${(49503).toString(36)}:0`));
  const L = (text, column, icon = null) => ({ text, icon, column });
  const card = [L('Point', 0), L('TAFFING PARTNERS', 0), L('616.555.0142', 0, 'web'), L('grandrapidsmi@nexpointstaff.com', 0, 'web'),
    L('nexpointstaff.com/grandrapidsmi', 0), L('4410 Maple Court Suite B Grand Rapids', 0, 'fax'), L('MI 43503', 0),
    L('SERVICES INCLUDE:', 1), L('Light Industrial', 1), L('Temporary or Contract', 1), L('Evaluation Hire', 1, 'fax'), L('Direct Hire', 1, 'fax'),
    L('Office Services', 1, 'web'), L('Full-Time', 1), L('Professional', 1), L('Skilled Trades', 1)];
  const read = fm.classifyLines(card);
  const role = (t) => (read.find(l => l.text === t) || {}).role;
  const { fields } = fm.buildFields(read);
  ok('12-07 card: the services list goes to Notes, never to the name or the company', ['SERVICES INCLUDE:', 'Light Industrial', 'Office Services', 'Skilled Trades'].every(t => role(t) === 'notes') && !fields.firstName && !fields.lastName,
    read.map(l => `${l.role}:${l.text}`).join(' | '));
  ok('12-07 card: the company is the logo spelled as the domain has it, with the words under it ("Point" + "TAFFING PARTNERS")', fields.organization === 'Nexpoint Staffing Partners', fields.organization);
  ok('12-07 card: a phone number beside a misread web icon is a phone, never a web address', JSON.stringify(fields.phones) === JSON.stringify([{ type: 'work', value: '+1 (616) 555-0142' }]) && fields.websites.length === 1 && fields.websites[0].value === 'nexpointstaff.com/grandrapidsmi', JSON.stringify([fields.phones, fields.websites]));
  ok('12-07 card: the email keeps its own domain (never joined to the phone number)', fields.emails.length === 1 && fields.emails[0].value === 'grandrapidsmi@nexpointstaff.com', JSON.stringify(fields.emails));
  ok('12-07 card: the town comes off the street line and the ZIP one digit off is put back by its town', fields.street === '4410 Maple Court' && fields.unitType === 'Suite' && fields.unitNumber === 'B'
    && fields.city === 'Grand Rapids' && fields.state === 'MI' && fields.zip === '49503' && /ZIP read as 43503/.test((read.find(l => l.role === 'cityStateZip') || {}).check || ''), JSON.stringify(fields));
  ok('12-07 card: the reading makes sense (score 100)', sense.readingSense(read).score === 100 && !sense.needsReread(read), JSON.stringify(sense.readingSense(read)));
  // The same card read with no column marks but its bullets kept
  const bullets = fm.classifyLines([L('Nexpoint'), L('616.555.0142', undefined, 'phone'), L('• Light Industrial'), L('• Direct Hire'), L('• Office Services'), L('hello@nexpointstaff.com')]);
  ok('12-07 card: three or more bulleted lines are a list too, kept in Notes without their bullets', bullets.filter(l => l.role === 'notes').map(l => l.text).join('|') === 'Light Industrial|Direct Hire|Office Services', bullets.map(l => `${l.role}:${l.text}`).join(' | '));

  ok('12-07 helpers: a lost first letter of a company word comes back in the line\'s case', sense.repairCompanyWord('MPLOYMENT') === 'EMPLOYMENT' && sense.repairCompanyWord('taffing') === 'staffing' && sense.repairCompanyWord('Partners') === 'Partners' && sense.repairCompanyWord('Maple') === 'Maple');
  ok('12-07 helpers: a logo word grows only from the start of the domain, three letters at most', sense.growFromDomain('Point', 'nexpointstaff') === 'Nexpoint' && sense.growFromDomain('Staff', 'nexpointstaff') === 'Staff' && sense.growFromDomain('Point', 'point') === 'Point');
  ok('12-07 helpers: the town is split off a street line only after its street word or unit',
    JSON.stringify(sense.splitTownOffStreet('4410 Maple Court Suite B Grand Rapids')) === JSON.stringify({ street: '4410 Maple Court Suite B', city: 'Grand Rapids' })
    && JSON.stringify(sense.splitTownOffStreet('12 Elm Street Springfield')) === JSON.stringify({ street: '12 Elm Street', city: 'Springfield' })
    && sense.splitTownOffStreet('4410 Maple Court Suite B') === null && sense.splitTownOffStreet('Grand Rapids MI') === null);
  const table = zt.parseZipTowns(`Grand Rapids,MI|Lakeview,OH\n${(43503).toString(36)}:1 ${(49503 - 43503).toString(36)}:0`);
  ok('12-07 helpers: a ZIP is put back only when one slip fits both the state and the town',
    JSON.stringify(sense.fixZipByTown(table, { city: 'Grand Rapids', state: 'MI', zip: '43503' })) === JSON.stringify({ zip: '49503', fixed: true })
    && !sense.fixZipByTown(table, { city: 'Elsewhere', state: 'MI', zip: '43503' }).fixed && !sense.fixZipByTown(null, { city: 'Grand Rapids', state: 'MI', zip: '43503' }).fixed);
  ok('12-07 sense: the phone run\'s mix-up scores low and asks for a second read', sense.needsReread([{ text: 'Light Industrial', role: 'name' }, { text: '616.555.0142', role: 'website' }, { text: 'Office Services', role: 'organization' }, { text: 'Temporary or Contract', role: 'ignore' }, { text: 'Evaluation Hire', role: 'ignore' }, { text: 'Skilled Trades', role: 'ignore' }]),
    JSON.stringify(sense.readingSense([{ text: '616.555.0142', role: 'website' }])));
}

{
  // Real cards in the lab's Card Inbox, 12-08 (made-up stand-ins): names lost to marks at the line's edges, a company
  // whose domain is its first letters, web endings misread, and no web address printed at all.
  const fm = new (await import(`${R}/modules/mod05-form/formMapper.js`)).ContactFormMapper();
  const m = await import(`${R}/modules/mod05-form/formMapper.js`);
  const L = (text) => ({ text, icon: null });
  const roleOf = (read, t) => (read.find(l => l.text === t) || {}).role;
  ok('12-08: marks at a line\'s edges come off; a phone number\'s "(" and marks inside stay',
    m.edgeMarks('{ Dana Whitlock |') === 'Dana Whitlock' && m.edgeMarks('! Dana Whitlock &') === 'Dana Whitlock' && m.edgeMarks('(616) 555-0101') === '(616) 555-0101' && m.edgeMarks('Acme\\Works') === 'Acme\\Works');
  for (const raw of ['{ Dana Whitlock |', '! Dana Whitlock &', '| Dana Whitlock', 'Dana Whitlock }']) {
    const read = fm.classifyLines([L('Care Coordinator'), L(raw), L('dana@brhomecare.com')]);
    ok(`12-08: a name wrapped in marks ("${raw}") is the name`, read.some(l => l.role === 'name' && l.text === 'Dana Whitlock'), read.map(l => `${l.role}:${l.text}`).join(' | '));
  }
  const acro = fm.classifyLines([L('Dana Whitlock'), L('Blue Ridge Home Care'), L('dana@brhomecare.com')]);
  ok('12-08: a company whose domain is its first letters then the rest ("Blue Ridge Home Care", brhomecare) is the company', roleOf(acro, 'Blue Ridge Home Care') === 'organization', acro.map(l => `${l.role}:${l.text}`).join(' | '));
  const acro2 = fm.classifyLines([L('Dana Whitlock'), L('Second Wave Recovery'), L('info@swr.org')]);
  ok('12-08: a company whose domain is only its first letters (swr) is the company', roleOf(acro2, 'Second Wave Recovery') === 'organization', acro2.map(l => `${l.role}:${l.text}`).join(' | '));
  const no = fm.classifyLines([L('Dana Whitlock'), L('Open Every Day'), L('dana@brhomecare.com')]);
  ok('12-08: a line whose first letters do not spell the domain stays out of the company (12-09: and "Open ..." is never offered as one)', roleOf(no, 'Open Every Day') !== 'organization', no.map(l => `${l.role}:${l.text}`).join(' | '));
  ok('12-08: web endings the reader slipped on are put back',
    m.repairWebSlips('brhomecare.corn') === 'brhomecare.com' && m.repairWebSlips('brhomecare.c0m') === 'brhomecare.com' && m.repairWebSlips('www brhomecare.com') === 'www.brhomecare.com'
    && m.repairWebSlips('brhomecare,com') === 'brhomecare.com' && m.repairWebSlips('brhomecare. com') === 'brhomecare.com' && m.repairWebSlips('Acme Inc, comes') === 'Acme Inc, comes');
  const slip = fm.buildFields(fm.classifyLines([L('Dana Whitlock'), L('www.brhomecare.corn')])).fields;
  ok('12-08: a web address read as ".corn" is the website', slip.websites.length === 1 && slip.websites[0].value === 'www.brhomecare.com', JSON.stringify(slip.websites));
  const offered = fm.classifyLines([L('Dana Whitlock'), L('dana@brhomecare.com')]);
  const site = offered.find(l => l.role === 'website');
  ok('12-08: no web address printed: the email\'s company domain is offered as the website, marked to check', site && site.text === 'brhomecare.com' && /email address/.test(site.check || ''), JSON.stringify(offered));
  ok('12-08: a free mail domain (gmail) is never offered as a website', !fm.classifyLines([L('Dana Whitlock'), L('dana@gmail.com')]).some(l => l.role === 'website'));
  ok('12-08: a printed web address is kept and nothing is added', fm.classifyLines([L('dana@brhomecare.com'), L('brhomecare.com/team')]).filter(l => l.role === 'website').length === 1);
}

{
  // The read report (raven575 12-08): what the first reading made of a made-up card against the lines as fixed.
  const rr = await import(`${R}/modules/mod04-ocr/readReport.js`);
  const first = [{ text: '{ Dana Whitlock |', role: 'ignore' }, { text: 'Blue Ridge Home Care', role: 'organization' }, { text: '616.555.0101', role: 'website' },
    { text: 'dana@brhornecare.com', role: 'email' }, { text: 'Open Every Day', role: 'jobTitle' }];
  const fixed = [{ text: 'Dana Whitlock', role: 'name' }, { text: 'Blue Ridge Home Care', role: 'organization' }, { text: '616.555.0101', role: 'phoneWork' },
    { text: 'dana@brhomecare.com', role: 'email' }, { text: 'brhomecare.com', role: 'website' }];
  const rep = rr.readReport(first, fixed, { at: '2026-12-08T22:00:00Z' });
  const by = Object.fromEntries(rep.fields.map(f => [f.field, f]));
  ok('read report: right, wrong box, off by N characters, missing and cleared, field by field',
    by.company.result === 'right' && by.phone.result === 'wrongBox' && by.phone.readAs === 'website' && by.email.result === 'off' && by.email.charsOff === 2
    && by.name.result === 'wrongBoxOff' && by.name.readAs === 'ignore' && by.web.result === 'missing' && rep.cleared.length === 1 && rep.cleared[0].field === 'title'
    && rep.summary.fields === 5 && rep.summary.right === 1 && rep.summary.allRight === false, JSON.stringify(rep));
  const text = JSON.stringify(rep);
  ok('read report: without the words switch no word of the card is in it (shapes only)', !/Dana|Whitlock|Ridge|brhomecare|555|Every/i.test(text) && by.email.shapeFixed === 'aaaa@aaaaaaaaaa.aaa' && by.phone.shapeFixed === '999.999.9999', text);
  const withWords = rr.readReport(first, fixed, { words: true });
  ok('read report: with the words switch the card\'s words are in it', withWords.words === true && withWords.fields.find(f => f.field === 'email').read === 'dana@brhornecare.com');
  ok('read report: a card read fully right says so', rr.readReport([{ text: 'Dana Whitlock', role: 'name' }], [{ text: 'Dana Whitlock', role: 'name' }]).summary.allRight === true);
  ok('read report: the file name holds the time only', rr.reportFileName('2026-12-08T22:00:00.000Z') === 'vcge-read-report-2026-12-08-22-00-00.json');
}

{
  // Round 2 from the 12-08 miss shapes (made-up stand-ins): credentials after a name, a company that is not its domain,
  // a capitals name low on a busy card, and handles whose @ was misread. Bird photo (no company) must stay without one.
  const m = await import(`${R}/modules/mod05-form/formMapper.js`);
  const fm = new m.ContactFormMapper();
  const L = (text, size) => ({ text, icon: null, size });
  const show = (r) => r.map(l => `${l.role}:${l.text}`).join(' | ');
  const cred = fm.classifyLines([L('{ Dana Whitlock, MA, LPC, NCC !'), L('(616) 555-0101'), L('dana@calmminds.org')]);
  const credFields = fm.buildFields(cred).fields;
  ok('12-09: a name with credentials after a comma is the name, credentials kept as the suffix',
    cred[0].role === 'name' && cred[0].text === 'Dana Whitlock, MA, LPC, NCC' && credFields.firstName === 'Dana' && credFields.lastName === 'Whitlock' && credFields.nameSuffix === 'MA, LPC, NCC', show(cred) + JSON.stringify(credFields).slice(0, 160));
  ok('12-09: "Jane Roe, PhD" and a plain "Jane Roe" still parse as before', fm.buildFields(fm.classifyLines([L('Jane Roe, PhD')])).fields.nameSuffix === 'PhD' && fm.buildFields(fm.classifyLines([L('Jane Roe')])).fields.lastName === 'Roe');
  const co = fm.classifyLines([L('Calm Minds Counseling', 30), L('Dana Whitlock', 20), L('Open Every Day', 10), L('(616) 555-0101', 10), L('dana@cmhealth.org', 10)]);
  const coLine = co.find(l => l.role === 'organization');
  ok('12-09: a company line that is not its domain is offered (largest plain line), marked to check', coLine && coLine.text === 'Calm Minds Counseling' && /company/.test(coLine.check || ''), show(co));
  const noSize = fm.classifyLines([L('Dana Whitlock'), L('Calm Minds'), L('dana@cmhealth.org')]);
  ok('12-09: without sizes the first plain word line left is offered as the company', (noSize.find(l => l.role === 'organization') || {}).text === 'Calm Minds', show(noSize));
  const bird = fm.classifyLines([L('Dana Whitlock'), L('(616) 555-0101'), L('dana.w@gmail.com')]);
  ok('12-09: a card with no company domain gets no company offered (Bird photo has none)', !bird.some(l => l.role === 'organization'), show(bird));
  const busy = [L('CALM'), L('MINDS'), L('Counseling for families'), L('Open Monday to Friday'), L('Walk-ins welcome'), L('Parking at the back'), L('Main office'), L('(616) 555-0101'), L('dana@calmminds.org'), L('calmminds.org'), L('DANA WHITLOCK')];
  const busyRead = fm.classifyLines(busy);
  ok('12-09: a capitals name low on a busy card is still the name', (busyRead.find(l => l.role === 'name') || {}).text === 'DANA WHITLOCK', show(busyRead));
  ok('12-09: a handle with its @ misread (©, (@, "@ ") is the website', ['©Jane__Doe', '(@Jane__Doe', '@ Jane__Doe'].every(t => (fm.classifyLines([L('Dana Whitlock'), L(t)]).find(l => l.role === 'website') || {}).text === '@Jane__Doe') && m.repairHandle('(@ana') === '@ana');
}

// The held photo as binary (HQ-0479 f1, MOD03 photoUrl.js)
{
  const { isBlobUrl, isPhotoUrl, dataUrlToBlob, toPhotoUrl, releasePhotoUrl } = await import(`${R}/modules/mod03-camera/photoUrl.js`);
  ok('f1: the crop step shows only blob: URLs and data: images (no web address, script or markup)', isPhotoUrl('blob:http://x/1') && isPhotoUrl('data:image/png;base64,AA') && !isPhotoUrl('javascript:alert(1)') && !isPhotoUrl('https://example.com/a.png') && !isPhotoUrl('data:text/html,<b>') && !isPhotoUrl(null));
  const png = 'data:image/png;base64,' + Buffer.from([137, 80, 78, 71, 1, 2, 3]).toString('base64');
  const blob = dataUrlToBlob(png);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  ok('f1: a data URL becomes a Blob of its own bytes and type, with no fetch', blob.type === 'image/png' && bytes.length === 7 && bytes[0] === 137 && bytes[6] === 3);
  ok('f1: a plain (not base64) data URL keeps its text', (await dataUrlToBlob('data:text/plain,a%20b').text()) === 'a b');
  const url = toPhotoUrl(png);
  ok('f1: the photo is held as a blob: URL; anything else is kept as it is', isBlobUrl(url) && toPhotoUrl(url) === url && toPhotoUrl('') === '' && toPhotoUrl(null) === null && !isBlobUrl(png));
  const revoked = []; const keep = URL.revokeObjectURL; URL.revokeObjectURL = (u) => { revoked.push(u); keep.call(URL, u); };
  releasePhotoUrl(url); releasePhotoUrl(png); releasePhotoUrl(null);
  URL.revokeObjectURL = keep;
  ok('f1: releasing lets go of blob: URLs only', revoked.length === 1 && revoked[0] === url);
}

// The photo meter (HQ-0479 m1 dpi meter + m2 stage timer, MOD03 photoMeter.js) and its place in the read report
{
  const { photoMeter, cleanMeter } = await import(`${R}/modules/mod03-camera/photoMeter.js`);
  const { readReport } = await import(`${R}/modules/mod04-ocr/readReport.js`);
  const quad = [{ x: 100, y: 100 }, { x: 1150, y: 100 }, { x: 1150, y: 700 }, { x: 100, y: 700 }];   // card 1050 px long
  const cam = photoMeter({ shot: { source: 'camera', frames: 21.4, blended: 1, burstMs: 903.7, watchDpi: 271.2, lenses: 3, label: 'Back Camera', deviceId: 'abc' }, corners: quad, touched: true, width: 1920, height: 1080 });
  ok('m1: on the card, dpi is the card\'s long side over 3.5 in (1050 px = 300 dpi), not the photo\'s', cam.cardPx === 1050 && cam.dpi === 300 && cam.under300 === false && cam.onCard === true, JSON.stringify(cam));
  ok('m1/m2: the shot\'s numbers come along rounded (frames, burst ms, watch dpi, lens count)', cam.source === 'camera' && cam.frames === 21 && cam.burstMs === 904 && cam.watchDpi === 271 && cam.lenses === 3);
  ok('m1: no camera name or device id ever rides along (Vault HQ-0481)', !JSON.stringify(cam).includes('Back') && !('deviceId' in cam) && !('label' in cam));
  const up = photoMeter({ shot: { source: 'upload' }, corners: quad, touched: false, width: 800, height: 450 });
  ok('m1: corners not on the card = the whole photo is read, so its long side counts (800 px = 229 dpi, under 300)', up.source === 'upload' && up.cardPx === 800 && up.dpi === 229 && up.under300 === true && !('frames' in up));
  ok('m1: an odd source word, text or a negative number is dropped', JSON.stringify(cleanMeter({ source: 'x', frames: -1, dpi: '300', readMs: 1234.4, under300: 'no' })) === '{"readMs":1234}' && cleanMeter(null) === null);
  const lines = [{ text: 'Dana Whitlock', role: 'name' }];
  const withMeter = readReport(lines, lines, { at: 'T', capture: cam });
  ok('m1/m2: the read report carries the meter only when given', withMeter.capture && withMeter.capture.dpi === 300 && !('capture' in readReport(lines, lines, { at: 'T' })));
}

// raven575's phone run (2026-12-15): a logo of two bars left of the name and pronoun lines was read as a "T" in front of
// both ("T Dane Grams", "T he/him/his"). "T" is a real label letter ("T 555..."), so it was kept. Made-up card lines.
{
  const det = await import(`${R}/modules/mod04-ocr/iconDetector.js`);
  ok('12-15 stray T: only a phone, email or web line takes a label letter',
    det.takesLabel('555 201 0147') && det.takesLabel('rowan@example.org') && det.takesLabel('example.org/join') && det.takesLabel('www.example.org')
    && !det.takesLabel('Rowan Ellery') && !det.takesLabel('he/him/his') && !det.takesLabel('Vice President, Outreach') && !det.takesLabel('Suite 12'));
  const W = 1000, H = 400, gray = new Uint8Array(W * H).fill(255);   // a blank page: no icon or label shape to find
  const box = (x0, y0, x1, y1) => ({ x0, y0, x1, y1 });
  const w = (text, x0, y0, x1, confidence = 90) => ({ text, confidence, bbox: box(x0, y0, x1, y0 + 20) });
  const line = (...words) => ({ text: words.map(x => x.text).join(' '), words, bbox: box(words[0].bbox.x0, words[0].bbox.y0, words[words.length - 1].bbox.x1, words[0].bbox.y0 + 20) });
  const got = det.detectLineIcons(gray, W, H, [
    line(w('T', 100, 20, 112), w('Rowan', 140, 20, 220), w('Ellery', 228, 20, 300)),
    line(w('T', 100, 60, 112), w('she/her/hers', 140, 60, 300)),
    line(w('T', 100, 100, 112), w('555-201-0147', 140, 100, 300)),
    line(w('E', 100, 140, 112), w('rowan@example.org', 140, 140, 340)),
    line(w('T.', 100, 180, 116), w('Rowan', 140, 180, 220))
  ], []).map(l => l.text);
  ok('12-15 stray T: dropped before a name and a pronoun line, kept before a phone and an email, "T." (an initial) kept',
    got.join('|') === 'Rowan Ellery|she/her/hers|T 555-201-0147|E rowan@example.org|T. Rowan', got.join('|'));
  const alone = det.detectLineIcons(gray, W, H, [
    line(w('T', 100, 20, 112)), line(w('Rowan', 140, 20, 220), w('Ellery', 228, 20, 300)),
    line(w('M', 100, 60, 112)), line(w('555-201-0148', 140, 60, 300))
  ], []).map(l => l.text).filter(Boolean);
  ok('12-15 stray T: a lone "T" read as its own line is not glued onto the name beside it, an "M" still goes on its phone',
    alone.join('|') === 'Rowan Ellery|M 555-201-0148', alone.join('|'));
}

// raven575's phone run (2026-12-15), rest of the card: the company's words stacked one to a line left of the contact
// lines ("HUMAN" / "RIGHTS" / "CAMPAIGN"), each on the same row as an email or web line. Made-up names and domains.
{
  const order = await import(`${R}/modules/mod04-ocr/readingOrder.js`);
  const box = (x0, y0, x1, y1) => ({ x0, y0, x1, y1 });
  const w = (text, x0, y0, x1) => ({ text, bbox: box(x0, y0, x1, y0 + 20) });
  const line = (...ws) => ({ text: ws.map(x => x.text).join(' '), words: ws, bbox: box(ws[0].bbox.x0, ws[0].bbox.y0, ws[ws.length - 1].bbox.x1, ws[0].bbox.y0 + 20) });
  const split = order.splitWideGaps([line(w('HARBOR', 20, 100, 120), w('@', 300, 100, 316), w('rowan.ellery@hrcoalition.org', 324, 100, 600)),
    line(w('Tel', 300, 140, 340), w('555-201-0147', 420, 140, 560)), line(w('Director,', 300, 180, 400), w('Outreach', 410, 180, 500))]);
  ok('12-15 wide gap: a logo word and a contact line on one row become two lines; a label and its value, and a normal line, stay whole',
    split.map(l => l.text).join('|') === 'HARBOR|@ rowan.ellery@hrcoalition.org|Tel 555-201-0147|Director, Outreach' && split[1].bbox.x0 === 300 && split[1].words.length === 2, split.map(l => l.text).join('|'));
  ok('12-15 wide gap: lines without word boxes pass through', order.splitWideGaps([{ text: 'Rowan Ellery' }])[0].text === 'Rowan Ellery');

  const fm = await import(`${R}/modules/mod05-form/formMapper.js`);
  const mapper = new fm.ContactFormMapper();
  const fill = (texts) => { const lines = mapper.classifyLines(texts.map(text => ({ text }))); return { lines, f: mapper.buildFields(lines).fields }; };
  for (const glued of ['HARBOR @ rowan.ellery@hrcoalition.org', 'HARBOR@rowan.ellery@hrcoalition.org']) {
    const { f } = fill(['Rowan Ellery', glued]);
    ok(`12-15 email: a logo word glued in front by a misread icon is not taken for the user name (${glued})`, f.emails.length === 1 && f.emails[0].value === 'rowan.ellery@hrcoalition.org', JSON.stringify(f.emails));
  }
  ok('12-15 email: spaces around the @ are still mended', fill(['Rowan Ellery', 'rowan.ellery @ hrcoalition.org']).f.emails[0].value === 'rowan.ellery@hrcoalition.org');
  const stacked = fill(['Rowan Ellery', 'Director, Outreach', 'HARBOR', 'RIVERS', 'COALITION', '555-201-0147', 'rowan.ellery@hrcoalition.org', 'hrcoalition.org/join']);
  ok('12-15 company: one word to a line that spells the domain by first letters is one company line',
    stacked.f.organization === 'Harbor Rivers Coalition' && stacked.lines.filter(l => /^(RIVERS|COALITION)$/.test(l.text)).every(l => l.role === 'ignore'), stacked.f.organization);
  ok('12-15 company: two words that spell the domain whole beat the first word alone', fill(['Rowan Ellery', 'NORTH', 'WIND', 'rowan@northwind.com']).f.organization === 'North Wind');
}

// Pronouns (raven575, 2026-12-15: "we also need a spot for pronouns"): read off the card, a Details field, and in the
// .vcf as PRONOUNS plus the first line of the note (most contact apps do not read PRONOUNS yet). Made-up names.
{
  const fm = await import(`${R}/modules/mod05-form/formMapper.js`);
  const mapper = new fm.ContactFormMapper();
  const fill = (texts) => { const lines = mapper.classifyLines(texts.map(text => ({ text }))); return { lines, f: mapper.buildFields(lines).fields }; };
  const a = fill(['Rowan Ellery', 'he/him/his', '555-201-0147']);
  ok('12-15 pronouns: a line of only pronouns is Pronouns and fills the field', a.lines[1].role === 'pronouns' && a.f.pronouns === 'he/him/his' && a.f.firstName === 'Rowan', JSON.stringify(a.f.pronouns));
  const b = fill(['Rowan Ellery (they/them)', 'rowan@northwind.com']);
  ok('12-15 pronouns: pronouns in brackets after the name come off the name line', b.f.firstName === 'Rowan' && b.f.lastName === 'Ellery' && b.f.pronouns === 'they/them', JSON.stringify([b.f.firstName, b.f.lastName, b.f.pronouns]));
  ok('12-15 pronouns: "Pronouns: She / Her" is tidied to she/her', fill(['Rowan Ellery', 'Pronouns: She / Her', '555-201-0147']).f.pronouns === 'she/her');
  const c = fill(['Rowan Ellery', 'Hers Truly Bakery', 'and/or', '555-201-0147']);
  ok('12-15 pronouns: a company with a pronoun word in it, and other slashed words, are not pronouns', !c.f.pronouns && c.lines.every(l => l.role !== 'pronouns'), JSON.stringify(c.lines.map(l => l.role)));
  ok('12-15 pronouns: Pronouns is a role the review offers', fm.LINE_ROLES.some(([k]) => k === 'pronouns'));
  const { formatVCard } = await import(`${R}/share/vcardFormatter.js`);
  const { CONTACT_FIELDS } = await import(`${R}/share/cardSchema.js`);
  const vcf = formatVCard({ firstName: 'Rowan', lastName: 'Ellery', pronouns: 'they/them', notes: 'met at the expo' });
  ok('12-15 pronouns: the .vcf has a PRONOUNS line and the note starts with them', /\nPRONOUNS:they\/them\r?\n/.test(vcf) && /\nNOTE:Pronouns: they\/them\\nmet at the expo/.test(vcf) && CONTACT_FIELDS.includes('pronouns'), vcf);
  ok('12-15 pronouns: no pronouns, no PRONOUNS line and the note as before', !/PRONOUNS/.test(formatVCard({ firstName: 'Rowan', notes: 'met at the expo' })) && /NOTE:met at the expo/.test(formatVCard({ firstName: 'Rowan', notes: 'met at the expo' })));
}

// Printed or handwritten, found by the app (raven575, 2026-12-15): the handwriting reader's reading of a mirrored card
// came back sure of itself and was junk; it must not count as writing. Made-up note text.
{
  const rq = await import(`${R}/modules/mod04-ocr/readingQuality.js`);
  ok('12-15 writing check: a real note counts as writing', rq.looksLikeWriting([{ text: 'Juniper Vale meets' }, { text: 'call 555 0119 today' }, { text: 'Tuesday at noon by the river' }, { text: 'juniper@example.org' }]));
  ok('12-15 writing check: letter shapes from a mirrored card do not', !rq.looksLikeWriting([{ text: 'S9IS5nI00 SIUSM' }, { text: 'Dniii9snipra to lotasvia' }, { text: 'IAIO-CCC (SIE) I+' }, { text: 'moz. bniiwrltion(Os9l55roQ. Siusm' }]));
  ok('12-15 writing check: a reading with fewer junk words has the higher share', rq.writingShare([{ text: 'Juniper Vale meets' }]) === 1 && rq.writingShare([{ text: 'AlniperV af mets' }]) === 0.5 && rq.writingShare([]) === 0);
  ok('12-15 writing check: nothing read is not writing', !rq.looksLikeWriting([]) && !rq.looksLikeWriting([{ text: '555 0119' }]));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
