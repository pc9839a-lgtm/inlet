import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { onRequest as rootPage } from '../functions/index.js';
import { injectPageroRootSeo } from '../functions/lib/pageroRootSeo.js';
import { injectPageroStaticSeo } from '../functions/lib/pageroStaticSeo.js';
import { isLifeEditorialAdPage, removeLifeGoogleAds } from '../functions/life/[[path]].js';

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
