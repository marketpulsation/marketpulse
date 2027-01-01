# Market Pulse: iOS and Android app (Capacitor)

The whole app is `www/index.html` plus the files next to it. Everything is bundled, so practice
charts work offline. The internet is used for live crypto mode (Coinbase prices)
and, in the iPhone and iPad app, to ask Apple which version is the newest.

## Where things are
| Path | What it is |
|---|---|
| `www/index.html` | The app: page, styles and code |
| `www/legal/` | Terms of Use and Privacy Policy. Edit them only here, then run `npm run legal:publish` |
| `legal-1.1/` | The Terms and Privacy Policy for Pro. Held back because Pro is switched off. Before the first build with Pro switched on, copy them into `www/legal/`, check the Effective date, bump `TERMS_VERSION` and run `npm run legal:publish`. `release.json` already lists the subscriptions, so nothing can be submitted until the RevenueCat key is in |
| `www/assets/tailwind.css` | Built by `npm run build:css`. Don't edit by hand |
| `android/` | The Android Studio project. Its copy of `www/` is made by `npm run sync:android` and is not in git |
| `ios/` | The Xcode project. `ios/App/App/public/` is copied from `www/` by `npm run sync` and is not in git |

## Holding a feature back
`FEATURES` near the top of the script in `www/index.html` switches finished features on and off.
While one is off, players have no way in to it and its saved data is kept. All are on in 1.0.1. Test both states.

## Making a build
Builds run on Codemagic with the "Market Pulse iOS (TestFlight)" workflow, set up in `codemagic.yaml`
at the top of this repository. Start it on `main`. It installs, syncs, signs, sets the build number and
uploads to TestFlight.

Two more workflows are in the same file:
- **Market Pulse iOS (check only, no upload)** does the same build and checks the App Store Connect key and version. Nothing is uploaded or changed.
- **Market Pulse iOS (submit to App Store)** builds, uploads, fills in What's New and the App Review notes from `app-store/release.json`, and submits the version for review. Start it on `main` only, once the release is approved. Update `app-store/release.json` for every release; the build stops if its version doesn't match the app.

## On a Mac with Xcode
```bash
npm install
npm run sync      # rebuilds the CSS and copies www/ into the iOS project
npm run open      # opens Xcode
```
Run `npm run sync` again after every change to `www/`.

## Android
```bash
npm install
npm run sync:android      # rebuilds the CSS and copies www/ into the Android project
cd android
./gradlew assembleDebug   # test app, in app/build/outputs/apk/debug/
```
On Codemagic, "Market Pulse Android (Google Play file)" builds the signed `.aab` and stops there. It needs
the upload keystore saved in Codemagic as `MarketPulseUploadKey`. Never put a keystore in this repository.

What is different on Android (`ON_ANDROID` in `www/index.html`):
- Free with everything unlocked. Pro never turns on.
- No App Store update check, leaderboard (Game Center) or rating request.
- No live crypto for now, so no price targets either.
- The back button closes the open window, or goes to the home screen if there is none: `window.mpBack`,
  called from `MainActivity.java`. Saved progress is kept out of Android's backups.

## Before you push
- New Tailwind classes: `npm run build:css`
- Changes to the Terms or Privacy Policy: `npm run legal:publish`, and bump `TERMS_VERSION` in
  `www/index.html` if the change matters to players
- `npm run legal:check` passes

## Market Pulse Pro (subscription)
Pro is an auto-renewing subscription sold through Apple, with RevenueCat checking
purchases on its servers (`@revenuecat/purchases-capacitor`). Everything lives in
`www/index.html`:

- `PRO_CONFIG` sets the RevenueCat key, the entitlement ids and the free limits
  (35 charts a day, the latest 10 journal entries, the first 3 lessons).
- While `revenueCatAppleKey` is empty there is no paywall and every feature stays
  unlocked, so the app can ship before the store side is set up.
- The key must be RevenueCat's App Store public key (`appl_`). Their test store key (`test_`) never
  turns Pro on, and the submit tool refuses it.
- RevenueCat needs an entitlement called `market_pulse_trading_practice_pro` (or `pro`) and a current offering with an Annual and
  a Monthly package, each attached to an App Store subscription product.
- Free players' daily chart count is signed like the rest of the saved data. An edited
  counter counts as a used-up day, and winding the clock back doesn't reset it.
