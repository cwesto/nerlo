import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NERLO_DATA_DIR = mkdtempSync(join(tmpdir(), 'nerlo-dl-'));
// These suites cover other features on an open server; test/hosting.test.ts covers the closed defaults.
process.env.NERLO_SIGNUP = 'open';
process.env.NERLO_ORG_CREATION = 'anyone';
process.env.NERLO_JOIN_APPROVAL = 'off';
process.env.NERLO_UNFURL = 'off';
process.env.NERLO_GITHUB_POLL_SECONDS = '0';
process.env.NODE_ENV = 'test';
delete process.env.NERLO_BROWSER_ACCESS;

const { buildApp } = await import('../src/index.ts');
const { publishDownloads, describe } = await import('../src/downloads.ts');
const app = await buildApp();
await app.ready();

test('servers are apps-only unless browser access is turned on', async () => {
  const r = await app.inject({ url: '/api/config' });
  assert.equal(r.json().browserAccess, 'apps');
});

test('installer names are recognised; update feeds and zips are not offered', () => {
  assert.deepEqual(describe('darwin', 'Nerlo-0.1.0-arm64.dmg'), { platform: 'mac', kind: 'dmg', arch: 'arm64', name: 'Nerlo-0.1.0-arm64.dmg', version: '0.1.0' });
  assert.equal(describe('darwin', 'Nerlo-0.1.0.dmg')?.arch, 'x64');
  assert.equal(describe('win32', 'Nerlo Setup 0.1.0.exe')?.kind, 'exe');
  assert.equal(describe('linux', 'Nerlo-0.1.0-aarch64.rpm')?.arch, 'arm64');
  assert.equal(describe('darwin', 'Nerlo-0.1.0-arm64-mac.zip'), null);
  assert.equal(describe('linux', 'latest-linux.yml'), null);
  assert.equal(describe('win32', 'Nerlo Setup 0.1.0.exe.blockmap'), null);
});

test('publishing a release folder lists the newest installers, publicly, and serves them', async () => {
  const empty = await app.inject({ url: '/api/downloads' });
  assert.equal(empty.statusCode, 200);
  assert.deepEqual(empty.json().files, []);

  const rel = mkdtempSync(join(tmpdir(), 'nerlo-rel-'));
  for (const f of ['Nerlo-0.1.0-arm64.dmg', 'Nerlo-0.2.0-arm64.dmg', 'Nerlo-0.2.0.dmg', 'Nerlo-0.2.0-arm64-mac.zip', 'latest-mac.yml', 'Nerlo Setup 0.2.0.exe', 'latest.yml', 'Nerlo-0.2.0-amd64.deb', 'Nerlo-0.2.0-x86_64.AppImage', 'builder-debug.yml'])
    writeFileSync(join(rel, f), 'x'.repeat(10));
  mkdirSync(join(rel, 'mac-arm64'));
  const copied = publishDownloads(rel);
  assert.ok(copied.includes('darwin/latest-mac.yml') && copied.includes('win32/latest.yml') && copied.includes('darwin/Nerlo-0.2.0-arm64-mac.zip'));
  assert.ok(!copied.some((c) => c.includes('builder-debug')));

  const { files } = (await app.inject({ url: '/api/downloads' })).json();
  const names = files.map((f: any) => f.name).sort();
  assert.deepEqual(names, ['Nerlo Setup 0.2.0.exe', 'Nerlo-0.2.0-amd64.deb', 'Nerlo-0.2.0-arm64.dmg', 'Nerlo-0.2.0-x86_64.AppImage', 'Nerlo-0.2.0.dmg']);
  const exe = files.find((f: any) => f.kind === 'exe');
  assert.equal(exe.url, '/downloads/win32/Nerlo%20Setup%200.2.0.exe');
  const got = await app.inject({ url: exe.url });
  assert.equal(got.statusCode, 200);
  assert.equal(got.body.length, 10);
  // The update feed the desktop app polls is served too.
  assert.equal((await app.inject({ url: '/downloads/darwin/latest-mac.yml' })).statusCode, 200);
});
