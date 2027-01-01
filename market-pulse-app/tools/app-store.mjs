// Fills in the App Store version (What's New and App Review notes) from app-store/release.json,
// using the App Store Connect key that Codemagic provides. Codemagic does the uploading.
//   node tools/app-store.mjs check          reads only: is the key fine, and can this version be released?
//   node tools/app-store.mjs rehearse       the same as check, but another version may still be in review
//   node tools/app-store.mjs prepare        creates or updates the version and its texts
//   node tools/app-store.mjs pictures       puts app-store/pictures on the open version: screenshots, header and search results.
//                                           The old ones leave the page, but stay in Apple's asset library
//   node tools/app-store.mjs leaderboards   creates the leaderboards from app-store/leaderboards.json that are missing
//   node tools/app-store.mjs signing        turns Game Center on for the app ID and makes an App Store profile that allows it
//   node tools/app-store.mjs submit         sends the uploaded build and any new leaderboards to App Review together
//                                           (Apple wants an app's first leaderboards in the same submission).
//                                           With Pro on, the subscriptions in release.json go along. Apple says an app's first
//                                           subscriptions are added on its website: if it refuses them here, the draft stays
//                                           unsent, and is finished by hand in App Store Connect
import { createPrivateKey, sign } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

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
// The App Store description is optional: without it, the one already on the App Store stays
if ('description' in release && (typeof release.description !== 'string' || !release.description.trim() || release.description.length > 4000 || /[<>]/.test(release.description))) fail('description is empty, over 4,000 characters, or has < or > in it.');
if (!release.whatsNew.includes(release.version)) fail(`the What's New text doesn't mention ${release.version}.`);

// SCHEDULED: once approved, the version waits for releaseDate (a whole hour in UTC). A date that has passed means: as soon as it's approved
if (!['AFTER_APPROVAL', 'MANUAL', 'SCHEDULED'].includes(release.releaseType)) fail('releaseType in release.json must be AFTER_APPROVAL, MANUAL or SCHEDULED.');
if (release.releaseType === 'SCHEDULED' && !/^\d{4}-\d\d-\d\dT\d\d:00:00Z$/.test(release.releaseDate || '')) fail('releaseDate in release.json must look like 2027-01-07T17:00:00Z.');
const scheduled = release.releaseType === 'SCHEDULED' && Date.parse(release.releaseDate) > Date.now();
const timing = scheduled ? { releaseType: 'SCHEDULED', earliestReleaseDate: release.releaseDate } : { releaseType: release.releaseType === 'SCHEDULED' ? 'AFTER_APPROVAL' : release.releaseType, earliestReleaseDate: null };

// Pro needs both: the key that turns it on in the app, and the subscriptions that go to Apple with this version
const products = release.subscriptions || [];
const proKey = (read('www/index.html').match(/revenueCatAppleKey: '([^']*)'/) || [])[1] || '';
const proReady = !!proKey === products.length > 0 && (!proKey || proKey.startsWith('appl_'));
const proProblem = proKey && !proKey.startsWith('appl_') ? 'the RevenueCat key in the app is not the App Store one (it must start with appl_).' : proKey ? 'Pro is switched on in the app, but release.json lists no subscriptions.' : 'release.json lists subscriptions, but Pro is switched off in the app (no RevenueCat key).';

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
async function api(method, path, data, included) {
    const res = await fetch(API + path, {
        method,
        headers: { Authorization: 'Bearer ' + token(), 'Content-Type': 'application/json' },
        body: data && JSON.stringify({ data, included })
    });
    const text = await res.text();
    if (method === 'GET' && res.status === 404) return null;
    if (!res.ok) fail(`${method} ${path.split('?')[0]} answered ${res.status}. ${text}`);
    return text ? JSON.parse(text).data : null;
}

// For the checks only: the price and free trial of every plan in the United States. Never stops a run
async function details(appId) {
    const look = async (path) => {
        const res = await fetch(API + path, { headers: { Authorization: 'Bearer ' + token() } });
        if (!res.ok) throw new Error(`answered ${res.status}`);
        return res.json();
    };
    try {
        for (const group of (await look(`/v1/apps/${appId}/subscriptionGroups?limit=50`)).data) {
            for (const s of (await look(`/v1/subscriptionGroups/${group.id}/subscriptions?limit=50`)).data) {
                const id = s.attributes.productId;
                try {
                    const prices = await look(`/v1/subscriptions/${s.id}/prices?filter[territory]=USA&include=subscriptionPricePoint&limit=50`);
                    const offers = (await look(`/v1/subscriptions/${s.id}/introductoryOffers?filter[territory]=USA&limit=50`)).data.map(o => o.attributes);
                    console.log(`Details ${id} (${s.attributes.state}, ${s.attributes.subscriptionPeriod}, group "${group.attributes.referenceName}"${products.includes(id) ? '' : ', NOT in release.json'}): price ${(prices.included || []).filter(x => x.type === 'subscriptionPricePoints').map(x => '$' + x.attributes.customerPrice).join(', ') || 'none'}; trial ${offers.map(o => `${o.offerMode} ${o.duration} x${o.numberOfPeriods}, from ${o.startDate || 'now'} to ${o.endDate || 'no end'}`).join(' | ') || 'none'}.`);
                } catch (e) { console.log(`Details ${id}: couldn't be read (${e.message}).`); }
            }
        }
    } catch (e) { console.log(`Plan details couldn't be read (${e.message}).`); }
}

// Where each subscription in release.json stands at Apple: the draft versions that can go to App Review, and what is missing
const OPEN = ['PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW', 'REJECTED', 'DEVELOPER_REJECTED'];
async function subscriptions(appId) {
    const items = [], problems = [], found = [];
    for (const group of await api('GET', `/v1/apps/${appId}/subscriptionGroups?limit=50`) || []) {
        const mine = (await api('GET', `/v1/subscriptionGroups/${group.id}/subscriptions?limit=50`)).filter(s => products.includes(s.attributes.productId));
        if (!mine.length) continue;
        for (const s of mine) {
            const { productId, state, subscriptionPeriod } = s.attributes;
            found.push(productId);
            console.log(`Subscription ${productId}: ${state}, ${subscriptionPeriod}.`);
            if (['APPROVED', 'WAITING_FOR_REVIEW', 'IN_REVIEW'].includes(state)) continue;
            const draft = (await api('GET', `/v1/subscriptions/${s.id}/versions?limit=50`)).find(v => OPEN.includes(v.attributes.state));
            if (state === 'MISSING_METADATA' || !draft) problems.push(`${productId} isn't finished in App Store Connect (${state}).`);
            else items.push(['subscriptionVersion', 'subscriptionVersions', draft.id]);
        }
        // Apple wants the group's own name reviewed together with its first subscriptions
        const names = (await api('GET', `/v1/subscriptionGroups/${group.id}/versions?limit=50`)).find(v => OPEN.includes(v.attributes.state));
        if (names) items.push(['subscriptionGroupVersion', 'subscriptionGroupVersions', names.id]);
    }
    for (const id of products) if (!found.includes(id)) problems.push(`${id} isn't at Apple.`);
    return { items, problems };
}

const leaderboards = (detailId) => api('GET', `/v1/gameCenterDetails/${detailId}/gameCenterLeaderboardsV2?limit=50`);

const [app] = await api('GET', `/v1/apps?filter[bundleId]=${BUNDLE_ID}`);
if (!app) fail(`no app with bundle ID ${BUNDLE_ID}.`);

// Turning a capability on makes the older profiles invalid for new builds, so this makes a new one next to them.
// Afterwards, fetch the new profile in Codemagic: codemagic.yaml settings > Code signing identities.
if (process.argv[2] === 'signing') {
    const NAME = 'MarketPulse AppStore Game Center';
    const bundle = (await api('GET', `/v1/bundleIds?filter[identifier]=${BUNDLE_ID}&limit=200`)).find(b => b.attributes.identifier === BUNDLE_ID);
    if (!bundle) fail(`no app ID ${BUNDLE_ID}.`);
    const profiles = (await api('GET', `/v1/bundleIds/${bundle.id}/profiles?limit=50`)).filter(p => p.attributes.profileType === 'IOS_APP_STORE');
    for (const p of profiles) console.log(`Profile "${p.attributes.name}": ${p.attributes.profileState}`);
    const current = profiles.find(p => p.attributes.name === 'MarketPulse AppStore');
    const certificates = current ? await api('GET', `/v1/profiles/${current.id}/certificates`) : [];
    if (!certificates.length) fail('the certificate of the current profile was not found.'); // before anything is changed
    const capabilities = await api('GET', `/v1/bundleIds/${bundle.id}/bundleIdCapabilities`);
    if (capabilities.some(c => c.attributes.capabilityType === 'GAME_CENTER')) console.log('Game Center is already on.');
    else {
        await api('POST', '/v1/bundleIdCapabilities', {
            type: 'bundleIdCapabilities', attributes: { capabilityType: 'GAME_CENTER' },
            relationships: { bundleId: { data: { type: 'bundleIds', id: bundle.id } } }
        });
        console.log('Turned Game Center on.');
    }
    if (profiles.some(p => p.attributes.name === NAME && p.attributes.profileState === 'ACTIVE')) console.log(`"${NAME}" is already there.`);
    else {
        await api('POST', '/v1/profiles', {
            type: 'profiles', attributes: { name: NAME, profileType: 'IOS_APP_STORE' },
            relationships: {
                bundleId: { data: { type: 'bundleIds', id: bundle.id } },
                certificates: { data: certificates.map(c => ({ type: 'certificates', id: c.id })) }
            }
        });
        console.log(`Made the profile "${NAME}".`);
    }
    process.exit(0);
}

if (process.argv[2] === 'leaderboards') {
    const detail = await api('GET', `/v1/apps/${app.id}/gameCenterDetail`)
        || await api('POST', '/v1/gameCenterDetails', { type: 'gameCenterDetails', relationships: { app: { data: { type: 'apps', id: app.id } } } });
    const existing = await leaderboards(detail.id);
    // The first list starts at the next Monday, 08:00 UTC (midnight in California in winter). Apple refuses a past date.
    const start = new Date();
    start.setUTCHours(8, 0, 0, 0);
    while (start.getUTCDay() !== 1 || start <= Date.now()) start.setUTCDate(start.getUTCDate() + 1);
    for (const l of JSON.parse(read('app-store/leaderboards.json'))) {
        let board = existing.find(b => b.attributes.vendorIdentifier === l.id);
        if (!board) {
            board = await api('POST', '/v2/gameCenterLeaderboards', {
                type: 'gameCenterLeaderboards',
                attributes: {
                    referenceName: l.name, vendorIdentifier: l.id, defaultFormatter: 'MONEY_DOLLAR',
                    scoreSortType: 'DESC',
                    ...(l.days ? {
                        submissionType: 'MOST_RECENT_SCORE', scoreRangeStart: '-5000000', scoreRangeEnd: '5000000', // Apple wants text here
                        recurrenceStartDate: start.toISOString().replace('.000', ''),
                        recurrenceDuration: `PT${l.days * 24}H`, recurrenceRule: `FREQ=DAILY;INTERVAL=${l.days}`
                    } : { submissionType: 'BEST_SCORE', scoreRangeStart: '0', scoreRangeEnd: '999999999999999' }) // one list for all time
                },
                relationships: {
                    gameCenterDetail: { data: { type: 'gameCenterDetails', id: detail.id } },
                    versions: { data: [{ type: 'gameCenterLeaderboardVersions', id: '${version}' }] }
                }
            }, [{ type: 'gameCenterLeaderboardVersions', id: '${version}' }]);
            console.log(`Created ${l.id}${l.days ? ', first list from ' + start.toISOString() : ''}.`);
        } else console.log(`${l.id} is already there.`);
        const [boardVersion] = await api('GET', `/v2/gameCenterLeaderboards/${board.id}/versions`);
        const names = await api('GET', `/v2/gameCenterLeaderboardVersions/${boardVersion.id}/localizations`);
        if (!names.length) {
            await api('POST', '/v2/gameCenterLeaderboardLocalizations', {
                type: 'gameCenterLeaderboardLocalizations', attributes: { locale: 'en-US', name: l.name },
                relationships: { version: { data: { type: 'gameCenterLeaderboardVersions', id: boardVersion.id } } }
            });
            console.log(`Named it "${l.name}".`);
        }
    }
    process.exit(0);
}

let versions = await api('GET', `/v1/apps/${app.id}/appStoreVersions?filter[platform]=IOS&limit=50`);
// A version waiting in an unsent draft can't be changed, so it is taken out first. submit puts it back
const waiting = process.argv[2] === 'prepare' && versions.find(v => v.attributes.versionString === release.version && v.attributes.appStoreState === 'READY_FOR_REVIEW');
if (waiting) {
    const [draft] = await api('GET', `/v1/reviewSubmissions?filter[app]=${app.id}&filter[platform]=IOS&filter[state]=READY_FOR_REVIEW`);
    const item = draft && (await api('GET', `/v1/reviewSubmissions/${draft.id}/items?include=appStoreVersion&limit=50`)).find(i => i.relationships?.appStoreVersion?.data?.id === waiting.id);
    if (!item) fail(`version ${release.version} is READY_FOR_REVIEW, but not in an unsent draft.`);
    await api('DELETE', `/v1/reviewSubmissionItems/${item.id}`);
    console.log(`Took version ${release.version} out of the unsent draft to fill it in.`);
    for (let i = 0; i < 10 && versions.find(v => v.id === waiting.id).attributes.appStoreState === 'READY_FOR_REVIEW'; i++) {
        if (i) await new Promise(done => setTimeout(done, 3000));
        versions = await api('GET', `/v1/apps/${app.id}/appStoreVersions?filter[platform]=IOS&limit=50`);
    }
}
for (const v of versions) console.log(`Version ${v.attributes.versionString}: ${v.attributes.appStoreState}`);
const state = (v) => v.attributes.appStoreState;
let version = versions.find(v => EDITABLE.includes(state(v)));
const busy = versions.find(v => !EDITABLE.includes(state(v)) && !LIVE.includes(state(v)));
if (busy) {
    const message = `version ${busy.attributes.versionString} is still ${state(busy)}.`;
    if (process.argv[2] !== 'rehearse') fail(message);
    console.log(`Fine for a rehearsal, but ${release.version} can't be submitted yet: ${message}`);
}
if (versions.some(v => v.attributes.versionString === release.version && LIVE.includes(state(v)))) fail(`${release.version} has already been released.`);
if (!busy) console.log(version ? `The open version ${version.attributes.versionString} will be used.` : `A new version ${release.version} will be created.`);

if (['check', 'rehearse'].includes(process.argv[2])) {
    console.log(`Release: ${scheduled ? 'not before ' + release.releaseDate : timing.releaseType}.`);
    if (!proReady) console.log('Not ready to submit: ' + proProblem);
    for (const problem of (await subscriptions(app.id)).problems) console.log('Not ready to submit: ' + problem);
    await details(app.id);
}

if (process.argv[2] === 'prepare') {
    if (!proReady) fail(proProblem);
    const attributes = { versionString: release.version, ...timing };
    version = version
        ? await api('PATCH', `/v1/appStoreVersions/${version.id}`, { type: 'appStoreVersions', id: version.id, attributes })
        : await api('POST', '/v1/appStoreVersions', {
            type: 'appStoreVersions', attributes: { ...attributes, platform: 'IOS' },
            relationships: { app: { data: { type: 'apps', id: app.id } } }
        });

    const locales = await api('GET', `/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations`);
    if (!locales.length) fail('the new version has no languages.');
    for (const l of locales) {
        await api('PATCH', `/v1/appStoreVersionLocalizations/${l.id}`, { type: 'appStoreVersionLocalizations', id: l.id, attributes: { whatsNew: release.whatsNew, ...(release.description && { description: release.description }) } });
        console.log(`What's New saved (${l.attributes.locale}).`);
    }

    // The contact details carry over from the last version. Only the notes change.
    const review = await api('GET', `/v1/appStoreVersions/${version.id}/appStoreReviewDetail`);
    if (!review) fail('the App Review contact details are missing. Fill them in once in App Store Connect.');
    await api('PATCH', `/v1/appStoreReviewDetails/${review.id}`, { type: 'appStoreReviewDetails', id: review.id, attributes: { notes: release.reviewNotes, demoAccountRequired: false } });
    console.log(`App Review notes saved. Version ${release.version} is ready for Codemagic to submit.`);
} else if (process.argv[2] === 'pictures') {
    if (!version || version.attributes.versionString !== release.version) fail(`version ${release.version} isn't open. Run prepare first.`);
    const locales = await api('GET', `/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations`);
    if (locales.length !== 1) fail(`the pictures are for one language, but the version has ${locales.length}.`);
    const page = { type: 'appStoreVersionLocalizations', id: locales[0].id };
    const placed = () => api('GET', `/v1/appStoreVersionLocalizations/${page.id}/placements?limit=50&sort=placementGroupPosition`);
    const show = (list) => list.map(p => `${p.attributes.placementType} ${p.attributes.placementGroup || ''} ${p.attributes.state}`).join('\n  ') || 'nothing';
    const old = await placed();
    console.log('On the page now:\n  ' + show(old));

    const folder = new URL('../app-store/pictures/', import.meta.url);
    const pictures = readdirSync(folder).filter(f => /\.(png|jpg)$/.test(f)).sort().map(file => ({
        file, name: `${release.version} ${file}`, bytes: readFileSync(new URL(file, folder)),
        type: file.startsWith('header.') ? 'PRODUCT_PAGE_HEADER_ASSET' : file.startsWith('search.') ? 'APP_STORE_SEARCH_RESULTS_ASSET' : 'APP_SCREENSHOT'
    }));
    if (!pictures.length) fail('app-store/pictures is empty.');

    // First everything goes to the asset library, which changes nothing on the page. A second run uses what is already there
    const library = await api('GET', `/v1/apps/${app.id}/assetLibrary`);
    const there = await api('GET', `/v1/appAssetLibraries/${library.id}/images?limit=200`);
    for (const p of pictures) {
        const mine = there.find(i => i.attributes.referenceName === p.name && i.attributes.fileSize === p.bytes.length && !['AWAITING_UPLOAD', 'FAILED', 'ARCHIVED'].includes(i.attributes.state));
        if (mine) { p.id = mine.id; continue; }
        const image = await api('POST', '/v1/appAssetLibraryImages', {
            type: 'appAssetLibraryImages',
            attributes: { fileName: p.file, fileSize: p.bytes.length, category: p.type === 'APP_SCREENSHOT' ? 'APP_SCREENSHOTS_AND_PREVIEWS' : 'CREATIVE_ASSETS', referenceName: p.name },
            relationships: { assetLibrary: { data: { type: 'appAssetLibraries', id: library.id } } }
        });
        for (const o of image.attributes.uploadOperations) {
            const res = await fetch(o.url, { method: o.method, headers: Object.fromEntries(o.requestHeaders.map(h => [h.name, h.value])), body: p.bytes.subarray(o.offset, o.offset + o.length) });
            if (!res.ok) fail(`${p.file} couldn't be uploaded (${res.status}).`);
        }
        await api('PATCH', `/v1/appAssetLibraryImages/${image.id}`, { type: 'appAssetLibraryImages', id: image.id, attributes: { uploaded: true } });
        p.id = image.id;
        console.log(`Uploaded ${p.file}.`);
    }
    for (const p of pictures) {
        for (let i = 0; ; i++) {
            const { state, specId, stateDetails } = (await api('GET', `/v1/appAssetLibraryImages/${p.id}`)).attributes;
            if (state === 'FAILED') fail(`Apple couldn't use ${p.file}: ${JSON.stringify(stateDetails)}`);
            if (specId && state !== 'UPLOAD_COMPLETE') { p.spec = specId; break; }
            if (i > 60) fail(`Apple is still working on ${p.file}. Run this again later.`);
            await new Promise(ok => setTimeout(ok, process.env.ASC_API ? 5 : 5000));
        }
    }

    // Apple's own list says which place on the page takes which size
    const [{ attributes: { placementTypes } }] = await api('GET', '/v1/appAssetLibraryRefData?fields[appAssetLibraryRefData]=placementTypes');
    // The iMessage part of the page, when it has pictures, gets the same screenshots
    const messages = old.some(o => o.attributes.placementType === 'IMESSAGE_APP_SCREENSHOT');
    const places = pictures.flatMap(p => messages && p.type === 'APP_SCREENSHOT' ? [{ ...p }, { ...p, type: 'IMESSAGE_APP_SCREENSHOT' }] : [{ ...p }]);
    for (const p of places) {
        const rule = placementTypes.find(t => Object.values(t).includes(p.type));
        const groups = (rule?.specMappings || []).filter(m => m.specs.includes(p.spec)).map(m => Object.values(m).find(v => typeof v === 'string'));
        const before = old.find(o => o.attributes.placementType === p.type)?.attributes.placementGroup;
        p.group = groups.includes(before) ? before : groups[0];
        if (!p.group) fail(`no place on the page takes ${p.file}. Apple's rule: ${JSON.stringify(rule)}`);
    }
    console.log('Places:\n  ' + places.map(p => `${p.file}: ${p.type} ${p.group}`).join('\n  '));

    for (const o of old) if (places.some(p => p.type === o.attributes.placementType)) await api('DELETE', `/v1/appAssetLibraryPlacements/${o.id}`);
    for (const p of places) {
        p.placement = (await api('POST', '/v1/appAssetLibraryPlacements', {
            type: 'appAssetLibraryPlacements', attributes: { placementType: p.type, placementGroup: p.group },
            relationships: { image: { data: { type: 'appAssetLibraryImages', id: p.id } }, appStoreVersionLocalization: { data: page } }
        })).id;
    }
    for (const group of new Set(places.filter(p => p.type.endsWith('APP_SCREENSHOT')).map(p => p.group))) {
        const order = places.filter(p => p.group === group).map(p => ({ type: 'appAssetLibraryPlacements', id: p.placement }));
        await api('POST', '/v1/appAssetLibraryPlacementOrderingRequests', {
            type: 'appAssetLibraryPlacementOrderingRequests', attributes: { placementGroup: group },
            relationships: { orderedPlacements: { data: order }, appStoreVersionLocalization: { data: page } }
        });
    }
    const now = await placed();
    console.log('On the page now:\n  ' + show(now));
    if (places.some(p => !now.some(n => n.id === p.placement))) fail('not every picture is on the page.');
    console.log(`${pictures.length} pictures are in ${places.length} places on the ${release.version} page.`);
} else if (process.argv[2] === 'submit') {
    if (!proReady) fail(proProblem);
    if (!version || version.attributes.versionString !== release.version) fail(`version ${release.version} isn't open. Run prepare first.`);
    const [build] = await api('GET', `/v1/builds?filter[app]=${app.id}&filter[preReleaseVersion.version]=${release.version}&filter[preReleaseVersion.platform]=IOS&filter[processingState]=VALID&filter[expired]=false&sort=-uploadedDate&limit=1`);
    if (!build) fail(`no finished build of ${release.version} at Apple yet.`);
    if (String(release.testedBuild) !== build.attributes.version) fail(`the newest build is ${build.attributes.version}, but testedBuild in release.json is ${release.testedBuild || 'empty'}. Only a tested build is submitted.`);

    // Everything is looked up before anything changes
    const detail = await api('GET', `/v1/apps/${app.id}/gameCenterDetail`);
    const existing = detail ? await leaderboards(detail.id) : [];
    const items = [['appStoreVersion', 'appStoreVersions', version.id]];
    for (const { id } of JSON.parse(read('app-store/leaderboards.json'))) {
        const board = existing.find(b => b.attributes.vendorIdentifier === id);
        if (!board) fail(`the leaderboard ${id} isn't at Apple. Run leaderboards first.`);
        for (const v of await api('GET', `/v2/gameCenterLeaderboards/${board.id}/versions`)) {
            if (['PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW', 'REJECTED', 'DEVELOPER_REJECTED'].includes(v.attributes.state)) items.push(['gameCenterLeaderboardVersion', 'gameCenterLeaderboardVersions', v.id]);
        }
    }

    const pro = await subscriptions(app.id);
    if (pro.problems.length) fail(pro.problems.join(' '));
    items.push(...pro.items);

    await api('PATCH', `/v1/appStoreVersions/${version.id}/relationships/build`, { type: 'builds', id: build.id });
    const gameCenter = await api('GET', `/v1/appStoreVersions/${version.id}/gameCenterAppVersion`)
        || await api('POST', '/v1/gameCenterAppVersions', { type: 'gameCenterAppVersions', relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } } } });
    if (!gameCenter.attributes?.enabled) await api('PATCH', `/v1/gameCenterAppVersions/${gameCenter.id}`, { type: 'gameCenterAppVersions', id: gameCenter.id, attributes: { enabled: true } });

    // A draft left by a run that stopped halfway is picked up again
    const [draft] = await api('GET', `/v1/reviewSubmissions?filter[app]=${app.id}&filter[platform]=IOS&filter[state]=READY_FOR_REVIEW`);
    const submission = draft || await api('POST', '/v1/reviewSubmissions', { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: { data: { type: 'apps', id: app.id } } } });
    let added = draft ? await api('GET', `/v1/reviewSubmissions/${draft.id}/items?include=appStoreVersion,gameCenterLeaderboardVersion,subscriptionVersion,subscriptionGroupVersion&limit=50`) : [];
    const has = (item, [name, , id]) => item.relationships?.[name]?.data?.id === id;
    // A leaderboard that isn't in leaderboards.json (live trades, while they are off) is taken out of the draft. It stays at Apple
    for (const a of added.filter(a => a.relationships?.gameCenterLeaderboardVersion?.data && !items.some(i => has(a, i)))) {
        await api('DELETE', `/v1/reviewSubmissionItems/${a.id}`);
        added = added.filter(x => x !== a);
        console.log('Took a leaderboard that is not in this version out of the draft.');
    }
    if (added.some(a => !items.some(i => has(a, i)))) fail('a draft submission at Apple holds something else. Look at it in App Store Connect first.');
    for (const item of items) {
        if (added.some(a => has(a, item))) continue;
        const [name, type, id] = item;
        await api('POST', '/v1/reviewSubmissionItems', {
            type: 'reviewSubmissionItems',
            relationships: { reviewSubmission: { data: { type: 'reviewSubmissions', id: submission.id } }, [name]: { data: { type, id } } }
        });
    }
    await api('PATCH', `/v1/reviewSubmissions/${submission.id}`, { type: 'reviewSubmissions', id: submission.id, attributes: { submitted: true } });
    console.log(`Submitted ${release.version} (build ${build.attributes.version}) with ${items.filter(i => i[0] === 'gameCenterLeaderboardVersion').length} new leaderboards and ${items.filter(i => i[0] === 'subscriptionVersion').length} new subscriptions.`);
} else if (!['check', 'rehearse'].includes(process.argv[2])) {
    fail('say check, rehearse, prepare, pictures, leaderboards, signing or submit.');
}
