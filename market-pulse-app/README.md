# Market Pulse: iOS app (Capacitor)

The whole app is `www/index.html` plus the files next to it. Everything is bundled, so practice
charts work offline. Live crypto mode is the only part that uses the internet (Coinbase prices).

## Where things are
| Path | What it is |
|---|---|
| `www/index.html` | The app: page, styles and code |
| `www/legal/` | Terms of Use and Privacy Policy. Edit them only here, then run `npm run legal:publish` |
| `www/assets/tailwind.css` | Built by `npm run build:css`. Don't edit by hand |
| `ios/` | The Xcode project. `ios/App/App/public/` is copied from `www/` by `npm run sync` and is not in git |

## Making a build
Builds run on Codemagic with the "Market Pulse iOS (TestFlight)" workflow, set up in `codemagic.yaml`
at the top of this repository. Start it on `main`. It installs, syncs, signs, sets the build number and
uploads to TestFlight.

## On a Mac with Xcode
```bash
npm install
npm run sync      # rebuilds the CSS and copies www/ into the iOS project
npm run open      # opens Xcode
```
Run `npm run sync` again after every change to `www/`.

## Before you push
- New Tailwind classes: `npm run build:css`
- Changes to the Terms or Privacy Policy: `npm run legal:publish`, and bump `TERMS_VERSION` in
  `www/index.html` if the change matters to players
- `npm run legal:check` passes
