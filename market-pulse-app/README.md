# Market Pulse – iOS app (Capacitor)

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

## Editing the app
Edit `www/index.html`, then run `npm run sync` again.

## Market Pulse Pro (subscription)
Pro is an auto-renewing subscription sold through Apple, with RevenueCat checking
purchases on its servers (`@revenuecat/purchases-capacitor`). Everything lives in
`www/index.html`:

- `PRO_CONFIG` sets the RevenueCat key, the entitlement id (`pro`) and the free limits
  (20 charts a day, the latest 10 journal entries, the first 3 lessons).
- While `revenueCatAppleKey` is empty there is no paywall and every feature stays
  unlocked, so the app can ship before the store side is set up.
- RevenueCat needs an entitlement called `pro` and a current offering with an Annual and
  a Monthly package, each attached to an App Store subscription product.
- Free players' daily chart count is signed like the rest of the saved data. An edited
  counter counts as a used-up day, and winding the clock back doesn't reset it.
