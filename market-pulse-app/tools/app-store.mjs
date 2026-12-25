// Fills in the App Store version (What's New and App Review notes) from app-store/release.json,
// using the App Store Connect key that Codemagic provides. Uploading and submitting are Codemagic's job.
//   node tools/app-store.mjs check      reads only: is the key fine, and can this version be released?
//   node tools/app-store.mjs prepare    creates or updates the version and its texts
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const BUNDLE_ID = 'com.marketpulsation.app';
const API = process.env.ASC_API || 'https://api.appstoreconnect.apple.com';
const EDITABLE = ['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY'];
const LIVE = ['READY_FOR_SALE', 'READY_FOR_DISTRIBUTION', 'REPLACED_WITH_NEW_VERSION', 'REMOVED_FROM_SALE', 'DEVELOPER_REMOVED_FROM_SALE'];

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const fail = (message) => { console.error('Stopped: ' + message); process.exit(1); };

const release = JSON.parse(read('app-store/release.json'));
const appVersion = (read('www/index.html').match(/const APP_VERSION = '([^']+)'/) || [])[1];
const xcode = new Set([...read('ios/App/App.xcodeproj/project.pbxproj').matchAll(/MARKETING_VERSION = ([^;]+);/g)].map(m => m[1]));
if (appVersion !== release.version || xcode.size !== 1 || !xcode.has(release.version)) {
    fail(`release.json says ${release.version}, the app says ${appVersion} and Xcode says ${[...xcode]}.`);
}
for (const key of ['whatsNew', 'reviewNotes']) {
    const text = release[key];
    if (typeof text !== 'string' || !text.trim() || text.length > 4000 || /[<>]/.test(text)) fail(`${key} is empty, over 4,000 characters, or has < or > in it.`);
}
if (!release.whatsNew.includes(release.version)) fail(`the What's New text doesn't mention ${release.version}.`);

// Codemagic can hand a value over directly, or as @file:<path> or @env:<name>
const setting = (name) => {
    const value = (process.env['APP_STORE_CONNECT_' + name] || '').trim();
    if (value.startsWith('@file:')) return readFileSync(value.slice(6), 'utf8').trim();
    if (value.startsWith('@env:')) return (process.env[value.slice(5)] || '').trim();
    return value;
};
const iss = setting('ISSUER_ID'), kid = setting('KEY_IDENTIFIER'), pem = setting('PRIVATE_KEY');
if (!iss || !kid || !pem) fail('the App Store Connect key is missing.');
let key;
try {
    // Line breaks can arrive escaped, as spaces or not at all, so rebuild the key from its base64 text
    const body = pem.replace(/\\[rn]/g, '').replace(/-----[A-Z ]+-----/g, '').replace(/\s/g, '');
    key = createPrivateKey({ key: Buffer.from(body, 'base64'), format: 'der', type: 'pkcs8' });
} catch {
    fail('the App Store Connect key could not be read.'); // never print the key or the error, which could hold part of it
}
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = () => {
    const now = Math.floor(Date.now() / 1000);
    const body = b64({ alg: 'ES256', kid, typ: 'JWT' }) + '.' + b64({ iss, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' });
    return body + '.' + sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
};
async function api(method, path, data) {
    const res = await fetch(API + path, {
        method,
        headers: { Authorization: 'Bearer ' + token(), 'Content-Type': 'application/json' },
        body: data && JSON.stringify({ data })
    });
    const text = await res.text();
    if (!res.ok) fail(`${method} ${path.split('?')[0]} answered ${res.status}. ${text}`);
    return text ? JSON.parse(text).data : null;
}

const [app] = await api('GET', `/v1/apps?filter[bundleId]=${BUNDLE_ID}`);
if (!app) fail(`no app with bundle ID ${BUNDLE_ID}.`);
const versions = await api('GET', `/v1/apps/${app.id}/appStoreVersions?filter[platform]=IOS&limit=50`);
for (const v of versions) console.log(`Version ${v.attributes.versionString}: ${v.attributes.appStoreState}`);
const state = (v) => v.attributes.appStoreState;
let version = versions.find(v => EDITABLE.includes(state(v)));
const busy = versions.find(v => !EDITABLE.includes(state(v)) && !LIVE.includes(state(v)));
if (busy) fail(`version ${busy.attributes.versionString} is still ${state(busy)}.`);
if (versions.some(v => v.attributes.versionString === release.version && LIVE.includes(state(v)))) fail(`${release.version} has already been released.`);
console.log(version ? `The open version ${version.attributes.versionString} will be used.` : `A new version ${release.version} will be created.`);

if (process.argv[2] === 'prepare') {
    const attributes = { versionString: release.version, releaseType: release.releaseType };
    version = version
        ? await api('PATCH', `/v1/appStoreVersions/${version.id}`, { type: 'appStoreVersions', id: version.id, attributes })
        : await api('POST', '/v1/appStoreVersions', {
            type: 'appStoreVersions', attributes: { ...attributes, platform: 'IOS' },
            relationships: { app: { data: { type: 'apps', id: app.id } } }
        });

    const locales = await api('GET', `/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations`);
    if (!locales.length) fail('the new version has no languages.');
    for (const l of locales) {
        await api('PATCH', `/v1/appStoreVersionLocalizations/${l.id}`, { type: 'appStoreVersionLocalizations', id: l.id, attributes: { whatsNew: release.whatsNew } });
        console.log(`What's New saved (${l.attributes.locale}).`);
    }

    // The contact details carry over from the last version. Only the notes change.
    const review = await api('GET', `/v1/appStoreVersions/${version.id}/appStoreReviewDetail`);
    if (!review) fail('the App Review contact details are missing. Fill them in once in App Store Connect.');
    await api('PATCH', `/v1/appStoreReviewDetails/${review.id}`, { type: 'appStoreReviewDetails', id: review.id, attributes: { notes: release.reviewNotes, demoAccountRequired: false } });
    console.log(`App Review notes saved. Version ${release.version} is ready for Codemagic to submit.`);
} else if (process.argv[2] !== 'check') {
    fail('say check or prepare.');
}
