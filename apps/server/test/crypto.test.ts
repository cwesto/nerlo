// The browser's end-to-end crypto module, exercised in Node (same WebCrypto API).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.HEARTH_DATA_DIR = mkdtempSync(join(tmpdir(), 'hearth-crypto-'));
// These suites cover other features on an open server; test/hosting.test.ts covers the closed defaults.
process.env.HEARTH_SIGNUP = 'open';
process.env.HEARTH_ORG_CREATION = 'anyone';
process.env.HEARTH_JOIN_APPROVAL = 'off';
const C = await import('../../web/src/lib/crypto.ts');
const { deriveAuthKey } = await import('../src/kdf.ts');

test('client and server derive the same auth key; the enc key is separate', async () => {
  const salt = C.newSalt();
  const { authKey, encKey } = await C.derivePasswordKeys('pässword 123', salt, 100_000);
  assert.equal(authKey, await deriveAuthKey('pässword 123', salt, 100_000));
  assert.equal(encKey.extractable, false);
});

test('identity backup opens with the right password key only', async () => {
  const id = await C.generateIdentity();
  const { encKey } = await C.derivePasswordKeys('pw-one', C.newSalt(), 100_000);
  const { encKey: wrong } = await C.derivePasswordKeys('pw-two', C.newSalt(), 100_000);
  const blob = await C.wrapIdentity(id, encKey);
  assert.deepEqual(await C.unwrapIdentity(blob, encKey), id);
  await assert.rejects(C.unwrapIdentity(blob, wrong));
});

test('conversation keys wrap per member; messages are bound to their context and signed', async () => {
  const [aliceS, bobS, eveS] = [await C.generateIdentity(), await C.generateIdentity(), await C.generateIdentity()];
  const [alice, bob, eve] = [await C.importIdentity(aliceS), await C.importIdentity(bobS), await C.importIdentity(eveS)];
  const raw = C.newConversationKey();
  const keyId = C.newKeyId();
  const ctxB = { channelId: 7, keyId, userId: 2, userKeyId: 20 };
  const wrappedForBob = await C.wrapFor(raw, bob.xPub, ctxB);
  const bobKey = await C.unwrapFor(wrappedForBob, bob, ctxB);
  await assert.rejects(C.unwrapFor(wrappedForBob, eve, ctxB)); // someone else's private key
  await assert.rejects(C.unwrapFor(wrappedForBob, bob, { ...ctxB, channelId: 8 })); // moved to another conversation

  const aliceKey = await C.importConversationKey(raw);
  const ctx = { channelId: 7, senderId: 1, keyId, parentId: null };
  const env = await C.encryptMessage({ b: 'meet at 6 <@2>' }, aliceKey, ctx, { ePriv: alice.ePriv, keyId: 10 });
  const out = await C.decryptMessage<{ b: string }>(env, bobKey, ctx, alice.ePub);
  assert.equal(out.payload.b, 'meet at 6 <@2>');
  assert.equal(out.verified, true);
  // Signature checked against the wrong person fails verification (but still decrypts).
  assert.equal((await C.decryptMessage(env, bobKey, ctx, eve.ePub)).verified, false);
  // The server can't reattribute it to another sender, thread or channel.
  await assert.rejects(C.decryptMessage(env, bobKey, { ...ctx, senderId: 3 }, alice.ePub));
  await assert.rejects(C.decryptMessage(env, bobKey, { ...ctx, parentId: 99 }, alice.ePub));
  await assert.rejects(C.decryptMessage({ ...env, ct: C.b64(C.random(40)) }, bobKey, ctx, alice.ePub));
});

test('files round-trip; safety numbers match on both sides and change with keys', async () => {
  const data = new TextEncoder().encode('secret photo bytes').buffer;
  const f = await C.encryptFile(data);
  assert.equal(new TextDecoder().decode(await C.decryptFile(f.blob.buffer, f.key, f.iv)), 'secret photo bytes');
  const a = await C.generateIdentity(), b = await C.generateIdentity(), b2 = await C.generateIdentity();
  const A = { userId: 1, xPub: a.xp, ePub: a.ep }, B = { userId: 2, xPub: b.xp, ePub: b.ep };
  const n1 = await C.safetyNumber(A, B), n2 = await C.safetyNumber(B, A);
  assert.deepEqual(n1, n2);
  assert.equal(n1.length, 12);
  assert.notDeepEqual(n1, await C.safetyNumber(A, { userId: 2, xPub: b2.xp, ePub: b2.ep }));
});
