# Desktop apps (macOS, Linux, Windows)

The desktop app (`apps/desktop`) is a small Electron shell around the web client, which your server serves. It adds:

- A server picker on first launch. To switch servers later, use **Change server…** in the app menu, the tray menu or the user menu.
- Native notifications, the dock or taskbar badge (unread mentions) and window flashing on Windows.
- A tray or menu-bar icon. Closing the window keeps the app running, so notifications still arrive.
- `nerlo://` deep links, single-instance handling and remembered window size and position.
- A macOS-style inset title bar, spell check, a context menu, and external links that open in your browser.
- Microphone access for huddles, granted only to your server, even when it's plain `http://` on your LAN.
- Optional self-updates from your own server.

Because the UI comes from the server, server updates reach every desktop user at once. You only rebuild the apps
when something in `apps/desktop` changes.

## Run it in development

```sh
npm run dev            # server + web, from the repo root
npm run desktop        # opens the Electron app; connect to localhost:5173 (dev) or localhost:4000
```

## Build installers

From `apps/desktop`:

```sh
npm run dist:mac       # release/Nerlo-<v>-arm64.dmg and Nerlo-<v>.dmg (Intel), plus .zip files for updates
npm run dist:linux     # release/Nerlo-<v>-x86_64.AppImage, -amd64.deb, -x86_64.rpm (+ arm64 versions)
npm run dist:win       # release/Nerlo Setup <v>.exe (x64 + arm64 in one installer)
```

Notes:

- You can build every target on a Mac. For `.rpm`, you also need `brew install rpm`. The Windows installer builds on macOS without Wine,
  but an unsigned build shows a SmartScreen warning the first time it runs.
- For Linux-only targets: `npx electron-builder --linux AppImage --x64`.

### Signing and notarizing for macOS (Apple developer account)

Unsigned Mac builds run only after right-click → Open, and macOS warns about them. To ship builds that open normally,
use one of these. Both need a paid Apple Developer membership.

**Cloud-managed certificate (how Nerlo's own releases are made).** Apple keeps the Developer ID key, and Xcode signs with it.

1. In Xcode → Settings → Accounts, add your Apple ID and create an **Apple Development** certificate.
2. Create an app-specific password at account.apple.com → Sign-In and Security, then save it in your Keychain once:

   ```sh
   xcrun notarytool store-credentials nerlo --apple-id "you@example.com" --team-id YOURTEAMID
   ```
3. Run `npm run release:mac` from `apps/desktop`. For your own team, put `TEAM_ID=YOURTEAMID` in front.

It signs and notarizes both Mac builds and stops if Apple rejects one. electron-builder also prints
`skipped macOS notarization`; ignore that, because the script does it instead.

**Certificate in your Keychain.** Create a **Developer ID Application** certificate in Xcode or at developer.apple.com and
install it, save the login as in step 2 above, then run `APPLE_KEYCHAIN_PROFILE=nerlo npm run dist:mac`. electron-builder
signs with the hardened runtime and the entitlements in `build/entitlements.mac.plist`, and notarizes the app.

### Signing for Windows

Optional, but it removes the SmartScreen warning. Set `CSC_LINK` (path to a `.pfx`) and `CSC_KEY_PASSWORD` before
running `npm run dist:win`. Azure Trusted Signing works too. See electron-builder's code-signing documentation.

## Installing

- **macOS:** open the `.dmg` and drag Nerlo to Applications. The arm64 build is for Apple Silicon, the other for Intel.
- **Ubuntu or Debian:** `sudo apt install ./Nerlo-<v>-amd64.deb`
- **Fedora or RHEL:** `sudo dnf install ./Nerlo-<v>-x86_64.rpm`
- **Any distro:** `chmod +x Nerlo-<v>-x86_64.AppImage && ./Nerlo-<v>-x86_64.AppImage`
- **Windows:** run `Nerlo Setup <v>.exe`.

## Download page

Browsers that visit your server get a download page instead of the chat (unless `NERLO_BROWSER_ACCESS=open`). It
suggests the right installer for the visitor's computer, lists every other platform, and shows the server address to
enter in the app. Invite links opened in a browser show the same page with an **Open invite** button
(`nerlo://invite/<code>`). Signed-in people find the same page in the app under their avatar menu → **Get the apps**.
To list the iPhone app, set `NERLO_IOS_URL` to its TestFlight or App Store link.

## Automatic updates

The packaged app checks `<your server>/downloads/<platform>/` every 6 hours. When it finds a newer version, it downloads it
and offers to restart. To publish an update:

1. Bump `version` in `apps/desktop/package.json` and build.
2. Publish them on the server. Copy the `release` folder over, then run:

   ```sh
   rsync -av apps/desktop/release/ server:/tmp/nerlo-release/
   ssh server sudo nerlo-admin publish-downloads /tmp/nerlo-release
   ```

   This copies the installers and update feeds into the server's `downloads` folder
   (`darwin/`, `linux/`, `win32/`). The download page lists the newest version of each right away, and installed apps
   pick up the update feed. On a dev machine, `npm run admin -w @nerlo/server -- publish-downloads` publishes
   `apps/desktop/release` straight to the local data folder.

macOS only installs updates when the app is signed. On Linux, only the AppImage updates itself; `.deb` and `.rpm`
installs update by installing the new package.

### Updating apps installed before the rename (Hearth)

The app ID is still `net.hearth.app`, so Nerlo builds update Hearth installs in place. The app keeps its saved server,
sign-in and encryption keys, and still opens `hearth://` links.

- **macOS:** the update has to be signed with the same certificate as the installed app. An auto-updated app keeps its
  old file name, `Hearth.app`, in Applications, but shows Nerlo everywhere else. Installing from the new `.dmg` gives
  `Nerlo.app`, so delete `Hearth.app` afterwards.
- **Linux `.deb` / `.rpm`:** the package is now called `nerlo`. Install it, then remove the old one with
  `sudo apt remove hearth` or `sudo dnf remove hearth`.
- Delete old `Hearth-*` files from `apps/desktop/release` before building, so they aren't published again.
