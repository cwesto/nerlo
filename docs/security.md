# Security

This page explains what Hearth protects, how, and what it doesn't protect.

## In short

| | Who can read it |
|---|---|
| **Direct messages and group DMs** | Only the people in the conversation. End-to-end encrypted on their devices. |
| **Channels** | Members, and whoever runs the server. Encrypted on the server's disk. |
| **Files** | The same as the conversation they were posted in. |
| **Voice huddles** | The people in the call. Peer-to-peer WebRTC, encrypted with DTLS-SRTP. |
| **Your password** | Nobody. It never leaves your device. |

## Passwords

Your password is never sent to the server. Your device stretches it with PBKDF2-SHA256 (600,000 rounds) using a
per-account salt, then splits the result into two keys:

- an **authentication key**, which is sent to sign you in. The server stores only a scrypt hash of it.
- an **encryption key**, which stays on your device and unlocks your end-to-end encryption keys.

So the server, or anyone who copies its database, can't recover your password or open your encrypted DMs.
Accounts created before this was added switch over automatically the next time they sign in.

A plain-`http://` browser can't do this (browsers only offer the crypto it needs on HTTPS). On such a connection the
password is stretched on the server instead, and encrypted DMs can't be opened. Use HTTPS (see
[self-hosting.md](self-hosting.md)) or the desktop app.

## Two-factor sign-in

Settings → **Security** → **Two-factor sign-in**. It works with any authenticator app (TOTP, RFC 6238). Turning it on
gives you 10 one-time recovery codes for when you don't have your phone. If you lose both, a server admin can turn it off
with `sudo hearth-admin disable-2fa <username>` or in the admin screen.

## End-to-end encrypted DMs

**Keys.** When you first sign in, your device creates an identity: an X25519 key for encryption and an Ed25519 key for
signatures. The public halves go to the server so others can find them. The private halves are stored:

- on each device, as non-extractable WebCrypto keys in the browser's storage;
- on the server, encrypted with your password's encryption key, so any device unlocks them when you sign in.

There's nothing extra to save or type: signing in to your account is enough to read your encrypted messages on a new
device.

**Conversations.** Each DM has a random AES-256 conversation key. The sender's device wraps it separately for each
member (ephemeral X25519 + HKDF + AES-GCM), and the key changes whenever the members or their keys change. Every message
is encrypted with AES-256-GCM, bound to its conversation, sender and thread, and signed with the sender's Ed25519 key.
The server stores and relays only ciphertext. Files are encrypted on the device with their own key, which travels inside
the encrypted message.

**When it applies.** A DM becomes end-to-end encrypted automatically once everyone in it has keys. Until then, a banner
explains who hasn't signed in yet. A DM with the GitHub bot is never end-to-end encrypted, because the bot needs to
read it.

**Verifying.** Click **Encrypted** in a DM's header to see your safety number with that person. If it matches on both
screens (compare in person or on a call), nobody is in the middle. Hearth remembers each person's key and warns you
in the conversation if it changes. That's normal after they reset their keys, but worth checking if you didn't expect it.

**What the server still sees:** who talks to whom and when, message sizes, reactions, and that a file was sent (not its
name or contents). Search in encrypted DMs runs on your device over messages it has loaded. Link previews aren't
generated for encrypted messages.

**Forgotten passwords.** Changing your password yourself (Settings → Security) keeps everything, because your device
re-locks your keys with the new password. But if a server admin *resets* a forgotten password, the stored keys are still
locked with the old one, which nobody knows. The next time you sign in, you automatically get new keys: new messages work
as normal, but encrypted DMs from before the reset can't be opened anymore. That's the price of the server not being
able to read them.

**Limits.** This protects against a curious or compromised server and against stolen backups. It doesn't protect
against a compromised device, or a malicious server operator changing the web app's code to steal keys. The desktop
and iOS apps ship their code with the app, which makes that harder than in a browser. There's no forward secrecy
for each message, as there is in Signal's double ratchet: anyone who later gets your private key and the stored
ciphertext can read past messages from that conversation.

## Encryption at rest (channels, files, tokens)

Channel messages, attachments and file contents, and stored GitHub tokens are encrypted on disk with AES-256-GCM. The
keys are derived from the server's secret key (`/var/lib/hearth/secret.key`). This protects a copied database or backup
that doesn't include the secret key, so keep the key apart from off-site backups (`hearth-admin backup --no-key`).
Because the server holds the key while it runs, it can read channels: that's what makes server-side search, link
previews and the GitHub bot work there.

## Disappearing messages

Any member of a DM can set messages to disappear after 1 hour, 24 hours, 7 days or 30 days, from the timer icon in the
header. The server deletes them, and their files, when the time is up. People can still screenshot or copy them before
then.
