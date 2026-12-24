# Market Pulse – iOS and Android app (Capacitor)

Your web app is bundled inside `www/` (no CDN calls, so it works offline).

## On a Mac with Xcode
```bash
npm install
npm run sync      # rebuilds Tailwind CSS and copies www/ into the iOS project
npm run open      # opens Xcode
```
In Xcode: select the **App** target > Signing & Capabilities > pick your Team,
change the Bundle Identifier (currently `com.marketpulsation.app`; also update
`appId` in capacitor.config.json), add a 1024x1024 icon to Assets > AppIcon,
then run on a simulator or your iPhone. Product > Archive to upload to App Store Connect.

## No Mac? Use Codemagic
Push this folder to GitHub, connect the repo at codemagic.io, add your App Store Connect API key
(name it MarketPulseKey), set APP_STORE_APPLE_ID in codemagic.yaml, and start the "ios-testflight" workflow.

## Bitrise alternative
bitrise.yml is included (workflow: testflight). Register the repo on Bitrise, add your App Store Connect API key, and run it.

## Android
```bash
npm install
npm run sync:android   # rebuilds the CSS and copies www/ into the Android project
npm run open:android   # opens Android Studio
```
On Codemagic, the "Market Pulse Android (Google Play file)" workflow builds the signed `.aab` and stops
there; uploading it is a separate step in Play Console. It needs the upload keystore saved in Codemagic
under the name `MarketPulseUploadKey`. Never put the keystore in this repository.

The back button closes the open dialog, or goes to the home screen if there is none: `window.mpBack` in
`www/index.html`, called from `MainActivity.java`. Saved progress is kept out of Android's backups.

## Editing the app
Edit `www/index.html`, then run `npm run sync` (and `npm run sync:android`) again.
