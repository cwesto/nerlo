# Desktop apps (macOS, Linux, Windows)

The desktop app (`apps/desktop`) is a small Electron shell around the web client, which your server serves. It adds:

- A server picker on first launch. To switch servers later, use **Change server…** in the app menu, the tray menu or the user menu.
- Native notifications, the dock or taskbar badge (unread mentions) and window flashing on Windows.
- A tray or menu-bar icon. Closing the window keeps the app running, so notifications still arrive.
- `hearth://` deep links, single-instance handling and remembered window size and position.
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
npm run dist:mac       # release/Hearth-<v>-arm64.dmg and Hearth-<v>.dmg (Intel), plus .zip files for updates
npm run dist:linux     # release/Hearth-<v>-x86_64.AppImage, -amd64.deb, -x86_64.rpm (+ arm64 versions)
npm run dist:win       # release/Hearth Setup <v>.exe (x64 + arm64 in one installer)
```

Notes:

- You can build every target on a Mac. For `.rpm`, you also need `brew install rpm`. The Windows installer builds on macOS without Wine,
  but an unsigned build shows a SmartScreen warning the first time it runs.
- For Linux-only targets: `npx electron-builder --linux AppImage --x64`.

### Signing and notarizing for macOS (Apple developer account)

Unsigned Mac builds run only after right-click → Open, and macOS warns about them. To ship builds that open normally:

1. In Xcode → Settings → Accounts, add your Apple ID and create a **Developer ID Application** certificate.
   You can also create it at developer.apple.com and install it in your Keychain.
2. Create an app-specific password at appleid.apple.com → Sign-In and Security.
3. Build with:

   ```sh
   export APPLE_ID="you@example.com"
   export APPLE_APP_SPECIFIC_PASSWORD="abcd-efgh-ijkl-mnop"
   export APPLE_TEAM_ID="YOURTEAMID"
   npm run dist:mac
   ```

   electron-builder finds the certificate in your Keychain, signs the app with the hardened runtime and the entitlements in
   `build/entitlements.mac.plist` (microphone, network), and then notarizes it with Apple.

### Signing for Windows

Optional, but it removes the SmartScreen warning. Set `CSC_LINK` (path to a `.pfx`) and `CSC_KEY_PASSWORD` before
running `npm run dist:win`. Azure Trusted Signing works too. See electron-builder's code-signing documentation.

## Installing

- **macOS:** open the `.dmg` and drag Hearth to Applications. The arm64 build is for Apple Silicon, the other for Intel.
- **Ubuntu or Debian:** `sudo apt install ./Hearth-<v>-amd64.deb`
- **Fedora or RHEL:** `sudo dnf install ./Hearth-<v>-x86_64.rpm`
- **Any distro:** `chmod +x Hearth-<v>-x86_64.AppImage && ./Hearth-<v>-x86_64.AppImage`
- **Windows:** run `Hearth Setup <v>.exe`.

## Download page

Browsers that visit your server get a download page instead of the chat (unless `HEARTH_BROWSER_ACCESS=open`). It
suggests the right installer for the visitor's computer, lists every other platform, and shows the server address to
enter in the app. Invite links opened in a browser show the same page with an **Open invite** button
(`hearth://invite/<code>`). Signed-in people find the same page in the app under their avatar menu → **Get the apps**.
To list the iPhone app, set `HEARTH_IOS_URL` to its TestFlight or App Store link.

## Automatic updates

The packaged app checks `<your server>/downloads/<platform>/` every 6 hours. When it finds a newer version, it downloads it
and offers to restart. To publish an update:

1. Bump `version` in `apps/desktop/package.json` and build.
2. Publish them on the server. Copy the `release` folder over, then run:

   ```sh
   rsync -av apps/desktop/release/ server:/tmp/hearth-release/
   ssh server sudo hearth-admin publish-downloads /tmp/hearth-release
   ```

   This copies the installers and update feeds into the server's `downloads` folder
   (`darwin/`, `linux/`, `win32/`). The download page lists the newest version of each right away, and installed apps
   pick up the update feed. On a dev machine, `npm run admin -w @hearth/server -- publish-downloads` publishes
   `apps/desktop/release` straight to the local data folder.

macOS only installs updates when the app is signed. On Linux, only the AppImage updates itself; `.deb` and `.rpm`
installs update by installing the new package.
