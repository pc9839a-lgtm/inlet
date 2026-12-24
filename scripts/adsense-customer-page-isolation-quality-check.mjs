import assert from 'node:assert/strict';
import { onRequest as onRootMiddleware } from '../functions/_middleware.js';
import { stripPlatformAdsFromCustomerPage, injectPublicPageMeta } from '../functions/lib/publicPageMeta.js';

const pub = 'ca-pub-1906196934401001';
const sharedHtml = `<!doctype html><html lang="ko"><head>
<meta name="google-adsense-account" content="${pub}">
<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${pub}" crossorigin="anonymous"></script>
<title>Shared shell</title>
</head><body><main>Customer landing page original content</main></body></html>`;

const stripped = stripPlatformAdsFromCustomerPage(sharedHtml);
assert(!stripped.includes('google-adsense-account'));
assert(!stripped.includes('pagead2.googlesyndication.com'));
assert(stripped.includes('Customer landing page original content'));

const row = {
  slug: 'demo-customer',
  title: 'Customer demo page',
  page_json: JSON.stringify({ meta: { title: 'Customer demo page', desc: 'Customer-owned public page.' } }),
  revision: 1,
  updated_at: '2026-10-22',
};
const db = {
  prepare() {
    return { bind() { return { first: async () => row }; } };
  },
};
const context = { request: new Request('https://pagero.kr/demo-customer'), env: { DB: db } };
const url = new URL(context.request.url);
const input = new Response(sharedHtml, { headers: { 'content-type': 'text/html' } });
const result = await injectPublicPageMeta(context, url, input);
const published = await result.text();
assert(!published.includes('google-adsense-account'));
assert(!published.includes('pagead2.googlesyndication.com'));
assert(published.includes('Customer landing page original content'));
assert(published.includes('Customer demo page'));

const rootUrl = new URL('https://pagero.kr/');
const rootInput = new Response(sharedHtml, { headers: { 'content-type': 'text/html' } });
const rootResult = await injectPublicPageMeta({request: new Request(rootUrl), env: {}}, rootUrl, rootInput);
const home = await rootResult.text();
assert(home.includes('google-adsense-account'));
assert(home.includes('pagead2.googlesyndication.com'));


// Protected workspace routes use the same index.html as the public site.
// Their content must remain intact but AdSense must not run on these screens.
for (const path of ['/login', '/signup', '/app', '/app/editor', '/dashboard', '/account', '/admin', '/invite']) {
  const response = await onRootMiddleware({
    request: new Request('https://pagero.kr' + path),
    env: {
      ASSETS: {fetch: async () => new Response(sharedHtml, {headers: {'content-type': 'text/html'}})},
    },
    next: async () => { throw new Error('protected route escaped SPA shell: ' + path); },
  });
  const body = await response.text();
  assert.equal(response.status, 200, path);
  assert.match(response.headers.get('x-robots-tag') || '', /noindex/i, path);
  assert(!body.includes('google-adsense-account'), path + ' inherited publisher meta');
  assert(!body.includes('pagead2.googlesyndication.com'), path + ' loaded Auto Ads');
  assert(body.includes('Customer landing page original content'), path + ' changed the SPA shell');
}

// Regression: the shared Vite shell is also used when no slug can be
// resolved, the database is unavailable, or a reserved route is returned
// without a customer record. These must never inherit platform monetization.
const fallbackHtml = sharedHtml
  .replace('</head>', '<!-- PAGERO_GA4_FIRST_PARTY_ONLY --></head>')
  .replace('<main>', '<div id="root"></div><main>');
const fallbackResponse = () => new Response(fallbackHtml, {
  headers: { 'content-type': 'text/html; charset=utf-8', 'etag': '"old-html"', 'content-length': String(fallbackHtml.length) },
});
const missingDb = { prepare: () => ({ bind: () => ({ first: async () => null }) }) };
for (const [path, env] of [
  ['/embed/', { DB: missingDb }],
  ['/embed/map/example', {}],
  ['/customer-db-unavailable', {}],
  ['/preview/missing', {}],
]) {
  const uri = new URL('https://pagero.kr' + path);
  const result = await injectPublicPageMeta({ request: new Request(uri), env }, uri, fallbackResponse());
  const body = await result.text();
  assert.equal(result.status, 200, path + ' must preserve original status');
  assert.equal(body, stripPlatformAdsFromCustomerPage(fallbackHtml), path + ' must only remove platform ad tags');
  assert.equal(result.headers.get('etag'), null, path + ' must discard stale body metadata');
  assert.equal(result.headers.get('content-length'), null, path + ' must discard stale length');
}

// Exercise the actual root middleware wrapping the embed fallback, not
// merely the isolated metadata function.
const embedded = await onRootMiddleware({
  request: new Request('https://pagero.kr/embed/'),
  env: { DB: missingDb },
  next: async () => fallbackResponse(),
});
assert.equal(await embedded.text(), stripPlatformAdsFromCustomerPage(fallbackHtml));

// A genuine non-shell document is not a customer SPA fallback; preserve it.
const staticUrl = new URL('https://pagero.kr/guide/');
const staticResult = await injectPublicPageMeta({request: new Request(staticUrl), env: {}}, staticUrl,
  new Response(sharedHtml, {headers: {'content-type': 'text/html'}}));
assert.equal(await staticResult.text(), sharedHtml, 'Unrelated static publisher HTML must remain intact');

// LIFE owns its own editorial-only ad policy. The platform isolation layer
// must not change this HTML or override the LIFE proxy's decision.
const lifeUrl = new URL('https://pagero.kr/life/car/verified-guide/');
const lifeResult = await injectPublicPageMeta({request: new Request(lifeUrl), env: {}}, lifeUrl, fallbackResponse());
assert.equal(await lifeResult.text(), fallbackHtml, 'LIFE ad policy must stay with the LIFE proxy');

// An embed JS response must not be replaced with or altered as HTML.
const embedJsUrl = new URL('https://pagero.kr/embed/form.js');
const embedJs = '/* existing embed loader */';
const embedJsResult = await injectPublicPageMeta({request: new Request(embedJsUrl), env: {}}, embedJsUrl,
  new Response(embedJs, {headers: {'content-type': 'application/javascript'}}));
assert.equal(await embedJsResult.text(), embedJs, 'Embed asset must be preserved');

console.log('PASS: protected workspace shells exclude AdSense; customer pages isolate monetization; public homepage retains publisher verification.');

