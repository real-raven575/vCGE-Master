// Version stamp (raven575, 2026-12-31: "why doesn't the app version change?"; format 0.MMM.BB = milestone, then build).
// The repo holds only the milestone ("0.8.0": milestone 0.8, build not filled in). Every CI build runs
// `node scripts/stamp-version.mjs <build>` first, so the app, its installers and its Play release all say 0.8.<build>,
// with <build> the same CI run number Play already uses as the version code. A person raises the milestone by hand
// (0.8.0 -> 0.9.0) when a release adds features; nothing else is typed by hand.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

/** "0.8.0" + 883 -> "0.8.883": the milestone's first two parts, then the build. */
export function stampedVersion(version, build) {
  const m = /^(\d+)\.(\d+)\.\d+$/.exec(version);
  if (!m) throw new Error(`version must be x.y.z: ${version}`);
  if (!/^\d+$/.test(String(build)) || Number(build) < 1 || Number(build) > 65535) {
    throw new Error(`build must be a whole number from 1 to 65535: ${build}`);
  }
  return `${m[1]}.${m[2]}.${Number(build)}`;
}

/** Each version file and how to swap its version. A file the checkout left out is skipped. */
export const FILES = {
  'package.json': (t, v) => t.replace(/("version":\s*")[^"]+(")/, `$1${v}$2`),
  // npm writes the lock as 2-space JSON with a newline at the end, so a parse and rewrite keeps it byte for byte
  'package-lock.json': (t, v) => {
    const j = JSON.parse(t); j.version = v; if (j.packages?.['']) j.packages[''].version = v;
    return JSON.stringify(j, null, 2) + '\n';
  },
  'src-tauri/tauri.conf.json': (t, v) => t.replace(/("version":\s*")[^"]+(")/, `$1${v}$2`),
  'src-tauri/Cargo.toml': (t, v) => t.replace(/^(version = ")[^"]+(")/m, `$1${v}$2`),
  // cargo test --locked needs the lock file to agree with Cargo.toml
  'src-tauri/Cargo.lock': (t, v) => t.replace(/(name = "vcge"\r?\nversion = ")[^"]+(")/, `$1${v}$2`),
};

/** Stamps every version file under root; returns the new version. */
export function stamp(root, build, fs = { readFileSync, writeFileSync, existsSync }) {
  const base = JSON.parse(fs.readFileSync(root + 'src-tauri/tauri.conf.json', 'utf8')).version;
  const v = stampedVersion(base, build);
  for (const [file, swap] of Object.entries(FILES)) {
    if (!fs.existsSync(root + file)) continue;
    const before = fs.readFileSync(root + file, 'utf8');
    const after = swap(before, v);
    if (after === before && !before.includes(v)) throw new Error(`no version found in ${file}`);
    fs.writeFileSync(root + file, after);
  }
  return v;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const v = stamp(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), process.argv[2]);
  console.log(`Version stamped: ${v}`);
}
