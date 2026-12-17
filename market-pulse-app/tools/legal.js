// Keeps the public copies of the legal pages in step with the in-app ones.
//
//   npm run legal:publish   copy www/legal/*.html to the repo root (the web pages the
//                           App Store listing links to)
//   npm run legal:check     fail if a [[PLACEHOLDER]] is left or a copy is out of date
//
// www/legal/ is the only place to edit these pages.
const fs = require('fs');
const path = require('path');

const appDir = path.join(__dirname, '..');
const srcDir = path.join(appDir, 'www', 'legal');
const pages = ['terms.html', 'privacy.html'];
const copies = (page) => [path.join(appDir, '..', page)];

const check = process.argv.includes('--check');
let problems = 0;

for (const page of pages) {
    const src = fs.readFileSync(path.join(srcDir, page), 'utf8');
    const left = [...new Set(src.match(/\[\[[A-Z_]+\]\]/g) || [])];
    if (left.length) {
        console.error(`${page}: fill in ${left.join(', ')}`);
        problems++;
    }
    for (const dest of copies(page)) {
        const rel = path.relative(process.cwd(), dest);
        if (!check) {
            fs.writeFileSync(dest, src);
            console.log(`copied ${page} -> ${rel}`);
        } else if (!fs.existsSync(dest) || fs.readFileSync(dest, 'utf8') !== src) {
            console.error(`${rel} is out of date: run npm run legal:publish`);
            problems++;
        }
    }
}

// Other pages that show the support email
for (const file of [path.join(appDir, 'www', 'index.html'), path.join(appDir, '..', 'support.html')]) {
    const left = [...new Set(fs.readFileSync(file, 'utf8').match(/\[\[[A-Z_]+\]\]/g) || [])];
    if (left.length) {
        console.error(`${path.relative(process.cwd(), file)}: fill in ${left.join(', ')}`);
        problems++;
    }
}

if (check && problems) process.exit(1);
if (check) console.log('Legal pages are filled in and up to date.');
