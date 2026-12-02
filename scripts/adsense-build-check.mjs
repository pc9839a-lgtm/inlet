import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { onRequest as rootPage } from '../functions/index.js';
import { injectPageroRootSeo } from '../functions/lib/pageroRootSeo.js';
import { injectPublicPageMeta } from '../functions/lib/publicPageMeta.js';
import { injectPageroStaticSeo } from '../functions/lib/pageroStaticSeo.js';
import { isLifeEditorialAdPage, removeLifeGoogleAds, guardLegacyLifeAds, buildLifeUpstreamHeaders, prepareHeaders } from '../functions/life/[[path]].js';

const args = process.argv.slice(2);
const outIndex = args.indexOf('--outDir');
const output = outIndex >= 0 ? args[outIndex + 1] : 'dist';
if (!output) throw new Error('Missing --outDir argument');
const dist = path.resolve(process.cwd(), output);
const publisher = '1906196934401001';
const load = (relative) => {
  const file = path.join(dist, relative);
  if (!fs.existsSync(file)) throw new Error(`AdSense check: missing ${relative} in ${dist}`);
  return fs.readFileSync(file, 'utf8');
};

const html = load('index.html');
const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] || '';
if (!new RegExp(`<meta\\s+name=["']google-adsense-account["']\\s+content=["']ca-pub-${publisher}["']`, 'i').test(head)) {
  throw new Error('AdSense check: publisher account meta missing from root <head>');
}
// The account meta and ads.txt verify ownership without loading Auto ads in the shared SPA.
const loader = 'pagead2.googlesyndication.com/pagead/js/adsbygoogle.js';
assert(!html.includes(loader), 'Shared SPA must not load Google ads');
const root = await injectPageroRootSeo(new URL('https://pagero.kr/'), rootPage());
const rootHtml = await root.text();
assert(rootHtml.includes('google-adsense-account'), 'Production home verification meta missing');
assert(!rootHtml.includes(loader), 'Production home must not load Google ads');
for (const marker of ['pagero-ssr-life-title', '페이지로는 어떤 서비스인가요?', '광고 랜딩페이지 손익 계산기 바로가기', '랜딩페이지 오픈 전 점검표 →']) {
  assert(rootHtml.includes(marker), 'Root SEO regression: ' + marker);
}
const policy = await injectPageroStaticSeo({request:{method:'GET'}}, new URL('https://pagero.kr/privacy'), new Response(html, {headers:{'Content-Type':'text/html'}}));
const policyHtml = await policy.text();
for (const marker of ['Google AdSense', '쿠키', '웹 비콘', 'https://adssettings.google.com/', '/life/privacy-policy/']) {
  assert(policyHtml.includes(marker), 'Publisher privacy notice missing: ' + marker);
}
const article = '<link rel="canonical" href="https://pagero.kr/life/car/example/"><meta name="robots" content="index,follow"><div class="article-content"></div><script src="https://' + loader + '?client=ca-pub-' + publisher + '"></script>';
assert(isLifeEditorialAdPage(article, 'pagero.kr', '/life/car/example/', 200));
assert(!isLifeEditorialAdPage(article, 'pagero.kr', '/life/car/example/2/', 200));
assert(!isLifeEditorialAdPage(article, 'pagero.kr', '/life/finance/', 200));
assert(!isLifeEditorialAdPage(article, 'pagero.kr', '/life/car/example/', 404));
assert(!isLifeEditorialAdPage(article.replace('index,follow','noindex,follow'), 'pagero.kr', '/life/car/example/', 200));
assert(!removeLifeGoogleAds(article).includes(loader));
const privateHeaders = new Headers({
  Accept: 'application/rss+xml', 'Accept-Language': 'ko-KR', Cookie: 'fixture=private',
  Authorization: 'Bearer fixture', 'X-Inlet-Session': 'fixture', 'X-Inlet-Api-Token': 'fixture',
  'Cf-Access-Jwt-Assertion': 'fixture', Referer: 'https://pagero.kr/app', 'X-Forwarded-For': '192.0.2.1',
});
const forwarded = buildLifeUpstreamHeaders(privateHeaders);
assert.deepEqual([...forwarded.keys()].sort(), ['accept','accept-language','x-pagero-life-proxy-request']);
assert.equal(forwarded.get('accept'), 'application/rss+xml');
assert.equal(forwarded.get('accept-language'), 'ko-KR');
const upstreamHeaders = prepareHeaders(new Headers({'Set-Cookie':'fixture=private','WWW-Authenticate':'Basic','Content-Type':'text/html','X-Robots-Tag':'noindex'}), {publicCanonicalHost:true});
assert.equal(upstreamHeaders.get('set-cookie'), null);
assert.equal(upstreamHeaders.get('www-authenticate'), null);
assert.equal(upstreamHeaders.get('content-type'), 'text/html');
assert.equal(upstreamHeaders.get('x-robots-tag'), null);
assert.equal(upstreamHeaders.get('x-pagero-life-privacy'), 'credential-isolation-v1');
for (const status of [400,401,403,404,429,500,502,503]) {
  const errorHeaders = prepareHeaders(new Headers({'Cache-Control':'public,max-age=3600'}), {publicCanonicalHost:true,status});
  assert.equal(errorHeaders.get('x-robots-tag'), 'noindex, nofollow', 'LIFE error must never be indexed: '+status);
  assert.equal(errorHeaders.get('cache-control'), 'no-store, max-age=0', 'LIFE error must never be cached: '+status);
}
const previewHeaders = prepareHeaders(new Headers(), {publicCanonicalHost:false,status:200});
assert.equal(previewHeaders.get('x-robots-tag'), 'noindex, follow, noarchive');

const guarded = guardLegacyLifeAds(article + '<div class="ad-slot" data-enabled="true"><span class="ad-label">ADVERTISEMENT</span><ins class="adsbygoogle"></ins><script>(adsbygoogle=window.adsbygoogle||[]).push({});</script></div>');
assert(guarded.includes('data-pagero-adsense-slot'));
assert(!removeLifeGoogleAds(guarded).includes('ADVERTISEMENT'));
assert(!removeLifeGoogleAds(guarded).includes(loader));


// Exercise the actual response handler with read-only D1 fixtures.
const shell = () => new Response(html, {headers:{'Content-Type':'text/html'}});
const requestContext = (first) => ({request:{method:'GET'},env:{DB:{prepare:()=>({bind:()=>({first})})}}});
const missingContext = requestContext(async () => null);
const missing = await injectPublicPageMeta(missingContext, new URL('https://pagero.kr/qa-missing-page'), shell());
assert.equal(missing.status, 404, 'Confirmed missing public page must return 404');
assert.equal(missing.headers.get('X-Robots-Tag'), 'noindex, follow');
assert(!(await missing.text()).includes('google-adsense-account'));
for (const url of ['https://pagero.kr/privacy','https://pagero.kr/qa-missing-page?__pagero_preview=fixture','https://custom.example/qa-missing-page']) {
  const response = await injectPublicPageMeta(missingContext, new URL(url), shell());
  assert.equal(response.status, 200, 'Reserved, preview and custom routes must not be changed: '+url);
}
const staticResponse = await injectPublicPageMeta(missingContext, new URL('https://pagero.kr/qa-static'), new Response('<html><body><main>Static page</main></body></html>', {headers:{'Content-Type':'text/html'}}));
assert.equal(staticResponse.status, 200, 'Static routes must not be mistaken for missing slugs');
const dbUnavailable = await injectPublicPageMeta({request:{method:'GET'},env:{}}, new URL('https://pagero.kr/qa-missing-page'), shell());
assert.equal(dbUnavailable.status, 200, 'Unavailable D1 must not deindex customer pages');
const valid = await injectPublicPageMeta(requestContext(async () => ({slug:'qa-existing',title:'Existing',page_json:'{"title":"Existing"}'})), new URL('https://pagero.kr/qa-existing'), shell());
assert.equal(valid.status, 200, 'Existing customer page must remain available');
assert.equal(valid.headers.get('X-Robots-Tag'), null);
assert((await valid.text()).includes('Existing'));

const ads = load('ads.txt');
const entry = `google.com, pub-${publisher}, DIRECT, f08c47fec0942fa0`;
if (!ads.split(/\r?\n/).some((line) => line.trim() === entry)) {
  throw new Error('AdSense check: root ads.txt does not authorize the account');
}

const robots = load('robots.txt');
if (/^Disallow:\s*\/\s*$/im.test(robots)) {
  throw new Error('AdSense check: robots.txt blocks the root site');
}
if (!load('sitemap.xml').includes('https://pagero.kr/')) {
  throw new Error('AdSense check: root sitemap is missing pagero.kr');
}

console.log('AdSense build checks passed: root publisher metadata, ads.txt, robots and sitemap');
