// Builds the Mac app signed with the team's cloud-managed Developer ID and notarized, so it opens on any Mac.
// Needs an Apple Development certificate, the team's account in Xcode (Settings > Accounts), and a login saved once with:
//   xcrun notarytool store-credentials nerlo --apple-id <Apple ID> --team-id <team>
// Override the defaults with NOTARY_PROFILE and TEAM_ID.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { signAsync as codesign } from '@electron/osx-sign';
import { build } from 'electron-builder';

const PROFILE = process.env.NOTARY_PROFILE ?? 'nerlo';
const TEAM = process.env.TEAM_ID ?? 'FH8N4D6VMZ';
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit' });
const read = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8' });

// electron-builder would otherwise notarize by itself, before the Developer ID signature is in place.
for (const k of Object.keys(process.env)) if (/^APPLE_(ID|APP_SPECIFIC_PASSWORD|API_|KEYCHAIN)/.test(k)) delete process.env[k];

try { read('xcrun', 'notarytool', 'history', '--keychain-profile', PROFILE); }
catch { throw new Error(`The saved notarization login "${PROFILE}" did not work; see the top of this script.`); }
const identity = read('security', 'find-identity', '-v', '-p', 'codesigning').match(/([0-9A-F]{40}) "Apple Development/)?.[1];
if (!identity) throw new Error('No Apple Development certificate found; create one in Xcode > Settings > Accounts.');

const plist = (body) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>${body}</dict></plist>
`;

function notarize(file) {
  console.log(`  • notarizing ${basename(file)}`);
  const reply = JSON.parse(read('xcrun', 'notarytool', 'submit', file, '--keychain-profile', PROFILE, '--wait', '--output-format', 'json'));
  if (reply.status === 'Accepted') return;
  run('xcrun', 'notarytool', 'log', reply.id, '--keychain-profile', PROFILE);
  throw new Error(`Apple did not accept ${basename(file)}: ${reply.status}`);
}

// Apple keeps the Developer ID key, so codesign can't use it. Sign for development first (this sets the hardened runtime
// and entitlements), then Xcode's export replaces those signatures with the Developer ID.
async function sign(opts) {
  await codesign({ ...opts, identity });
  const app = opts.app;
  const info = (key) => read('plutil', '-extract', key, 'raw', join(app, 'Contents/Info.plist')).trim();
  const arch = read('lipo', '-archs', join(app, 'Contents/MacOS', info('CFBundleExecutable'))).trim();
  const tmp = mkdtempSync(join(tmpdir(), 'nerlo-sign-'));
  try {
    const archive = join(tmp, 'app.xcarchive');
    mkdirSync(join(archive, 'Products/Applications'), { recursive: true });
    run('ditto', app, join(archive, 'Products/Applications', basename(app)));
    writeFileSync(join(archive, 'Info.plist'), plist(`
<key>ApplicationProperties</key><dict>
<key>ApplicationPath</key><string>Applications/${basename(app)}</string>
<key>Architectures</key><array><string>${arch}</string></array>
<key>CFBundleIdentifier</key><string>${info('CFBundleIdentifier')}</string>
<key>CFBundleShortVersionString</key><string>${info('CFBundleShortVersionString')}</string>
<key>CFBundleVersion</key><string>${info('CFBundleVersion')}</string>
<key>SigningIdentity</key><string>Apple Development</string>
<key>Team</key><string>${TEAM}</string>
</dict>
<key>ArchiveVersion</key><integer>2</integer>
<key>CreationDate</key><date>${new Date().toISOString().slice(0, 19)}Z</date>
<key>Name</key><string>Nerlo</string>
<key>SchemeName</key><string>Nerlo</string>`));
    writeFileSync(join(tmp, 'export.plist'), plist(`
<key>method</key><string>developer-id</string>
<key>signingStyle</key><string>automatic</string>
<key>teamID</key><string>${TEAM}</string>`));
    console.log(`  • signing with the Developer ID (${arch})`);
    run('xcodebuild', '-exportArchive', '-quiet', '-archivePath', archive, '-exportPath', join(tmp, 'out'),
      '-exportOptionsPlist', join(tmp, 'export.plist'), '-allowProvisioningUpdates');
    const signed = join(tmp, 'out', basename(app));
    run('codesign', '--verify', '--deep', '--strict', '-R', '=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13]', signed);

    const zip = join(tmp, 'app.zip');
    run('ditto', '-c', '-k', '--keepParent', signed, zip);
    notarize(zip);
    run('xcrun', 'stapler', 'staple', signed);
    rmSync(app, { recursive: true });
    run('ditto', signed, app);
    run('spctl', '--assess', '--type', 'execute', '--verbose=2', app);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const files = await build({
  projectDir: join(dirname(fileURLToPath(import.meta.url)), '..'),
  mac: [],
  publish: 'never',
  config: { mac: { identity: '-', sign } }, // '-' only gets electron-builder to call sign(), which picks the identity
});
// Stapling changes the file, which is fine here: the update feed only has checksums for the .zip files.
for (const f of files) if (f.endsWith('.dmg')) { notarize(f); run('xcrun', 'stapler', 'staple', f); }
console.log('Ready in apps/desktop/release');
