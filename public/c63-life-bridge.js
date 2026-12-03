(() => {
  const POSTS = [
    {
      category: '\uC790\uB3D9\uCC28',
      title: '\uC790\uB3D9\uCC28\uB4F1\uB85D\uC99D \uC7AC\uBC1C\uAE09 \uC628\uB77C\uC778\u00B7\uBC29\uBB38 \uC2E0\uCCAD \uBC29\uBC95',
      href: '/life/car/car-registration-certificate-reissue/',
    },
    {
      category: '\uC790\uB3D9\uCC28',
      title: '2026 \uC790\uB3D9\uCC28\uC138 \uC5F0\uB0A9 \uC2E0\uCCAD \uC2DC\uAE30\u00B7\uD560\uC778\u00B7\uD658\uAE09 \uD655\uC778',
      href: '/life/car/car-tax-annual-payment-2026/',
    },
    {
      category: '\uC9C0\uC6D0\uC815\uCC45',
      title: '2026 \uADFC\uB85C\u00B7\uC790\uB140\uC7A5\uB824\uAE08 \uAE30\uD55C \uD6C4 \uC2E0\uCCAD \uAE30\uAC04\uACFC \uBC29\uBC95',
      href: '/life/support/earned-income-tax-credit-late-2026/',
    },
    {
      category: '\uC9C0\uC6D0\uC815\uCC45',
      title: '2026 \uB178\uD6C4\uCC28 \uC870\uAE30\uD3D0\uCC28 \uC9C0\uC6D0 \uB300\uC0C1\u00B7\uC2E0\uCCAD \uC21C\uC11C',
      href: '/life/support/early-scrappage-guide/',
    },
  ];

  const CATEGORIES = [
    ['자동차', '/life/car/'],
    ['정부지원', '/life/support/'],
    ['먹거리', '/life/food/'],
    ['생활금융', '/life/finance/'],
    ['생활정보', '/life/topics/'],
    ['오늘의 정보', '/life/today/'],
  ];
  const CATEGORY_NAMES = Object.fromEntries(CATEGORIES.map(([label, href]) => [href.split('/')[2], label]));
  const fallbackPosts = [...POSTS,
    { category: '자동차', title: '자동차 검사기간 조회 방법과 검사 종류', href: '/life/car/car-inspection-period/' },
    { category: '정부지원', title: '2026 국민내일배움카드 대상·지원한도·신청방법', href: '/life/support/national-learning-card-2026/' },
  ];

  // Read only published articles from the canonical, same-origin LIFE feed.
  // Keep the original links if the feed is unavailable or malformed.
  let latestPostsRequest;
  let feedAttempts = 0;
  function latestPosts() {
    if (!latestPostsRequest) {
      feedAttempts += 1;
      latestPostsRequest = (async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
          const response = await fetch('/life/rss.xml', { signal: controller.signal, credentials: 'omit' });
          if (!response.ok) return [];
          const xml = new DOMParser().parseFromString(await response.text(), 'application/xml');
          if (xml.querySelector('parsererror') || !xml.querySelector('rss > channel')) return [];
          const seen = new Set();
          const items = [];
          for (const item of xml.querySelectorAll('channel > item')) {
            const title = (item.querySelector('title')?.textContent || '').trim();
            const raw = (item.querySelector('link')?.textContent || '').trim();
            if (!title || !raw) continue;
            let url;
            try { url = new URL(raw, 'https://pagero.kr'); } catch { continue; }
            if (url.protocol !== 'https:' || url.hostname !== 'pagero.kr' || url.port || url.username || url.password) continue;
            const match = url.pathname.match(/^\/life\/([a-z-]+)\/([a-z0-9-]+)\/$/i);
            if (!match || !CATEGORY_NAMES[match[1]] || seen.has(url.pathname)) continue;
            const date = Date.parse(item.querySelector('pubDate')?.textContent || '');
            if (!Number.isFinite(date) || date > Date.now()) continue;
            seen.add(url.pathname);
            items.push({ category: CATEGORY_NAMES[match[1]], title, href: url.pathname, date });
          }
          return items.sort((a, b) => b.date - a.date).slice(0, 6);
        } catch { return []; }
        finally { clearTimeout(timer); }
      })().then(items => {
        // Permit one bounded retry for transient feed failures, not endless polling.
        if (!items.length && feedAttempts < 2) latestPostsRequest = undefined;
        return items;
      });
    }
    return latestPostsRequest;
  }

  const ensureLink = (parent, href, label, className = '') => {
    if (!parent || parent.querySelector(`a[href="${href}"]`)) return;
    const link = document.createElement('a');
    link.href = href;
    link.textContent = label;
    if (className) link.className = className;
    parent.appendChild(link);
  };

  const createLifeSection = () => {
    const section = document.createElement('section');
    section.className = 'c63-life-bridge';
    section.setAttribute('aria-labelledby', 'c63-life-title');

    const inner = document.createElement('div');
    inner.className = 'c63-life-inner';
    const head = document.createElement('div');
    head.className = 'c63-life-head';
    const copy = document.createElement('div');
    const eyebrow = document.createElement('span');
    eyebrow.className = 'c63-life-eyebrow';
    eyebrow.textContent = 'PAGERO LIFE';
    const title = document.createElement('h2');
    title.id = 'c63-life-title';
    title.textContent = '생활비서';
    const description = document.createElement('p');
    description.textContent = '자동차, 정부지원, 먹거리, 금융 등 일상에 필요한 정보와 계산 도구를 확인하세요.';
    copy.append(eyebrow, title, description);

    const more = document.createElement('a');
    more.className = 'c63-life-more';
    more.href = '/life/';
    more.textContent = '\uC0DD\uD65C\uC815\uBCF4 \uC804\uCCB4\uBCF4\uAE30';
    head.append(copy, more);

    const posts = document.createElement('div');
    posts.className = 'c63-life-posts';
    const renderPosts = (items) => {
      posts.replaceChildren();
      items.forEach((post) => {
      const link = document.createElement('a');
      link.className = 'c63-life-post';
      link.href = post.href;
      const category = document.createElement('span');
      category.textContent = post.category;
      const postTitle = document.createElement('strong');
      postTitle.textContent = post.title;
      const arrow = document.createElement('b');
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '\u2192';
      link.append(category, postTitle, arrow);
      posts.appendChild(link);
      });
    };
    const categories = document.createElement('nav');
    categories.className = 'c63-life-categories';
    categories.setAttribute('aria-label', '생활비서 주제별 정보');
    for (const [label, href] of CATEGORIES) ensureLink(categories, href, label);
    const listTitle = document.createElement('h3');
    listTitle.className = 'c63-life-list-title';
    listTitle.textContent = '추천 생활정보';
    renderPosts(fallbackPosts);
    const applyFeed = (items) => {
      if (!items.length) return false;
      // Retain six useful links even when the feed returns only a few valid items.
      const merged = [...items];
      const seen = new Set(items.map(item => item.href));
      for (const post of fallbackPosts) {
        if (!seen.has(post.href) && merged.length < 6) {
          seen.add(post.href);
          merged.push(post);
        }
      }
      listTitle.textContent = items.length >= 6 ? '최근 업데이트된 생활정보' : '최근 업데이트 및 추천 생활정보';
      renderPosts(merged.slice(0, 6));
      return true;
    };
    latestPosts().then(items => {
      if (applyFeed(items) || feedAttempts >= 2) return;
      setTimeout(() => {
        if (section.isConnected) latestPosts().then(applyFeed);
      }, 1800);
    });

    const priorityTitle = document.createElement('h3');
    priorityTitle.className = 'c63-life-list-title';
    priorityTitle.id = 'c63-life-priority-title';
    priorityTitle.textContent = '자동차·지원금 바로 확인';
    const priorityLinks = document.createElement('nav');
    priorityLinks.className = 'c63-guide-resources c63-life-priority-links';
    priorityLinks.setAttribute('aria-labelledby', priorityTitle.id);
    for (const [href, label] of [["/life/car/license-plate-replacement/","자동차 번호판 교체"],["/life/support/durunuri-social-insurance-support-2026/","두루누리 사회보험료 지원"],["/life/support/ev-charger-installation-subsidy-2026/","공용 전기차 충전시설 지원"],["/life/car/used-car-transfer-cost/","중고차 이전비용"]]) ensureLink(priorityLinks, href, label);
    inner.append(head, categories, listTitle, posts, priorityTitle, priorityLinks);
    section.appendChild(inner);
    return section;
  };

  // Actual public home is the frozen C63 bundle, not src/screens/PageroCanonicalHome.
  // Append this service area through the existing LIFE bridge so it survives C63
  // hydration and uses the same footer insertion point as PAGERO LIFE.
  const createCallTagSection = () => {
    const section = document.createElement('section');
    section.className = 'c63-calltag-bridge';
    section.id = 'c63-calltag';
    section.setAttribute('aria-labelledby', 'c63-calltag-title');

    const inner = document.createElement('div');
    inner.className = 'c63-life-inner';
    const head = document.createElement('div');
    head.className = 'c63-life-head';
    const copy = document.createElement('div');
    const eyebrow = document.createElement('span');
    eyebrow.className = 'c63-life-eyebrow';
    eyebrow.textContent = 'PAGERO · CALLTAG';
    const title = document.createElement('h2');
    title.id = 'c63-calltag-title';
    title.textContent = '문의가 오면, 그다음 관리까지';
    copy.append(eyebrow, title);

    const more = document.createElement('a');
    more.className = 'c63-life-more';
    more.href = 'https://calltag.pagero.kr/';
    more.textContent = '콜태그 알아보기';
    head.append(copy, more);

    const strip = document.createElement('div');
    strip.className = 'c63-calltag-strip';
    const stripMark = document.createElement('span');
    stripMark.className = 'c63-calltag-strip-icon';
    stripMark.setAttribute('aria-hidden', 'true');
    stripMark.textContent = '✓';
    const stripCopy = document.createElement('div');
    stripCopy.className = 'c63-calltag-summary';
    const stripTitle = document.createElement('strong');
    stripTitle.textContent = '전화가 끝나면 태그만 하세요.';
    const stripDetails = document.createElement('p');
    stripDetails.textContent = '통화 직후 상담 이력을 정리하고, 후속 응대를 이어갑니다.';
    stripCopy.append(stripTitle, stripDetails);
    strip.append(stripMark, stripCopy);
        const features = document.createElement('div');
    features.className = 'c63-calltag-features';
    const points = [
      ['신규 고객 알림', '문의 확인'],
      ['통화 메모', '상담 기록'],
      ['안내 문자 자동화', '후속 안내'],
    ];
    for (const [name, explanation] of points) {
      const article = document.createElement('article');
      article.className = 'c63-calltag-feature';
      const heading = document.createElement('h3');
      heading.textContent = name;
      const details = document.createElement('p');
      details.textContent = explanation;
      article.append(heading, details);
      features.appendChild(article);
    }

    inner.append(head, strip, features);
    section.appendChild(inner);
    return section;
  };

  const install = () => {
    const root = document.getElementById('root');
    const home = root?.querySelector('.pagero-exact-home');
    if (!home) return;

    ensureLink(home.querySelector('.header .menu'), '/life/', '\uC0DD\uD65C\uC815\uBCF4', 'c63-life-nav-link');

    const footerLinks = home.querySelector('.footer-links');
    ensureLink(footerLinks, '/guide/', '사용 가이드');
    ensureLink(footerLinks, '/terms', '이용약관');
    ensureLink(footerLinks, '/about', '\uC0AC\uC774\uD2B8 \uC18C\uAC1C');
    ensureLink(footerLinks, '/contact', '\uBB38\uC758');
    ensureLink(footerLinks, '/privacy', '\uAC1C\uC778\uC815\uBCF4\uCC98\uB9AC\uBC29\uCE68');
    ensureLink(footerLinks, '/life/', '\uC0DD\uD65C\uBE44\uC11C');
    ensureLink(footerLinks, 'https://awards.pagero.kr/', '\uBE0C\uB79C\uB4DC\uC5B4\uC6CC\uC988');
    ensureLink(footerLinks, 'https://calltag.pagero.kr/', '콜태그');

    const footer = home.querySelector('footer, .footer');
    if (!home.querySelector('.c63-life-bridge')) {
      home.insertBefore(createLifeSection(), footer || null);
    }
    if (!home.querySelector('.c63-calltag-bridge')) {
      home.insertBefore(createCallTagSection(), footer || null);
    }
  };

  let queued = false;
  const queueInstall = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      install();
    });
  };

  const start = () => {
    const root = document.getElementById('root');
    if (!root) return;
    new MutationObserver(queueInstall).observe(root, { childList: true, subtree: true });
    queueInstall();
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();