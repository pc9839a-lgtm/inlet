import { execFileSync } from 'node:child_process';

const baseInput = String(process.argv[2] || process.env.INLET_DEPLOY_URL || '').trim();

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeBaseUrl(value) {
  assert(value, 'deployment live asset check requires a deployment URL');
  const url = new URL(value);
  assert(url.protocol === 'https:' || url.hostname === 'localhost', `unsupported deployment URL: ${value}`);
  url.pathname = '/';
  url.search = '';
  url.hash = '';
  return url;
}

function isAssetUrl(url, origin) {
  return url.origin === origin && url.pathname.startsWith('/assets/') && /\.(?:js|css)$/.test(url.pathname);
}

function addAssetRef(refs, queue, currentUrl, rawRef, origin) {
  try {
    const cleanRef = String(rawRef || '').replace(/&amp;/g, '&');
    // Vite may emit runtime chunk refs as "assets/<file>" even when the
    // importing chunk itself already lives under /assets/. Treat those as
    // deployment-root assets, otherwise URL resolution produces /assets/assets/.
    const normalizedRef = cleanRef.startsWith('assets/') ? `/${cleanRef}` : cleanRef;
    const resolved = new URL(normalizedRef, currentUrl);
    resolved.hash = '';
    if (!isAssetUrl(resolved, origin)) return;
    const key = resolved.toString();
    if (refs.has(key)) return;
    refs.add(key);
    queue.push(resolved);
  } catch {}
}

async function fetchWithRetry(url, options = {}, attempts = 5) {
  const { acceptStatuses = [], ...fetchOptions } = options;
  const accepted = new Set(acceptStatuses.map(Number));
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        redirect: 'follow',
        cache: 'no-store',
        signal: fetchOptions.signal || AbortSignal.timeout(15000),
        ...fetchOptions,
        headers: {
          'cache-control': 'no-cache',
          pragma: 'no-cache',
          ...(fetchOptions.headers || {}),
        },
      });
      if (response.ok || accepted.has(response.status)) return response;
      lastError = new Error(`${url} returned HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    if (attempt < attempts) await sleep(900 * attempt);
  }
  throw lastError || new Error(`failed to fetch ${url}`);
}

function smokeUrl(baseUrl, pathname, params = {}) {
  const url = new URL(pathname, baseUrl);
  url.searchParams.set('__deploy_smoke', String(Date.now()));
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, String(value)));
  return url;
}

function htmlCacheIsSafe(value = '') {
  const cache = String(value || '').toLowerCase();
  return cache.includes('no-store') || cache.includes('no-cache');
}

async function checkHtmlRoute(baseUrl, pathname, label) {
  const url = smokeUrl(baseUrl, pathname);
  const response = await fetchWithRetry(url);
  const type = String(response.headers.get('content-type') || '').toLowerCase();
  const cache = String(response.headers.get('cache-control') || '').toLowerCase();
  const html = await response.text();
  const robots = String(response.headers.get('x-robots-tag') || '').toLowerCase();

  assert(type.includes('text/html'), `${label} must return HTML, received ${type || 'unknown content type'}`);
  assert(htmlCacheIsSafe(cache), `${label} HTML cache policy is unsafe: ${cache || 'missing'}`);
  assert(/<div\s+id=["']root["']/i.test(html), `${label} HTML is missing the React root`);

  return {
    label,
    path: pathname,
    status: response.status,
    type,
    cache,
    robots,
    finalUrl: response.url,
    html,
  };
}

async function checkJsonRoute(baseUrl, pathname, label, expectedStatuses, params = {}) {
  const url = smokeUrl(baseUrl, pathname, params);
  const response = await fetchWithRetry(url, { acceptStatuses: expectedStatuses });
  const type = String(response.headers.get('content-type') || '').toLowerCase();
  const text = await response.text();

  assert(expectedStatuses.includes(response.status), `${label} returned HTTP ${response.status}; expected ${expectedStatuses.join(' or ')}`);
  assert(type.includes('application/json') || type.includes('+json'), `${label} must return JSON, received ${type || 'unknown content type'}`);
  assert(text.trim(), `${label} returned an empty JSON response`);
  assert(!/<(?:!doctype|html|body)\b/i.test(text), `${label} returned the SPA HTML fallback instead of a Functions response`);

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`${label} returned invalid JSON`);
  }
  assert(data && typeof data === 'object', `${label} returned an invalid JSON payload`);

  return {
    label,
    path: `${url.pathname}${url.search}`,
    status: response.status,
    type,
    code: String(data.code || data.errorCode || ''),
  };
}


async function checkCrawlerFile(baseUrl, pathname, label, expectedType, requiredTokens) {
  const url = smokeUrl(baseUrl, pathname);
  const response = await fetchWithRetry(url);
  const type = String(response.headers.get('content-type') || '').toLowerCase();
  const content = await response.text();

  assert(type.includes(expectedType), `${label} must return ${expectedType}, received ${type || 'unknown content type'}`);
  assert(content.trim(), `${label} returned an empty response`);
  assert(!/<(?:!doctype|html|head|body)\b/i.test(content), `${label} returned the SPA HTML fallback`);
  for (const token of requiredTokens) {
    assert(content.includes(token), `${label} is missing required token ${token}`);
  }
  return { label, path: pathname, status: response.status, type };
}

function assertPrivateRouteNoindex(route) {
  const policy = String(route.robots || '').toLowerCase();
  assert(/(?:^|,)\s*noindex\b/.test(policy), `${route.label} must send X-Robots-Tag: noindex (received: ${policy || 'missing'})`);
}

const baseUrl = normalizeBaseUrl(baseInput);
const routeChecks = [];
const htmlRoutes = [];
const manifestResponse = await fetchWithRetry(smokeUrl(baseUrl, '/deployment.json'));
assert((manifestResponse.headers.get('content-type') || '').includes('application/json'), 'Deployment provenance must be JSON');
const manifest = await manifestResponse.json();
assert(manifest.repository === 'pc9839a-lgtm/inlet' && /^[0-9a-f]{40}$/i.test(manifest.commit || ''), 'Deployment provenance missing or invalid');
const expectedCommit = String(process.env.INLET_EXPECTED_DEPLOY_SHA || '').trim();
if (expectedCommit || process.env.GITHUB_WORKFLOW === 'Deploy Cloudflare Pages') {
  const checkoutCommit = expectedCommit || execFileSync('git', ['rev-parse','HEAD'], {encoding:'utf8'}).trim();
  assert(manifest.commit === checkoutCommit, 'Wrong deployed commit: '+manifest.commit+' expected '+checkoutCommit);
}
routeChecks.push({label:'Deployment source commit',path:'/deployment.json',status:manifestResponse.status,commit:manifest.commit});
const root = await checkHtmlRoute(baseUrl, '/', 'Deployment root');
htmlRoutes.push(root);
assert(root.html.includes('google-adsense-account'), 'Production root lost publisher ownership verification');
assert(!root.html.includes('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'), 'Production root must not load Auto ads');
for (const token of ['/life/food/', '/life/finance/', '/guide/', 'pagero-ssr-life-title']) {
  assert(root.html.includes(token), 'Production root missing discovery link: '+token);
}
routeChecks.push({ label: root.label, path: root.path, status: root.status, type: root.type, cache: root.cache, finalUrl: root.finalUrl });

for (const [pathname, label] of [
  ['/login', 'Login route'],
  ['/signup', 'Signup route'],
  ['/about', 'Static information route'],
  ['/contact', 'Contact route'],
  ['/privacy', 'Privacy policy route'],
  ['/terms', 'Terms of service route'],
  ['/app', 'Authenticated workspace shell'],
]) {
  const result = await checkHtmlRoute(baseUrl, pathname, label);
  if (['/login', '/signup', '/app'].includes(pathname)) assertPrivateRouteNoindex(result);
  htmlRoutes.push(result);
  assert(!result.html.includes('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'), label+' unexpectedly loads Google ads');
  if (pathname === '/privacy') {
    for (const token of ['Google AdSense','쿠키','https://adssettings.google.com/']) {
      assert(result.html.includes(token), 'Production privacy notice missing: '+token);
    }
  }
  routeChecks.push({ label: result.label, path: result.path, status: result.status, type: result.type, cache: result.cache, robots: result.robots, finalUrl: result.finalUrl });
}

routeChecks.push(await checkCrawlerFile(
  baseUrl,
  '/robots.txt',
  'Public crawler policy',
  'text/plain',
  [
    'User-agent: *',
    'Allow: /app
));
routeChecks.push(await checkCrawlerFile(
  baseUrl,
  '/sitemap.xml',
  'Public sitemap',
  'xml',
  ['<urlset', '<loc>https://pagero.kr/</loc>', '<loc>https://pagero.kr/privacy</loc>', '<loc>https://pagero.kr/terms</loc>'],
));

routeChecks.push(await checkJsonRoute(
  baseUrl,
  '/api/admin/summary',
  'Protected admin Functions route',
  [401, 403],
));

const missingPublicSlug = `deploy-smoke-missing-${Date.now()}`;
routeChecks.push(await checkJsonRoute(
  baseUrl,
  `/api/pages/${missingPublicSlug}`,
  'Public page Functions route',
  [404],
  { public: 1, fresh: Date.now() },
));

// Check the actual missing landing HTML, not only its JSON API.
const missingUrl = smokeUrl(baseUrl, '/'+missingPublicSlug);
const missingHtmlResponse = await fetchWithRetry(missingUrl, { acceptStatuses: [404] });
assert(missingHtmlResponse.status === 404, 'Missing landing HTML must return HTTP 404');
assertPrivateRouteNoindex({label:'Missing landing page',robots:missingHtmlResponse.headers.get('x-robots-tag')});
assert(!(await missingHtmlResponse.text()).includes('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'), 'Missing page unexpectedly loads Google ads');
routeChecks.push({label:'Missing landing HTML',path:missingUrl.pathname,status:missingHtmlResponse.status});
routeChecks.push(await checkCrawlerFile(baseUrl, '/ads.txt', 'Publisher ads.txt', 'text/plain', ['google.com, pub-1906196934401001, DIRECT, f08c47fec0942fa0']));
routeChecks.push(await checkCrawlerFile(baseUrl, '/life/sitemap.xml', 'LIFE sitemap', 'xml', ['<urlset','https://pagero.kr/life/']));
routeChecks.push(await checkCrawlerFile(baseUrl, '/life/rss.xml', 'LIFE published RSS', 'xml', ['<rss','<item>','https://pagero.kr/life/']));
const lifePrivacyResponse = await fetchWithRetry(smokeUrl(baseUrl, '/life/'));
assert(lifePrivacyResponse.headers.get('x-pagero-life-privacy') === 'credential-isolation-v1', 'LIFE credential isolation proxy is not active');
assert(!lifePrivacyResponse.headers.has('set-cookie'), 'LIFE proxy unexpectedly forwards cookies');
assert(!(await lifePrivacyResponse.text()).includes('data-pagero-adsense-loader'), 'LIFE home must not execute Google ads');
routeChecks.push({label:'LIFE privacy isolation',path:'/life/',status:lifePrivacyResponse.status});

// Check the actual public content links, not merely the sitemap/RSS tokens.
// Limit the sample to the six homepage categories and three recent feed entries.
const lifePaths = ['/life/car/','/life/support/','/life/food/','/life/finance/','/life/topics/','/life/today/'];
const feedResponse = await fetchWithRetry(smokeUrl(baseUrl,'/life/rss.xml'));
const feedXml = await feedResponse.text();
const recentLinks = [...new Set([...feedXml.matchAll(/<link>\s*(https:\/\/pagero\.kr\/life\/(?:car|support|food)\/[a-z0-9-]+\/)\s*<\/link>/gi)].map(m=>new URL(m[1]).pathname))].slice(0,3);
assert(recentLinks.length === 3, 'LIFE RSS has fewer than three valid editorial article links');
// Search Console report (2026-11-27): these six public pages had previously
// been excluded by noindex. Test each on every deployment, not a random sample.
const reportedNoindexPaths = [
  '/life/support/childcare-service-government-support-2026/',
  '/life/car/car-inspection-period/',
  '/life/support/child-allowance-2026/',
  '/life/car/car-joint-ownership-change/',
  '/life/about/',
  '/life/support/small-business-management-voucher-2026/',
];
const publicLifePaths = [...new Set([...lifePaths,...recentLinks,...reportedNoindexPaths])];
for (const pathname of publicLifePaths) {
  const response = await fetchWithRetry(smokeUrl(baseUrl, pathname));
  assert(response.status === 200, 'LIFE content is unavailable: '+pathname);
  assert(new URL(response.url).origin === baseUrl.origin, 'LIFE content redirected away from the tested deployment: '+pathname);
  assert((response.headers.get('content-type') || '').includes('text/html'), 'LIFE content must return HTML: '+pathname);
  assert(response.headers.get('x-pagero-life-privacy') === 'credential-isolation-v1', 'LIFE privacy guard missing: '+pathname);
  const content = await response.text();
  assert(!/<meta\b[^>]*name=["']robots["'][^>]*content=["'][^"']*\bnoindex\b/i.test(content), 'Public LIFE page unexpectedly noindexed: '+pathname);
  const canonicalTags = [...content.matchAll(/<link\b[^>]*\brel=["']canonical["'][^>]*>/gi)];
  assert(canonicalTags.length === 1 && canonicalTags[0][0].includes('href="https://pagero.kr'+pathname+'"'), 'Wrong or duplicate canonical LIFE URL: '+pathname);
  if (baseUrl.hostname === 'pagero.kr') {
    assert(!/\bnoindex\b/i.test(response.headers.get('x-robots-tag') || ''), 'Public LIFE response header blocks indexing: '+pathname);
  } else {
    assert(/\bnoindex\b/i.test(response.headers.get('x-robots-tag') || ''), 'LIFE preview must remain noindex: '+pathname);
  }
  assert(!/<script\b[^>]*src=["'][^"']*\/adsbygoogle\.js/i.test(content), 'Unguarded Google ad loader: '+pathname);
  if (lifePaths.includes(pathname) || baseUrl.hostname !== 'pagero.kr') {
    assert(!/data-pagero-adsense-loader|adsbygoogle\.js/.test(content), 'Ads must not execute on LIFE hubs or preview hosts: '+pathname);
  }
  routeChecks.push({label:'LIFE content link',path:pathname,status:response.status});
}
// Preserve intentional exclusions. Do not turn legacy subpages into duplicate indexed guides.
for (const pathname of ['/life/car/car-inspection-period/2/','/life/support/ev-subsidy-search/3/']) {
  const response = await fetchWithRetry(smokeUrl(baseUrl, pathname));
  const content = await response.text();
  assert(response.status === 200 && /<meta\b[^>]*name=["']robots["'][^>]*content=["'][^"']*\bnoindex\b/i.test(content), 'Legacy continuation must remain noindex: '+pathname);
  assert(!/data-pagero-adsense-loader|adsbygoogle\.js/.test(content), 'Legacy continuation must not load ads: '+pathname);
  routeChecks.push({label:'Intentional LIFE noindex',path:pathname,status:response.status});
}
const missingLifePath = '/life/car/deploy-smoke-missing-'+Date.now()+'/';
const missingLifeResponse = await fetchWithRetry(smokeUrl(baseUrl, missingLifePath), {acceptStatuses:[404]});
assert(missingLifeResponse.status === 404, 'Missing LIFE content must return 404');
assertPrivateRouteNoindex({label:'Missing LIFE content',robots:missingLifeResponse.headers.get('x-robots-tag')});
assert(!(await missingLifeResponse.text()).includes('adsbygoogle.js'), 'Missing LIFE content must not load ads');
routeChecks.push({label:'Missing LIFE content',path:missingLifePath,status:404});


const assetSeed = htmlRoutes.find((route) => /(?:src|href)=["'][^"']*\/assets\/[^"']+\.(?:js|css)(?:[?#][^"']*)?["']/i.test(route.html));
assert(
  assetSeed,
  `no checked HTML route references the current /assets/ runtime (requested=${baseUrl.toString()})`,
);

const html = assetSeed.html;
const refs = new Set();
const queue = [];
for (const match of html.matchAll(/(?:src|href)=["']([^"']+\.(?:js|css)(?:[?#][^"']*)?)["']/g)) {
  // Public "/" can be a server-rendered marketing shell with legacy c63 assets.
  // Seed the current Vite graph from an authenticated-SPA HTML route (normally
  // /login), while keeping every root-relative asset on the requested deployment
  // origin so exact-deployment validation remains exact.
  addAssetRef(refs, queue, baseUrl, match[1], baseUrl.origin);
}
assert(
  queue.length > 0,
  `runtime shell did not yield any /assets/ JS/CSS references (seed=${assetSeed.path}, requested=${baseUrl.toString()})`,
);

const checked = [];
const maxAssets = 250;
while (queue.length) {
  assert(checked.length < maxAssets, `deployment asset graph exceeded ${maxAssets} files`);
  const assetUrl = queue.shift();
  const response = await fetchWithRetry(assetUrl);
  const type = String(response.headers.get('content-type') || '').toLowerCase();
  const cache = String(response.headers.get('cache-control') || '').toLowerCase();
  const isJs = assetUrl.pathname.endsWith('.js');
  const expectedType = isJs ? ['javascript', 'ecmascript'] : ['text/css'];

  assert(expectedType.some((token) => type.includes(token)), `${assetUrl.pathname} returned an invalid content type: ${type || 'missing'}`);
  assert(cache.includes('immutable') && /max-age=(?:31536000|[4-9]\d{7,})/.test(cache), `${assetUrl.pathname} is not immutable for one year: ${cache || 'missing'}`);

  const source = await response.text();
  assert(source.length > 0, `${assetUrl.pathname} returned an empty response`);
  checked.push({
    path: assetUrl.pathname,
    type,
    bytes: Buffer.byteLength(source),
  });

  if (!isJs) continue;
  for (const match of source.matchAll(/["']((?:\.{1,2}\/|\/?assets\/)[^"']+\.(?:js|css)(?:[?#][^"']*)?)["']/g)) {
    addAssetRef(refs, queue, assetUrl, match[1], baseUrl.origin);
  }
}

console.log(JSON.stringify({
  ok: true,
  deploymentUrl: baseUrl.toString(),
  routeChecks,
  indexCache: root.cache,
  assetSeedRoute: assetSeed.path,
  assetSeedFinalUrl: assetSeed.finalUrl,
  checkedAssetCount: checked.length,
  checkedAssetBytes: checked.reduce((sum, asset) => sum + asset.bytes, 0),
  assets: checked.map((asset) => asset.path),
}, null, 2));
,
    'Allow: /app/
));
routeChecks.push(await checkCrawlerFile(
  baseUrl,
  '/sitemap.xml',
  'Public sitemap',
  'xml',
  ['<urlset', '<loc>https://pagero.kr/</loc>', '<loc>https://pagero.kr/privacy</loc>', '<loc>https://pagero.kr/terms</loc>'],
));

routeChecks.push(await checkJsonRoute(
  baseUrl,
  '/api/admin/summary',
  'Protected admin Functions route',
  [401, 403],
));

const missingPublicSlug = `deploy-smoke-missing-${Date.now()}`;
routeChecks.push(await checkJsonRoute(
  baseUrl,
  `/api/pages/${missingPublicSlug}`,
  'Public page Functions route',
  [404],
  { public: 1, fresh: Date.now() },
));

// Check the actual missing landing HTML, not only its JSON API.
const missingUrl = smokeUrl(baseUrl, '/'+missingPublicSlug);
const missingHtmlResponse = await fetchWithRetry(missingUrl, { acceptStatuses: [404] });
assert(missingHtmlResponse.status === 404, 'Missing landing HTML must return HTTP 404');
assertPrivateRouteNoindex({label:'Missing landing page',robots:missingHtmlResponse.headers.get('x-robots-tag')});
assert(!(await missingHtmlResponse.text()).includes('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'), 'Missing page unexpectedly loads Google ads');
routeChecks.push({label:'Missing landing HTML',path:missingUrl.pathname,status:missingHtmlResponse.status});
routeChecks.push(await checkCrawlerFile(baseUrl, '/ads.txt', 'Publisher ads.txt', 'text/plain', ['google.com, pub-1906196934401001, DIRECT, f08c47fec0942fa0']));
routeChecks.push(await checkCrawlerFile(baseUrl, '/life/sitemap.xml', 'LIFE sitemap', 'xml', ['<urlset','https://pagero.kr/life/']));
routeChecks.push(await checkCrawlerFile(baseUrl, '/life/rss.xml', 'LIFE published RSS', 'xml', ['<rss','<item>','https://pagero.kr/life/']));
const lifePrivacyResponse = await fetchWithRetry(smokeUrl(baseUrl, '/life/'));
assert(lifePrivacyResponse.headers.get('x-pagero-life-privacy') === 'credential-isolation-v1', 'LIFE credential isolation proxy is not active');
assert(!lifePrivacyResponse.headers.has('set-cookie'), 'LIFE proxy unexpectedly forwards cookies');
assert(!(await lifePrivacyResponse.text()).includes('data-pagero-adsense-loader'), 'LIFE home must not execute Google ads');
routeChecks.push({label:'LIFE privacy isolation',path:'/life/',status:lifePrivacyResponse.status});

// Check the actual public content links, not merely the sitemap/RSS tokens.
// Limit the sample to the six homepage categories and three recent feed entries.
const lifePaths = ['/life/car/','/life/support/','/life/food/','/life/finance/','/life/topics/','/life/today/'];
const feedResponse = await fetchWithRetry(smokeUrl(baseUrl,'/life/rss.xml'));
const feedXml = await feedResponse.text();
const recentLinks = [...new Set([...feedXml.matchAll(/<link>\s*(https:\/\/pagero\.kr\/life\/(?:car|support|food)\/[a-z0-9-]+\/)\s*<\/link>/gi)].map(m=>new URL(m[1]).pathname))].slice(0,3);
assert(recentLinks.length === 3, 'LIFE RSS has fewer than three valid editorial article links');
// Search Console report (2026-11-27): these six public pages had previously
// been excluded by noindex. Test each on every deployment, not a random sample.
const reportedNoindexPaths = [
  '/life/support/childcare-service-government-support-2026/',
  '/life/car/car-inspection-period/',
  '/life/support/child-allowance-2026/',
  '/life/car/car-joint-ownership-change/',
  '/life/about/',
  '/life/support/small-business-management-voucher-2026/',
];
const publicLifePaths = [...new Set([...lifePaths,...recentLinks,...reportedNoindexPaths])];
for (const pathname of publicLifePaths) {
  const response = await fetchWithRetry(smokeUrl(baseUrl, pathname));
  assert(response.status === 200, 'LIFE content is unavailable: '+pathname);
  assert(new URL(response.url).origin === baseUrl.origin, 'LIFE content redirected away from the tested deployment: '+pathname);
  assert((response.headers.get('content-type') || '').includes('text/html'), 'LIFE content must return HTML: '+pathname);
  assert(response.headers.get('x-pagero-life-privacy') === 'credential-isolation-v1', 'LIFE privacy guard missing: '+pathname);
  const content = await response.text();
  assert(!/<meta\b[^>]*name=["']robots["'][^>]*content=["'][^"']*\bnoindex\b/i.test(content), 'Public LIFE page unexpectedly noindexed: '+pathname);
  const canonicalTags = [...content.matchAll(/<link\b[^>]*\brel=["']canonical["'][^>]*>/gi)];
  assert(canonicalTags.length === 1 && canonicalTags[0][0].includes('href="https://pagero.kr'+pathname+'"'), 'Wrong or duplicate canonical LIFE URL: '+pathname);
  if (baseUrl.hostname === 'pagero.kr') {
    assert(!/\bnoindex\b/i.test(response.headers.get('x-robots-tag') || ''), 'Public LIFE response header blocks indexing: '+pathname);
  } else {
    assert(/\bnoindex\b/i.test(response.headers.get('x-robots-tag') || ''), 'LIFE preview must remain noindex: '+pathname);
  }
  assert(!/<script\b[^>]*src=["'][^"']*\/adsbygoogle\.js/i.test(content), 'Unguarded Google ad loader: '+pathname);
  if (lifePaths.includes(pathname) || baseUrl.hostname !== 'pagero.kr') {
    assert(!/data-pagero-adsense-loader|adsbygoogle\.js/.test(content), 'Ads must not execute on LIFE hubs or preview hosts: '+pathname);
  }
  routeChecks.push({label:'LIFE content link',path:pathname,status:response.status});
}
// Preserve intentional exclusions. Do not turn legacy subpages into duplicate indexed guides.
for (const pathname of ['/life/car/car-inspection-period/2/','/life/support/ev-subsidy-search/3/']) {
  const response = await fetchWithRetry(smokeUrl(baseUrl, pathname));
  const content = await response.text();
  assert(response.status === 200 && /<meta\b[^>]*name=["']robots["'][^>]*content=["'][^"']*\bnoindex\b/i.test(content), 'Legacy continuation must remain noindex: '+pathname);
  assert(!/data-pagero-adsense-loader|adsbygoogle\.js/.test(content), 'Legacy continuation must not load ads: '+pathname);
  routeChecks.push({label:'Intentional LIFE noindex',path:pathname,status:response.status});
}
const missingLifePath = '/life/car/deploy-smoke-missing-'+Date.now()+'/';
const missingLifeResponse = await fetchWithRetry(smokeUrl(baseUrl, missingLifePath), {acceptStatuses:[404]});
assert(missingLifeResponse.status === 404, 'Missing LIFE content must return 404');
assertPrivateRouteNoindex({label:'Missing LIFE content',robots:missingLifeResponse.headers.get('x-robots-tag')});
assert(!(await missingLifeResponse.text()).includes('adsbygoogle.js'), 'Missing LIFE content must not load ads');
routeChecks.push({label:'Missing LIFE content',path:missingLifePath,status:404});


const assetSeed = htmlRoutes.find((route) => /(?:src|href)=["'][^"']*\/assets\/[^"']+\.(?:js|css)(?:[?#][^"']*)?["']/i.test(route.html));
assert(
  assetSeed,
  `no checked HTML route references the current /assets/ runtime (requested=${baseUrl.toString()})`,
);

const html = assetSeed.html;
const refs = new Set();
const queue = [];
for (const match of html.matchAll(/(?:src|href)=["']([^"']+\.(?:js|css)(?:[?#][^"']*)?)["']/g)) {
  // Public "/" can be a server-rendered marketing shell with legacy c63 assets.
  // Seed the current Vite graph from an authenticated-SPA HTML route (normally
  // /login), while keeping every root-relative asset on the requested deployment
  // origin so exact-deployment validation remains exact.
  addAssetRef(refs, queue, baseUrl, match[1], baseUrl.origin);
}
assert(
  queue.length > 0,
  `runtime shell did not yield any /assets/ JS/CSS references (seed=${assetSeed.path}, requested=${baseUrl.toString()})`,
);

const checked = [];
const maxAssets = 250;
while (queue.length) {
  assert(checked.length < maxAssets, `deployment asset graph exceeded ${maxAssets} files`);
  const assetUrl = queue.shift();
  const response = await fetchWithRetry(assetUrl);
  const type = String(response.headers.get('content-type') || '').toLowerCase();
  const cache = String(response.headers.get('cache-control') || '').toLowerCase();
  const isJs = assetUrl.pathname.endsWith('.js');
  const expectedType = isJs ? ['javascript', 'ecmascript'] : ['text/css'];

  assert(expectedType.some((token) => type.includes(token)), `${assetUrl.pathname} returned an invalid content type: ${type || 'missing'}`);
  assert(cache.includes('immutable') && /max-age=(?:31536000|[4-9]\d{7,})/.test(cache), `${assetUrl.pathname} is not immutable for one year: ${cache || 'missing'}`);

  const source = await response.text();
  assert(source.length > 0, `${assetUrl.pathname} returned an empty response`);
  checked.push({
    path: assetUrl.pathname,
    type,
    bytes: Buffer.byteLength(source),
  });

  if (!isJs) continue;
  for (const match of source.matchAll(/["']((?:\.{1,2}\/|\/?assets\/)[^"']+\.(?:js|css)(?:[?#][^"']*)?)["']/g)) {
    addAssetRef(refs, queue, assetUrl, match[1], baseUrl.origin);
  }
}

console.log(JSON.stringify({
  ok: true,
  deploymentUrl: baseUrl.toString(),
  routeChecks,
  indexCache: root.cache,
  assetSeedRoute: assetSeed.path,
  assetSeedFinalUrl: assetSeed.finalUrl,
  checkedAssetCount: checked.length,
  checkedAssetBytes: checked.reduce((sum, asset) => sum + asset.bytes, 0),
  assets: checked.map((asset) => asset.path),
}, null, 2));
,
    'Allow: /app.html
));
routeChecks.push(await checkCrawlerFile(
  baseUrl,
  '/sitemap.xml',
  'Public sitemap',
  'xml',
  ['<urlset', '<loc>https://pagero.kr/</loc>', '<loc>https://pagero.kr/privacy</loc>', '<loc>https://pagero.kr/terms</loc>'],
));

routeChecks.push(await checkJsonRoute(
  baseUrl,
  '/api/admin/summary',
  'Protected admin Functions route',
  [401, 403],
));

const missingPublicSlug = `deploy-smoke-missing-${Date.now()}`;
routeChecks.push(await checkJsonRoute(
  baseUrl,
  `/api/pages/${missingPublicSlug}`,
  'Public page Functions route',
  [404],
  { public: 1, fresh: Date.now() },
));

// Check the actual missing landing HTML, not only its JSON API.
const missingUrl = smokeUrl(baseUrl, '/'+missingPublicSlug);
const missingHtmlResponse = await fetchWithRetry(missingUrl, { acceptStatuses: [404] });
assert(missingHtmlResponse.status === 404, 'Missing landing HTML must return HTTP 404');
assertPrivateRouteNoindex({label:'Missing landing page',robots:missingHtmlResponse.headers.get('x-robots-tag')});
assert(!(await missingHtmlResponse.text()).includes('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'), 'Missing page unexpectedly loads Google ads');
routeChecks.push({label:'Missing landing HTML',path:missingUrl.pathname,status:missingHtmlResponse.status});
routeChecks.push(await checkCrawlerFile(baseUrl, '/ads.txt', 'Publisher ads.txt', 'text/plain', ['google.com, pub-1906196934401001, DIRECT, f08c47fec0942fa0']));
routeChecks.push(await checkCrawlerFile(baseUrl, '/life/sitemap.xml', 'LIFE sitemap', 'xml', ['<urlset','https://pagero.kr/life/']));
routeChecks.push(await checkCrawlerFile(baseUrl, '/life/rss.xml', 'LIFE published RSS', 'xml', ['<rss','<item>','https://pagero.kr/life/']));
const lifePrivacyResponse = await fetchWithRetry(smokeUrl(baseUrl, '/life/'));
assert(lifePrivacyResponse.headers.get('x-pagero-life-privacy') === 'credential-isolation-v1', 'LIFE credential isolation proxy is not active');
assert(!lifePrivacyResponse.headers.has('set-cookie'), 'LIFE proxy unexpectedly forwards cookies');
assert(!(await lifePrivacyResponse.text()).includes('data-pagero-adsense-loader'), 'LIFE home must not execute Google ads');
routeChecks.push({label:'LIFE privacy isolation',path:'/life/',status:lifePrivacyResponse.status});

// Check the actual public content links, not merely the sitemap/RSS tokens.
// Limit the sample to the six homepage categories and three recent feed entries.
const lifePaths = ['/life/car/','/life/support/','/life/food/','/life/finance/','/life/topics/','/life/today/'];
const feedResponse = await fetchWithRetry(smokeUrl(baseUrl,'/life/rss.xml'));
const feedXml = await feedResponse.text();
const recentLinks = [...new Set([...feedXml.matchAll(/<link>\s*(https:\/\/pagero\.kr\/life\/(?:car|support|food)\/[a-z0-9-]+\/)\s*<\/link>/gi)].map(m=>new URL(m[1]).pathname))].slice(0,3);
assert(recentLinks.length === 3, 'LIFE RSS has fewer than three valid editorial article links');
// Search Console report (2026-11-27): these six public pages had previously
// been excluded by noindex. Test each on every deployment, not a random sample.
const reportedNoindexPaths = [
  '/life/support/childcare-service-government-support-2026/',
  '/life/car/car-inspection-period/',
  '/life/support/child-allowance-2026/',
  '/life/car/car-joint-ownership-change/',
  '/life/about/',
  '/life/support/small-business-management-voucher-2026/',
];
const publicLifePaths = [...new Set([...lifePaths,...recentLinks,...reportedNoindexPaths])];
for (const pathname of publicLifePaths) {
  const response = await fetchWithRetry(smokeUrl(baseUrl, pathname));
  assert(response.status === 200, 'LIFE content is unavailable: '+pathname);
  assert(new URL(response.url).origin === baseUrl.origin, 'LIFE content redirected away from the tested deployment: '+pathname);
  assert((response.headers.get('content-type') || '').includes('text/html'), 'LIFE content must return HTML: '+pathname);
  assert(response.headers.get('x-pagero-life-privacy') === 'credential-isolation-v1', 'LIFE privacy guard missing: '+pathname);
  const content = await response.text();
  assert(!/<meta\b[^>]*name=["']robots["'][^>]*content=["'][^"']*\bnoindex\b/i.test(content), 'Public LIFE page unexpectedly noindexed: '+pathname);
  const canonicalTags = [...content.matchAll(/<link\b[^>]*\brel=["']canonical["'][^>]*>/gi)];
  assert(canonicalTags.length === 1 && canonicalTags[0][0].includes('href="https://pagero.kr'+pathname+'"'), 'Wrong or duplicate canonical LIFE URL: '+pathname);
  if (baseUrl.hostname === 'pagero.kr') {
    assert(!/\bnoindex\b/i.test(response.headers.get('x-robots-tag') || ''), 'Public LIFE response header blocks indexing: '+pathname);
  } else {
    assert(/\bnoindex\b/i.test(response.headers.get('x-robots-tag') || ''), 'LIFE preview must remain noindex: '+pathname);
  }
  assert(!/<script\b[^>]*src=["'][^"']*\/adsbygoogle\.js/i.test(content), 'Unguarded Google ad loader: '+pathname);
  if (lifePaths.includes(pathname) || baseUrl.hostname !== 'pagero.kr') {
    assert(!/data-pagero-adsense-loader|adsbygoogle\.js/.test(content), 'Ads must not execute on LIFE hubs or preview hosts: '+pathname);
  }
  routeChecks.push({label:'LIFE content link',path:pathname,status:response.status});
}
// Preserve intentional exclusions. Do not turn legacy subpages into duplicate indexed guides.
for (const pathname of ['/life/car/car-inspection-period/2/','/life/support/ev-subsidy-search/3/']) {
  const response = await fetchWithRetry(smokeUrl(baseUrl, pathname));
  const content = await response.text();
  assert(response.status === 200 && /<meta\b[^>]*name=["']robots["'][^>]*content=["'][^"']*\bnoindex\b/i.test(content), 'Legacy continuation must remain noindex: '+pathname);
  assert(!/data-pagero-adsense-loader|adsbygoogle\.js/.test(content), 'Legacy continuation must not load ads: '+pathname);
  routeChecks.push({label:'Intentional LIFE noindex',path:pathname,status:response.status});
}
const missingLifePath = '/life/car/deploy-smoke-missing-'+Date.now()+'/';
const missingLifeResponse = await fetchWithRetry(smokeUrl(baseUrl, missingLifePath), {acceptStatuses:[404]});
assert(missingLifeResponse.status === 404, 'Missing LIFE content must return 404');
assertPrivateRouteNoindex({label:'Missing LIFE content',robots:missingLifeResponse.headers.get('x-robots-tag')});
assert(!(await missingLifeResponse.text()).includes('adsbygoogle.js'), 'Missing LIFE content must not load ads');
routeChecks.push({label:'Missing LIFE content',path:missingLifePath,status:404});


const assetSeed = htmlRoutes.find((route) => /(?:src|href)=["'][^"']*\/assets\/[^"']+\.(?:js|css)(?:[?#][^"']*)?["']/i.test(route.html));
assert(
  assetSeed,
  `no checked HTML route references the current /assets/ runtime (requested=${baseUrl.toString()})`,
);

const html = assetSeed.html;
const refs = new Set();
const queue = [];
for (const match of html.matchAll(/(?:src|href)=["']([^"']+\.(?:js|css)(?:[?#][^"']*)?)["']/g)) {
  // Public "/" can be a server-rendered marketing shell with legacy c63 assets.
  // Seed the current Vite graph from an authenticated-SPA HTML route (normally
  // /login), while keeping every root-relative asset on the requested deployment
  // origin so exact-deployment validation remains exact.
  addAssetRef(refs, queue, baseUrl, match[1], baseUrl.origin);
}
assert(
  queue.length > 0,
  `runtime shell did not yield any /assets/ JS/CSS references (seed=${assetSeed.path}, requested=${baseUrl.toString()})`,
);

const checked = [];
const maxAssets = 250;
while (queue.length) {
  assert(checked.length < maxAssets, `deployment asset graph exceeded ${maxAssets} files`);
  const assetUrl = queue.shift();
  const response = await fetchWithRetry(assetUrl);
  const type = String(response.headers.get('content-type') || '').toLowerCase();
  const cache = String(response.headers.get('cache-control') || '').toLowerCase();
  const isJs = assetUrl.pathname.endsWith('.js');
  const expectedType = isJs ? ['javascript', 'ecmascript'] : ['text/css'];

  assert(expectedType.some((token) => type.includes(token)), `${assetUrl.pathname} returned an invalid content type: ${type || 'missing'}`);
  assert(cache.includes('immutable') && /max-age=(?:31536000|[4-9]\d{7,})/.test(cache), `${assetUrl.pathname} is not immutable for one year: ${cache || 'missing'}`);

  const source = await response.text();
  assert(source.length > 0, `${assetUrl.pathname} returned an empty response`);
  checked.push({
    path: assetUrl.pathname,
    type,
    bytes: Buffer.byteLength(source),
  });

  if (!isJs) continue;
  for (const match of source.matchAll(/["']((?:\.{1,2}\/|\/?assets\/)[^"']+\.(?:js|css)(?:[?#][^"']*)?)["']/g)) {
    addAssetRef(refs, queue, assetUrl, match[1], baseUrl.origin);
  }
}

console.log(JSON.stringify({
  ok: true,
  deploymentUrl: baseUrl.toString(),
  routeChecks,
  indexCache: root.cache,
  assetSeedRoute: assetSeed.path,
  assetSeedFinalUrl: assetSeed.finalUrl,
  checkedAssetCount: checked.length,
  checkedAssetBytes: checked.reduce((sum, asset) => sum + asset.bytes, 0),
  assets: checked.map((asset) => asset.path),
}, null, 2));
,
    'Disallow: /app',
    'Disallow: /api',
    'Sitemap: https://pagero.kr/sitemap.xml',
    'Sitemap: https://pagero.kr/life/sitemap.xml',
  ],
));
routeChecks.push(await checkCrawlerFile(
  baseUrl,
  '/sitemap.xml',
  'Public sitemap',
  'xml',
  ['<urlset', '<loc>https://pagero.kr/</loc>', '<loc>https://pagero.kr/privacy</loc>', '<loc>https://pagero.kr/terms</loc>'],
));

routeChecks.push(await checkJsonRoute(
  baseUrl,
  '/api/admin/summary',
  'Protected admin Functions route',
  [401, 403],
));

const missingPublicSlug = `deploy-smoke-missing-${Date.now()}`;
routeChecks.push(await checkJsonRoute(
  baseUrl,
  `/api/pages/${missingPublicSlug}`,
  'Public page Functions route',
  [404],
  { public: 1, fresh: Date.now() },
));

// Check the actual missing landing HTML, not only its JSON API.
const missingUrl = smokeUrl(baseUrl, '/'+missingPublicSlug);
const missingHtmlResponse = await fetchWithRetry(missingUrl, { acceptStatuses: [404] });
assert(missingHtmlResponse.status === 404, 'Missing landing HTML must return HTTP 404');
assertPrivateRouteNoindex({label:'Missing landing page',robots:missingHtmlResponse.headers.get('x-robots-tag')});
assert(!(await missingHtmlResponse.text()).includes('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'), 'Missing page unexpectedly loads Google ads');
routeChecks.push({label:'Missing landing HTML',path:missingUrl.pathname,status:missingHtmlResponse.status});
routeChecks.push(await checkCrawlerFile(baseUrl, '/ads.txt', 'Publisher ads.txt', 'text/plain', ['google.com, pub-1906196934401001, DIRECT, f08c47fec0942fa0']));
routeChecks.push(await checkCrawlerFile(baseUrl, '/life/sitemap.xml', 'LIFE sitemap', 'xml', ['<urlset','https://pagero.kr/life/']));
routeChecks.push(await checkCrawlerFile(baseUrl, '/life/rss.xml', 'LIFE published RSS', 'xml', ['<rss','<item>','https://pagero.kr/life/']));
const lifePrivacyResponse = await fetchWithRetry(smokeUrl(baseUrl, '/life/'));
assert(lifePrivacyResponse.headers.get('x-pagero-life-privacy') === 'credential-isolation-v1', 'LIFE credential isolation proxy is not active');
assert(!lifePrivacyResponse.headers.has('set-cookie'), 'LIFE proxy unexpectedly forwards cookies');
assert(!(await lifePrivacyResponse.text()).includes('data-pagero-adsense-loader'), 'LIFE home must not execute Google ads');
routeChecks.push({label:'LIFE privacy isolation',path:'/life/',status:lifePrivacyResponse.status});

// Check the actual public content links, not merely the sitemap/RSS tokens.
// Limit the sample to the six homepage categories and three recent feed entries.
const lifePaths = ['/life/car/','/life/support/','/life/food/','/life/finance/','/life/topics/','/life/today/'];
const feedResponse = await fetchWithRetry(smokeUrl(baseUrl,'/life/rss.xml'));
const feedXml = await feedResponse.text();
const recentLinks = [...new Set([...feedXml.matchAll(/<link>\s*(https:\/\/pagero\.kr\/life\/(?:car|support|food)\/[a-z0-9-]+\/)\s*<\/link>/gi)].map(m=>new URL(m[1]).pathname))].slice(0,3);
assert(recentLinks.length === 3, 'LIFE RSS has fewer than three valid editorial article links');
// Search Console report (2026-11-27): these six public pages had previously
// been excluded by noindex. Test each on every deployment, not a random sample.
const reportedNoindexPaths = [
  '/life/support/childcare-service-government-support-2026/',
  '/life/car/car-inspection-period/',
  '/life/support/child-allowance-2026/',
  '/life/car/car-joint-ownership-change/',
  '/life/about/',
  '/life/support/small-business-management-voucher-2026/',
];
const publicLifePaths = [...new Set([...lifePaths,...recentLinks,...reportedNoindexPaths])];
for (const pathname of publicLifePaths) {
  const response = await fetchWithRetry(smokeUrl(baseUrl, pathname));
  assert(response.status === 200, 'LIFE content is unavailable: '+pathname);
  assert(new URL(response.url).origin === baseUrl.origin, 'LIFE content redirected away from the tested deployment: '+pathname);
  assert((response.headers.get('content-type') || '').includes('text/html'), 'LIFE content must return HTML: '+pathname);
  assert(response.headers.get('x-pagero-life-privacy') === 'credential-isolation-v1', 'LIFE privacy guard missing: '+pathname);
  const content = await response.text();
  assert(!/<meta\b[^>]*name=["']robots["'][^>]*content=["'][^"']*\bnoindex\b/i.test(content), 'Public LIFE page unexpectedly noindexed: '+pathname);
  const canonicalTags = [...content.matchAll(/<link\b[^>]*\brel=["']canonical["'][^>]*>/gi)];
  assert(canonicalTags.length === 1 && canonicalTags[0][0].includes('href="https://pagero.kr'+pathname+'"'), 'Wrong or duplicate canonical LIFE URL: '+pathname);
  if (baseUrl.hostname === 'pagero.kr') {
    assert(!/\bnoindex\b/i.test(response.headers.get('x-robots-tag') || ''), 'Public LIFE response header blocks indexing: '+pathname);
  } else {
    assert(/\bnoindex\b/i.test(response.headers.get('x-robots-tag') || ''), 'LIFE preview must remain noindex: '+pathname);
  }
  assert(!/<script\b[^>]*src=["'][^"']*\/adsbygoogle\.js/i.test(content), 'Unguarded Google ad loader: '+pathname);
  if (lifePaths.includes(pathname) || baseUrl.hostname !== 'pagero.kr') {
    assert(!/data-pagero-adsense-loader|adsbygoogle\.js/.test(content), 'Ads must not execute on LIFE hubs or preview hosts: '+pathname);
  }
  routeChecks.push({label:'LIFE content link',path:pathname,status:response.status});
}
// Preserve intentional exclusions. Do not turn legacy subpages into duplicate indexed guides.
for (const pathname of ['/life/car/car-inspection-period/2/','/life/support/ev-subsidy-search/3/']) {
  const response = await fetchWithRetry(smokeUrl(baseUrl, pathname));
  const content = await response.text();
  assert(response.status === 200 && /<meta\b[^>]*name=["']robots["'][^>]*content=["'][^"']*\bnoindex\b/i.test(content), 'Legacy continuation must remain noindex: '+pathname);
  assert(!/data-pagero-adsense-loader|adsbygoogle\.js/.test(content), 'Legacy continuation must not load ads: '+pathname);
  routeChecks.push({label:'Intentional LIFE noindex',path:pathname,status:response.status});
}
const missingLifePath = '/life/car/deploy-smoke-missing-'+Date.now()+'/';
const missingLifeResponse = await fetchWithRetry(smokeUrl(baseUrl, missingLifePath), {acceptStatuses:[404]});
assert(missingLifeResponse.status === 404, 'Missing LIFE content must return 404');
assertPrivateRouteNoindex({label:'Missing LIFE content',robots:missingLifeResponse.headers.get('x-robots-tag')});
assert(!(await missingLifeResponse.text()).includes('adsbygoogle.js'), 'Missing LIFE content must not load ads');
routeChecks.push({label:'Missing LIFE content',path:missingLifePath,status:404});


const assetSeed = htmlRoutes.find((route) => /(?:src|href)=["'][^"']*\/assets\/[^"']+\.(?:js|css)(?:[?#][^"']*)?["']/i.test(route.html));
assert(
  assetSeed,
  `no checked HTML route references the current /assets/ runtime (requested=${baseUrl.toString()})`,
);

const html = assetSeed.html;
const refs = new Set();
const queue = [];
for (const match of html.matchAll(/(?:src|href)=["']([^"']+\.(?:js|css)(?:[?#][^"']*)?)["']/g)) {
  // Public "/" can be a server-rendered marketing shell with legacy c63 assets.
  // Seed the current Vite graph from an authenticated-SPA HTML route (normally
  // /login), while keeping every root-relative asset on the requested deployment
  // origin so exact-deployment validation remains exact.
  addAssetRef(refs, queue, baseUrl, match[1], baseUrl.origin);
}
assert(
  queue.length > 0,
  `runtime shell did not yield any /assets/ JS/CSS references (seed=${assetSeed.path}, requested=${baseUrl.toString()})`,
);

const checked = [];
const maxAssets = 250;
while (queue.length) {
  assert(checked.length < maxAssets, `deployment asset graph exceeded ${maxAssets} files`);
  const assetUrl = queue.shift();
  const response = await fetchWithRetry(assetUrl);
  const type = String(response.headers.get('content-type') || '').toLowerCase();
  const cache = String(response.headers.get('cache-control') || '').toLowerCase();
  const isJs = assetUrl.pathname.endsWith('.js');
  const expectedType = isJs ? ['javascript', 'ecmascript'] : ['text/css'];

  assert(expectedType.some((token) => type.includes(token)), `${assetUrl.pathname} returned an invalid content type: ${type || 'missing'}`);
  assert(cache.includes('immutable') && /max-age=(?:31536000|[4-9]\d{7,})/.test(cache), `${assetUrl.pathname} is not immutable for one year: ${cache || 'missing'}`);

  const source = await response.text();
  assert(source.length > 0, `${assetUrl.pathname} returned an empty response`);
  checked.push({
    path: assetUrl.pathname,
    type,
    bytes: Buffer.byteLength(source),
  });

  if (!isJs) continue;
  for (const match of source.matchAll(/["']((?:\.{1,2}\/|\/?assets\/)[^"']+\.(?:js|css)(?:[?#][^"']*)?)["']/g)) {
    addAssetRef(refs, queue, assetUrl, match[1], baseUrl.origin);
  }
}

console.log(JSON.stringify({
  ok: true,
  deploymentUrl: baseUrl.toString(),
  routeChecks,
  indexCache: root.cache,
  assetSeedRoute: assetSeed.path,
  assetSeedFinalUrl: assetSeed.finalUrl,
  checkedAssetCount: checked.length,
  checkedAssetBytes: checked.reduce((sum, asset) => sum + asset.bytes, 0),
  assets: checked.map((asset) => asset.path),
}, null, 2));
