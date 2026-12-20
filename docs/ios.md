# iOS app

`apps/mobile` is a Capacitor app. On first launch it asks for your server's address and then loads the web client from
your server, the same UI that adapts to phones. It adds push notifications for mentions and DMs while the app is
closed, and remembers the server you chose.

## Build and run

You need Xcode with an iOS simulator or a device. You don't need CocoaPods, because the project uses Swift Package Manager.

```sh
cd apps/mobile
npm run sync          # copy the connect screen and plugin config into ios/
npm run open          # opens ios/App/App.xcodeproj in Xcode
```

In Xcode, select the **App** target → **Signing & Capabilities**:

1. Choose your team (your Apple developer account).
2. Change the bundle identifier from `net.hearth.app` to your own, for example `com.yourcompany.nerlo`. Use the same value in
   `capacitor.config.json` (`appId`) and in the server's `NERLO_APNS_BUNDLE_ID`. If you already ship the app (it was called Hearth before
   the rename), keep the identifier you ship under. A new one makes a separate app, and installed copies wouldn't update.
3. Click **+ Capability** and add **Push Notifications** and **Background Modes**. In Background Modes, tick *Remote notifications* and *Audio*.
   The entitlements file and Info.plist entries are already in place.

Press Run. Use a real device for push, because the simulator can't receive real APNs pushes.

**Huddles on iOS need your server on HTTPS** (Tailscale or a domain; see self-hosting.md), because iOS only allows
the microphone on secure pages.

## Push notifications

1. At developer.apple.com → Certificates, IDs & Profiles → **Keys**, create a key with **Apple Push Notifications service (APNs)**
   enabled. Download the `.p8` file (you can only download it once) and note its Key ID and your Team ID.
2. Copy it to the server and allow the service to read it:

   ```sh
   sudo cp AuthKey_ABC123XYZ.p8 /etc/nerlo/
   sudo chown root:nerlo /etc/nerlo/AuthKey_ABC123XYZ.p8 && sudo chmod 640 /etc/nerlo/AuthKey_ABC123XYZ.p8
   ```

3. Add these settings to `/etc/nerlo/nerlo.env`, then run `sudo systemctl restart nerlo`:

   ```
   NERLO_APNS_KEY_FILE=/etc/nerlo/AuthKey_ABC123XYZ.p8
   NERLO_APNS_KEY_ID=ABC123XYZ
   NERLO_APNS_TEAM_ID=YOURTEAMID
   NERLO_APNS_BUNDLE_ID=com.yourcompany.nerlo
   NERLO_APNS_PRODUCTION=false     # true for TestFlight / App Store builds
   ```

The app asks for notification permission after sign-in and registers the device with your server. Pushes go out for
mentions, DMs and @here or @channel while you're not connected anywhere else. They respect each person's notification setting and
muted channels. Tapping a push opens that conversation.

Builds you run from Xcode use the APNs *sandbox*, so keep `NERLO_APNS_PRODUCTION=false`. TestFlight and App Store builds use
production APNs, so set it to `true` (or run two servers).

## Distributing to your team

- **TestFlight** is easiest for a company. In Xcode, choose Product → Archive → Distribute App → App Store Connect. Then invite people
  in App Store Connect → TestFlight.
- **Ad hoc** builds work too: register devices' UDIDs in your developer account and export an Ad Hoc archive.

The app is a thin shell, so new features ship with server updates. Rebuild the app only when `apps/mobile`
changes.
