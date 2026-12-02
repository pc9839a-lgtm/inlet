// Read from the LIFE project's production deployment alias. The legacy hostname
// issues a 301 redirect, so never use life.pagero.kr as the proxy upstream.
// This must follow life-pagero's current production build: the old immutable
// d4770504 snapshot prevented newly merged posts and ads from ever appearing.
// The origin returns noindex; prepareHeaders removes it on canonical pagero.kr/life.
const LIFE_UPSTREAM_ORIGIN = 'https://life-pagero.pages.dev';
const LIFE_PUBLIC_ORIGIN = 'https://pagero.kr/life';
const LIFE_PREFIX = '/life';

function isPreviewOrPageroHost(hostname = '') {
  const host = String(hostname || '').trim().toLowerCase();
  return host === 'pagero.kr'
    || host === 'www.pagero.kr'
    || host.endsWith('.pages.dev');
}

export function upstreamUrlFor(requestUrl) {
  const incoming = requestUrl instanceof URL ? requestUrl : new URL(requestUrl);
  const upstream = new URL(LIFE_UPSTREAM_ORIGIN);
  const pathname = incoming.pathname === LIFE_PREFIX
    ? '/'
    : incoming.pathname.startsWith(`${LIFE_PREFIX}/`)
      ? incoming.pathname.slice(LIFE_PREFIX.length) || '/'
      : incoming.pathname;
  upstream.pathname = pathname || '/';
  upstream.search = incoming.search;
  return upstream;
}

function rewriteAbsoluteOrigin(value = '') {
  return String(value).split(LIFE_UPSTREAM_ORIGIN).join(LIFE_PUBLIC_ORIGIN);
}

function prefixRootRelativeQuotedPaths(value = '') {
  return String(value).replace(/(["'])\/(?!\/|life(?:\/|["']))/g, `$1${LIFE_PREFIX}/`);
}

function prefixRootRelativeCssUrls(value = '') {
  return String(value)
    .replace(/url\(\s*\/(?!\/|life\/)/gi, `url(${LIFE_PREFIX}/`)
    .replace(/@import\s+\/((?!\/|life\/)[^;\s]+)/gi, `@import ${LIFE_PREFIX}/$1`);
}

export function rewriteLifeText(value = '', contentType = '') {
  const type = String(contentType || '').toLowerCase();
  let output = rewriteAbsoluteOrigin(value);

  if (type.includes('text/html')
      || type.includes('application/xhtml+xml')
      || type.includes('application/manifest+json')
      || type.includes('application/json')) {
    output = prefixRootRelativeQuotedPaths(output);
  }

  if (type.includes('text/css')) {
    output = prefixRootRelativeQuotedPaths(output);
    output = prefixRootRelativeCssUrls(output);
  }

  return output;
}

export function rewriteLifeLocation(location = '') {
  const value = String(location || '').trim();
  if (!value) return value;
  if (value === LIFE_UPSTREAM_ORIGIN || value.startsWith(LIFE_UPSTREAM_ORIGIN + '/') || value.startsWith(LIFE_UPSTREAM_ORIGIN + '?') || value.startsWith(LIFE_UPSTREAM_ORIGIN + '#')) {
    return `${LIFE_PUBLIC_ORIGIN}${value.slice(LIFE_UPSTREAM_ORIGIN.length)}`;
  }
  if (value.startsWith('/') && !value.startsWith('//')) {
    if (value === LIFE_PREFIX || value.startsWith(`${LIFE_PREFIX}/`)) return value;
    return `${LIFE_PREFIX}${value}`;
  }
  return value;
}

function isRewritableText(contentType = '') {
  const type = String(contentType || '').toLowerCase();
  return type.includes('text/html')
    || type.includes('application/xhtml+xml')
    || type.includes('text/css')
    || type.includes('text/plain')
    || type.includes('application/xml')
    || type.includes('text/xml')
    || type.includes('application/rss+xml')
    || type.includes('application/atom+xml')
    || type.includes('application/manifest+json')
    || type.includes('application/json');
}

// LIFE is a public, read-only service. Forward only explicitly needed
// negotiation headers, never account credentials, session or tracking headers.
export function buildLifeUpstreamHeaders(sourceHeaders) {
  const incoming = new Headers(sourceHeaders);
  const headers = new Headers();
  for (const name of ['accept', 'accept-language']) {
    const value = incoming.get(name);
    if (value) headers.set(name, value);
  }
  headers.set('X-Pagero-Life-Proxy-Request', '1');
  return headers;
}

export function prepareHeaders(sourceHeaders, { publicCanonicalHost = false, status = 200 } = {}) {
  const headers = new Headers(sourceHeaders);
  headers.delete('content-length');
  headers.delete('content-encoding');
  headers.delete('etag');
  // The public upstream must not set or overwrite PageRo account cookies.
  headers.delete('set-cookie');
  headers.delete('set-cookie2');
  headers.delete('www-authenticate');
  // Only pagero.kr is the public canonical LIFE host. Keep previews and
  // www.pagero.kr/life noindex, even if the upstream omits its default header.
  // The canonical host relies on each HTML page's own robots meta tag,
  // including noindex on article continuation pages.
  if (status >= 400) {
    headers.set('X-Robots-Tag', 'noindex, nofollow');
    headers.set('Cache-Control', 'no-store, max-age=0');
    headers.set('CDN-Cache-Control', 'no-store');
    headers.set('Cloudflare-CDN-Cache-Control', 'no-store');
  } else if (publicCanonicalHost) {
    headers.delete('X-Robots-Tag');
  } else {
    headers.set('X-Robots-Tag', 'noindex, follow, noarchive');
  }
  headers.set('X-Pagero-Life-Proxy', '1');
  headers.set('X-Pagero-Life-Privacy', 'credential-isolation-v1');
  headers.set('X-Pagero-Life-Upstream', 'life-production-alias');
  return headers;
}

// Keep Google ads on verified, indexable editorial articles only.
export function isLifeEditorialAdPage(html, hostname, pathname, status) {
  if (hostname !== 'pagero.kr' || status !== 200) return false;
  const match = pathname.match(/^\/life\/(car|support|food)\/[a-z0-9-]+\/?$/);
  if (!match) return false;
  const canonical = 'https://pagero.kr' + pathname.replace(/\/?$/, '/');
  if (!html.includes('<link rel="canonical" href="' + canonical + '">')) return false;
  if (/<meta\b[^>]*\bname=["']robots["'][^>]*\bcontent=["'][^"']*\bnoindex\b/i.test(html)) return false;
  return match[1] === 'food'
    ? /<article\b[^>]*\bclass=["']food-guide(?:\s|["'])/i.test(html)
    : /\bclass=["']article-content(?:\s|["'])/i.test(html);
}

export function removeLifeGoogleAds(html) {
  return html
    .replace(/<div\b[^>]*\bclass=["']ad-slot["'][^>]*>\s*<span\b[^>]*>ADVERTISEMENT<\/span>\s*<ins\b[^>]*\bclass=["']adsbygoogle["'][^>]*>[\s\S]*?<\/ins>\s*<script\b[^>]*\bdata-pagero-adsense-slot(?=[\s=>])[^>]*>[\s\S]*?<\/script>\s*<\/div>/gi, '')
    .replace(/<script\b[^>]*\bdata-pagero-adsense-(?:loader|slot)(?=[\s=>])[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<div\b[^>]*\bclass=["']ad-slot["'][^>]*>\s*<span\b[^>]*>ADVERTISEMENT<\/span>\s*<ins\b[^>]*\bclass=["']adsbygoogle["'][^>]*>[\s\S]*?<\/ins>\s*<script\b[^>]*>\s*\(adsbygoogle\s*=\s*window\.adsbygoogle\s*\|\|\s*\[\]\)\.push\(\{\}\);\s*<\/script>\s*<\/div>/gi, '')
    .replace(/<script\b(?=[^>]*\bsrc\s*=\s*["'](?:https:)?\/\/pagead2\.googlesyndication\.com\/pagead\/js\/adsbygoogle\.js(?:\?[^"']*)?["'])[^>]*>\s*<\/script>/gi, '')
    .replace(/<ins\b[^>]*\bclass=["']adsbygoogle(?:\s[^"']*)?["'][^>]*>[\s\S]*?<\/ins>/gi, '')
    .replace(/<script\b[^>]*>\s*\(adsbygoogle\s*=\s*window\.adsbygoogle\s*\|\|\s*\[\]\)\.push\(\{\}\);\s*<\/script>/gi, '');
}

// Protect canonical production traffic from automated tests even while the
// upstream LIFE build is still serving its older unguarded HTML.
export function guardLegacyLifeAds(html) {
  const condition = 'location.origin==="https://pagero.kr"&&!navigator.webdriver&&/^\\/life\\/(car|support|food)\\/[a-z0-9-]+\\/?$/.test(location.pathname)';
  return html
    .replace(/<script\b(?=[^>]*\bsrc\s*=\s*["']https:\/\/pagead2\.googlesyndication\.com\/pagead\/js\/adsbygoogle\.js(?:\?[^"']*)?["'])[^>]*>\s*<\/script>/gi, tag => {
      const src = tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
      return '<script data-pagero-adsense-loader>(function(){if(!('+condition+'))return;var s=document.createElement("script");s.async=true;s.crossOrigin="anonymous";s.src='+JSON.stringify(src)+';document.head.appendChild(s)})();</script>';
    })
    .replace(/<script\b[^>]*>\s*\(adsbygoogle\s*=\s*window\.adsbygoogle\s*\|\|\s*\[\]\)\.push\(\{\}\);\s*<\/script>/gi,
      '<script data-pagero-adsense-slot>(function(){if(!('+condition+')){var slot=document.currentScript.closest(".ad-slot");if(slot){slot.hidden=true;slot.style.display="none"}return}(window.adsbygoogle=window.adsbygoogle||[]).push({})})();</script>');
}

function proxyErrorHtml() {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>생활비서 연결 오류</title></head><body><main><h1>생활비서 페이지를 불러오지 못했습니다.</h1><p>잠시 후 다시 시도해 주세요.</p></main></body></html>`;
}

export async function onRequest(context) {
  const incoming = new URL(context.request.url);
  if (!isPreviewOrPageroHost(incoming.hostname)) return context.next();
  if (!(incoming.pathname === LIFE_PREFIX || incoming.pathname.startsWith(`${LIFE_PREFIX}/`))) return context.next();

  const method = String(context.request.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    return new Response('Method Not Allowed', {
      status: 405,
      headers: { Allow: 'GET, HEAD' },
    });
  }

  if (incoming.pathname === LIFE_PREFIX) {
    const canonical = new URL(context.request.url);
    canonical.pathname = `${LIFE_PREFIX}/`;
    return Response.redirect(canonical.toString(), 308);
  }

  const upstreamUrl = upstreamUrlFor(incoming);
  const requestHeaders = buildLifeUpstreamHeaders(context.request.headers);

  let upstreamResponse;
  try {
    upstreamResponse = await fetch(new Request(upstreamUrl.toString(), {
      method,
      headers: requestHeaders,
      redirect: 'manual',
    }));
  } catch (error) {
    console.error('Pagero life proxy fetch failed:', String(error?.message || error));
    return new Response(method === 'HEAD' ? null : proxyErrorHtml(), {
      status: 502,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow',
        'X-Pagero-Life-Proxy': 'error',
      },
    });
  }

  const headers = prepareHeaders(upstreamResponse.headers, {
    publicCanonicalHost: incoming.hostname.toLowerCase() === 'pagero.kr',
    status: upstreamResponse.status,
  });
  const location = headers.get('location');
  if (location) headers.set('location', rewriteLifeLocation(location));
  const link = headers.get('link');
  if (link) headers.set('link', rewriteAbsoluteOrigin(link));

  if (method === 'HEAD' || [204, 304].includes(upstreamResponse.status)) {
    return new Response(null, {
      status: upstreamResponse.status,
      statusText: upstreamResponse.statusText,
      headers,
    });
  }

  const contentType = headers.get('content-type') || '';
  if (contentType.toLowerCase().includes('text/html')) {
    // Never cache a stale HTML document while LIFE follows new main deployments.
    headers.set('Cache-Control', 'no-store, max-age=0');
    headers.set('CDN-Cache-Control', 'no-store');
    headers.set('Cloudflare-CDN-Cache-Control', 'no-store');
  }
  if (!isRewritableText(contentType)) {
    return new Response(upstreamResponse.body, {
      status: upstreamResponse.status,
      statusText: upstreamResponse.statusText,
      headers,
    });
  }

  let text = await upstreamResponse.text();
  text = rewriteLifeText(text, contentType);
  if (contentType.toLowerCase().includes('text/html')) {
    const allowed = isLifeEditorialAdPage(text, incoming.hostname.toLowerCase(), incoming.pathname, upstreamResponse.status);
    if (!allowed) text = removeLifeGoogleAds(text);
    else text = guardLegacyLifeAds(text);
    headers.set('X-Pagero-Ad-Policy', allowed ? 'editorial-only' : 'excluded');
  }

  return new Response(text, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers,
  });
}
