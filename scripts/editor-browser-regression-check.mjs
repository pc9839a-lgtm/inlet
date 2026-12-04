import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkReferenceEditor } from './editor-reference-browser-check.mjs';
import { checkFormDirectFlow } from './editor-form-direct-flow-browser-check.mjs';

const origin = String(process.env.INLET_EDITOR_BROWSER_QA_ORIGIN || 'http://127.0.0.1:4174').replace(/\/$/, '');
const screenshotDir = process.env.INLET_EDITOR_BROWSER_QA_SCREENSHOT_DIR || '.tmp-editor-browser-regression';
const debugPort = Number(process.env.INLET_EDITOR_BROWSER_QA_CHROME_PORT || 9341);
const chromeInput = String(process.env.INLET_EDITOR_BROWSER_QA_CHROME_PATH || '').trim();
const updatedHeroTitle = '브라우저 저장 검증 완료';
const continuedHeroTitle = '발행 중 추가 편집 보존';
const revisionHeroTitle = '저장 버전 복원 검증';
const finalHeroTitle = '버전 복원 후 추가 편집';
const persistedCodeLabel = '신청 폼 코드';
const updatedAccent = '#7c3aed';
const desktopMatrix = [
  { name: 'pc-900', width: 900, height: 900, narrow: true },
  { name: 'pc-1024', width: 1024, height: 900, narrow: true },
  { name: 'pc-1180', width: 1180, height: 900, narrow: true },
  { name: 'pc-1440', width: 1440, height: 960, narrow: false },
  { name: 'pc-1672', width: 1672, height: 960, narrow: false },
];

const zoom200Matrix = [
  { name: 'zoom-200-from-1440', width: 720, height: 450 },
  { name: 'zoom-200-from-1280', width: 640, height: 400 },
];

const mobileViewports = [
  { name: 'mobile-360', width: 360, height: 800 },
  { name: 'mobile-390', width: 390, height: 844 },
  { name: 'mobile-430', width: 430, height: 932 },
];

const mobileKeyboardViewports = mobileViewports.map((viewport) => ({
  name: `${viewport.name}-keyboard`,
  width: viewport.width,
  height: 360,
}));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const CDP_COMMAND_TIMEOUT_MS = 25000;
let activeQaStep = 'initialization';
function qaStep(label) {
  activeQaStep = String(label);
  console.log('[editor-qa]', activeQaStep);
}

function resolveChrome() {
  return [
    chromeInput,
    process.env.CHROME_PATH,
    process.env.GOOGLE_CHROME_BIN,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Google/Chrome/Application/chrome.exe'),
    process.env.LocalAppData && path.join(process.env.LocalAppData, 'Google/Chrome/Application/chrome.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Microsoft/Edge/Application/msedge.exe'),
  ].filter(Boolean).find((candidate) => existsSync(candidate)) || '';
}

async function fetchJson(url, init = {}) {
  // Chrome's debugging HTTP endpoint can also stall without returning an error.
  // Bound every poll so waitForChrome's outer deadline remains meaningful.
  const response = await fetch(url, { signal: AbortSignal.timeout(5000), ...init });
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
  return response.json();
}

async function waitForChrome(port) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < 20000) {
    try {
      return await fetchJson(`http://127.0.0.1:${port}/json/version`);
    } catch (error) {
      lastError = error;
      await wait(250);
    }
  }
  throw new Error(`Chrome debugging endpoint did not start: ${lastError?.message || 'unknown error'}`);
}

function createCdp(webSocketUrl) {
  const socket = new WebSocket(webSocketUrl);
  const pending = new Map();
  const listeners = new Map();
  let nextId = 1;
  const opened = new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('CDP WebSocket open timed out')), CDP_COMMAND_TIMEOUT_MS);
    const openedOk = () => { clearTimeout(deadline); resolve(); };
    const openedFailed = () => { clearTimeout(deadline); reject(new Error('CDP WebSocket open failed')); };
    socket.addEventListener('open', openedOk, { once: true });
    socket.addEventListener('error', openedFailed, { once: true });
    socket.addEventListener('close', () => {
      clearTimeout(deadline);
      reject(new Error('CDP WebSocket closed before opening'));
    }, { once: true });
  });

  socket.addEventListener('message', (event) => {
    const payload = JSON.parse(String(event.data));
    if (payload.id && pending.has(payload.id)) {
      const request = pending.get(payload.id);
      pending.delete(payload.id);
      clearTimeout(request.timer);
      if (payload.error) request.reject(new Error(payload.error.message || 'CDP error'));
      else request.resolve(payload.result || {});
      return;
    }
    if (payload.method) {
      for (const listener of listeners.get(payload.method) || []) listener(payload.params || {});
    }
  });

  socket.addEventListener('close', () => {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error('CDP socket closed during ' + request.method + ' at ' + activeQaStep));
    }
    pending.clear();
  });

  return {
    async send(method, params = {}, sessionId) {
      await opened;
      const id = nextId++;
      const response = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('CDP command timed out: ' + method + ' (' + CDP_COMMAND_TIMEOUT_MS + 'ms) at ' + activeQaStep));
        }, CDP_COMMAND_TIMEOUT_MS);
        pending.set(id, { resolve, reject, timer, method });
      });
      try {
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      } catch (error) {
        const request = pending.get(id);
        if (request) {
          clearTimeout(request.timer);
          pending.delete(id);
          request.reject(error);
        }
      }
      return response;
    },
    on(method, listener) {
      listeners.set(method, [...(listeners.get(method) || []), listener]);
    },
    async close() {
      await opened.catch(() => {});
      socket.close();
    },
  };
}

function createQaUser() {
  return {
    id: 'editor-e2e-user',
    accountId: 'editor-owner',
    ownerId: 'editor-owner',
    workspaceId: 'editor-project',
    projectId: 'editor-project',
    name: '편집 QA',
    email: 'editor.qa@example.com',
    phone: '01012345678',
    role: 'master',
    accessMode: 'master',
    plan: 'QA',
    status: 'active',
  };
}

function createQaPage() {
  return {
    id: 'editor-e2e-page',
    projectId: 'editor-project',
    ownerId: 'editor-owner',
    ownerEmail: 'editor.qa@example.com',
    title: '편집 E2E 페이지 · 긴 페이지 이름과 저장 상태 표시 확인',
    slug: 'editor-e2e',
    status: 'published',
    revision: 3,
    updatedAt: '2026-07-31T00:00:00.000Z',
    share: { enabled: true, position: 'top-right', display: 'icon' },
    theme: {
      accent: '#2563eb',
      bgMode: 'solid',
      bg: '#eef2f7',
      bgSolid: '#eef2f7',
      card: '#ffffff',
      text: '#111827',
      radius: 22,
      font: 'modern',
      fontFamily: 'pretendard',
      globalAlign: 'left',
      animOn: false,
      animType: 'fade',
      buttonEffect: 'fill',
    },
    meta: { title: '', desc: '', favicon: '', og: '' },
    integrations: {
      internal: { enabled: true },
      email: { enabled: false, to: '' },
      sheets: { enabled: false, provider: 'google_sheets', mode: 'webhook', status: 'disconnected', webhookUrl: '', url: '' },
    },
    blocks: [
      {
        id: 'editor-topnav',
        type: 'topnav',
        visible: true,
        s: {
          logoType: 'text',
          logoText: 'QA',
          logoStyle: 'badge',
          logoSize: 'small',
          menuStyle: 'pill',
          menuSize: 'small',
          bg: 'white',
          align: 'left',
          sticky: true,
          menus: [
            { id: 'editor-menu-1', label: '소개', target: 'editor-hero', url: '' },
            { id: 'editor-menu-2', label: '상담', target: 'editor-form', url: '' },
          ],
        },
      },
      {
        id: 'editor-hero',
        type: 'hero',
        visible: true,
        s: {
          anchorId: 'editor-hero',
          title: '저장 전 히어로 제목',
          body: '로그인부터 저장 후 재접속까지 실제 브라우저에서 검사합니다.',
          image: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="320"><rect width="600" height="320" fill="#0f766e"/><circle cx="460" cy="90" r="110" fill="#5eead4"/><path d="M0 320L220 90L440 320" fill="#115e59"/></svg>'),
          imageMode: 'top',
          imageFit: 'contain',
          imageHeightPx: 260,
          align: 'left',
          titleSize: 'large',
          bodySize: 'medium',
          height: 'medium',
        },
      },
      {
        id: 'editor-text',
        type: 'text',
        visible: true,
        s: {
          anchorId: 'editor-text',
          title: '편집기 회귀 방지',
          body: '페이지 선택, 블록 편집, 서버 저장, 재접속을 자동 확인합니다.',
          layout: 'card',
          align: 'left',
          size: 'medium',
        },
      },
      {
        id: 'editor-form',
        type: 'form',
        visible: true,
        s: {
          anchorId: 'editor-form',
          title: '상담 신청',
          desc: '테스트 폼',
          style: 'card',
          submit: '신청하기',
          privacy: '개인정보 수집 및 이용에 동의합니다.',
          privacyRequired: true,
          inputStyle: 'round',
          buttonStyle: 'solid',
          questions: [
            { id: 'editor-name', label: '이름', type: 'name', required: true, options: [] },
            { id: 'editor-phone', label: '연락처', type: 'phone', required: true, options: [] },
          ],
        },
      },
      {
        id: 'editor-code',
        type: 'code',
        visible: true,
        s: {
          anchorId: 'editor-code',
          editorLabel: '',
          widgetMode: 'custom',
          html: '<div id="code-preview-qa"><h2>초대합니다</h2><img src="/favicon.svg" alt="초대 사진" style="width:100%;height:80px;object-fit:contain"><a href="https://example.com/invite">초대장 보기</a>QA code block<button id="code-toggle">더보기</button><div id="code-details" hidden>추가 내용</div></div>',
          css: '#code-preview-qa{background:rgb(219,234,254);padding:16px}#code-details{height:240px}',
          js: "document.getElementById('code-toggle').onclick = () => { const details = document.getElementById('code-details'); details.hidden = !details.hidden; };",
          runJs: true,
        },
      },
      {
        id: 'editor-image',
        type: 'image',
        visible: true,
        s: {
          anchorId: 'editor-image',
          mode: 'single',
          image: '',
          display: 'original',
          rounded: false,
        },
      },
      {
        id: 'editor-bottom',
        type: 'bottombar',
        visible: true,
        s: {
          count: 2,
          style: 'pill',
          color: 'dark',
          timerEnabled: false,
          mobileOnly: true,
          buttons: [
            { id: 'editor-bottom-1', enabled: true, icon: '💬', label: '상담', target: 'editor-form', url: '' },
            { id: 'editor-bottom-2', enabled: true, icon: '☎️', label: '전화', target: 'phone', url: 'tel:01000000000' },
          ],
        },
      },
      {
        id: 'editor-footer',
        type: 'footer',
        visible: true,
        s: { company: '페이지로 QA', owner: 'QA', phone: '010-0000-0000', email: '', address: '', biz: '', align: 'center', bg: 'soft' },
      },
    ],
  };
}

function jsonBody(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64');
}

function parsePostData(value = '') {
  try {
    return value ? JSON.parse(value) : {};
  } catch {
    return {};
  }
}

function createApiMock(client, sharedState = null) {
  const user = createQaUser();
  const state = sharedState || {
    currentPage: createQaPage(),
    loginCount: 0,
    sessionCount: 0,
    projectListCount: 0,
    pageLoadCount: 0,
    publicVerifyCount: 0,
    saveCount: 0,
    saveDelayMs: 0,
    strictRevisionCheck: false,
    revisionConflictCount: 0,
    saveSnapshots: [],
    revisionListCount: 0,
    leadLoadCount: 0,
    loginBody: null,
    unexpectedApis: [],
    externalRequests: [],
    interceptError: null,
  };

  const fulfill = (requestId, status, payload) => client.send('Fetch.fulfillRequest', {
    requestId,
    responseCode: status,
    responseHeaders: [
      { name: 'Content-Type', value: 'application/json; charset=utf-8' },
      { name: 'Cache-Control', value: 'no-cache, no-store' },
    ],
    body: jsonBody(payload),
  });

  const handler = async ({ requestId, request }) => {
    const url = new URL(request.url);
    // The F04 QA must not send *any* external requests. Inspect attempted
    // pixel/analytics requests without delivering real ad impressions.
    if (['http:', 'https:'].includes(url.protocol) && !['localhost', '127.0.0.1'].includes(url.hostname)) {
      state.externalRequests.push(request.url);
      await client.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      return;
    }
    if (!url.pathname.startsWith('/api/')) {
      await client.send('Fetch.continueRequest', { requestId });
      return;
    }

    const method = String(request.method || 'GET').toUpperCase();
    const pathname = url.pathname;
    const body = parsePostData(request.postData || '');

    if (pathname === '/api/auth/login' && method === 'POST') {
      state.loginCount += 1;
      state.loginBody = body;
      await fulfill(requestId, 200, { user, session: 'editor-e2e-session' });
      return;
    }

    if (pathname === '/api/auth/session' && method === 'POST') {
      state.sessionCount += 1;
      await fulfill(requestId, 200, { user, session: 'editor-e2e-session' });
      return;
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      await fulfill(requestId, 200, { ok: true });
      return;
    }

    if (pathname === '/api/projects' && method === 'GET') {
      state.projectListCount += 1;
      const page = state.currentPage;
      await fulfill(requestId, 200, {
        pages: [{
          id: page.id,
          projectId: page.projectId,
          ownerId: page.ownerId,
          title: page.title,
          slug: page.slug,
          status: page.status,
          revision: page.revision,
          updatedAt: page.updatedAt,
          leadCount: 0,
        }],
      });
      return;
    }

    if (pathname === '/api/account-page' && method === 'GET') {
      state.pageLoadCount += 1;
      await fulfill(requestId, 200, { page: state.currentPage });
      return;
    }

    if (pathname === '/api/leads' && method === 'GET') {
      state.leadLoadCount += 1;
      await fulfill(requestId, 200, { leads: [], total: 0, nextCursor: null, hasMore: false });
      return;
    }

    if (pathname === '/api/events' && method === 'GET') {
      await fulfill(requestId, 200, { events: [], total: 0, nextCursor: null, hasMore: false });
      return;
    }

    if (pathname === '/api/stats/summary' && method === 'GET') {
      await fulfill(requestId, 200, { summary: null, leads: [], events: [] });
      return;
    }

    const pageMatch = pathname.match(/^\/api\/pages\/([^/]+)$/);
    if (pageMatch) {
      const slug = decodeURIComponent(pageMatch[1]);
      if (method === 'GET') {
        if (slug !== state.currentPage.slug) {
          await fulfill(requestId, 404, { error: 'not found', code: 'PAGE_NOT_FOUND' });
          return;
        }
        if (url.searchParams.get('public') === '1') state.publicVerifyCount += 1;
        else state.pageLoadCount += 1;
        await fulfill(requestId, 200, { page: state.currentPage });
        return;
      }

      if (method === 'POST' && slug === state.currentPage.slug) {
        const incomingPage = body.page || {};
        if (state.strictRevisionCheck && body.expectedUpdatedAt !== state.currentPage.updatedAt) {
          state.revisionConflictCount += 1;
          await fulfill(requestId, 409, {
            ok: false,
            code: 'PAGE_REVISION_CONFLICT',
            error: 'Page revision conflict',
            latest: { updatedAt: state.currentPage.updatedAt, revision: state.currentPage.revision },
            page: state.currentPage,
          });
          return;
        }
        state.saveCount += 1;
        const saveNumber = state.saveCount;
        state.saveSnapshots.push(structuredClone(incomingPage));
        if (state.saveDelayMs > 0) await wait(state.saveDelayMs);
        state.currentPage = {
          ...incomingPage,
          id: state.currentPage.id,
          projectId: state.currentPage.projectId,
          ownerId: state.currentPage.ownerId,
          slug: state.currentPage.slug,
          status: 'published',
          revision: Number(state.currentPage.revision || 0) + 1,
          updatedAt: `2026-07-31T00:${String(saveNumber).padStart(2, '0')}:00.000Z`,
        };
        await fulfill(requestId, 200, {
          ok: true,
          page: state.currentPage,
          saveMode: body.saveMode || url.searchParams.get('saveMode') || '',
          saveRequestId: body.saveRequestId || '',
        });
        return;
      }
    }

    if (/^\/api\/pages\/[^/]+\/revisions/.test(pathname) && method === 'GET') {
      state.revisionListCount += 1;
      const revisionPage = createQaPage();
      revisionPage.revision = 2;
      revisionPage.updatedAt = '2026-07-30T00:00:00.000Z';
      revisionPage.blocks = revisionPage.blocks.map((block) => (
        block.id === 'editor-hero'
          ? { ...block, s: { ...block.s, title: revisionHeroTitle } }
          : block
      ));
      await fulfill(requestId, 200, {
        revisions: [{
          id: 'editor-revision-2',
          revision: 2,
          revisionAt: '2026-07-30T00:00:00.000Z',
          title: '이전 저장본',
          blocks: revisionPage.blocks.length,
          page: revisionPage,
        }],
      });
      return;
    }

    state.unexpectedApis.push(`${method} ${pathname}`);
    await fulfill(requestId, 404, { error: 'unexpected browser QA API request', method, pathname });
  };

  client.on('Fetch.requestPaused', (params) => {
    handler(params).catch((error) => {
      state.interceptError = error;
      client.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'Failed' }).catch(() => {});
    });
  });

  return state;
}

async function evaluate(client, expression) {
  const response = await client.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (response.exceptionDetails) {
    throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text || 'Browser evaluation failed');
  }
  return response.result?.value;
}

async function waitForBrowser(client, expression, label, timeoutMs = 18000) {
  qaStep(label);
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = await evaluate(client, expression);
    if (last) return last;
    await wait(200);
  }
  let diagnostic = '';
  if (/shared HEX|invalid HEX|stage4 legacy switch/.test(label)) {
    try {
      const snapshot = await evaluate(client, `(() => {
        const input = document.querySelector('.style-panel input[aria-label="버튼색 HEX"]');
        const color = document.querySelector('.style-panel input[aria-label="버튼색"]');
        const switchEl = document.querySelector('#editor-block-settings-editor-form .privacy-compact-panel .toggle [role="switch"]');
        const active = document.activeElement;
        return {
          inputValue: input?.value, inputInvalid: input?.getAttribute('aria-invalid'),
          colorValue: color?.value, inlineError: input?.closest('.color-clean')?.querySelector('[role="alert"]')?.textContent,
          switchChecked: switchEl?.getAttribute('aria-checked'), switchDisabled: switchEl?.disabled,
          switchVisible: !!switchEl?.getClientRects().length,
          activeTag: active?.tagName, activeRole: active?.getAttribute('role'),
          activeLabel: active?.getAttribute('aria-label'), activeValue: active?.value,
          pageSection: document.querySelector('.editor-page-options-heading h2, .screen-order-v2-settings-title h2')?.textContent,
        };
      })()`);
      diagnostic = ' | state=' + JSON.stringify(snapshot);
    } catch (diagnosticError) {
      diagnostic = ' | state unavailable: ' + String(diagnosticError);
    }
  }
  throw new Error(`${label} did not become ready: ${JSON.stringify(last)}` + diagnostic);
}

async function waitForState(check, label, timeoutMs = 15000) {
  qaStep(label);
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (check()) return;
    await wait(100);
  }
  throw new Error(`${label} did not complete`);
}

async function setViewport(client, width, height, mobile = false) {
  await client.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    screenWidth: width,
    screenHeight: height,
    deviceScaleFactor: 1,
    mobile,
  });
  await client.send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: mobile ? 5 : 0 });
  await wait(350);
}

// Controlled HEX fields must be exercised with a trusted Chrome text-input
// event, not only a synthetic DOM event on a native value setter. Input.insertText
// triggers React's real input pipeline, including validation on subsequent blur.
async function typeInputValue(client, selector, value) {
  // Focus and select in the SAME browser task. A lazy block inspector can
  // remount between two CDP calls, so a separate focusSelector() followed
  // by a second activeElement check is not an atomic typing operation.
  const target = String(value);
  let applied = false;
  for (let attempt = 0; attempt < 5 && !applied; attempt += 1) {
    const focused = await evaluate(client, `(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) return false;
      element.focus({ preventScroll: true });
      element.select();
      return document.activeElement === element;
    })()`);
    if (!focused) {
      await wait(90);
      continue;
    }
    await client.send('Input.insertText', { text: target });
    applied = await evaluate(client,
      `document.querySelector(${JSON.stringify(selector)})?.value === ${JSON.stringify(target)}`);
    if (!applied) await wait(90);
  }
  assert(applied, `Unable to type into a live controlled input: ${selector}`);
}

async function setInputValue(client, selector, value) {
  const result = await evaluate(client, `(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return false;
    const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
    setter?.call(element, ${JSON.stringify(value)});
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return element.value === ${JSON.stringify(value)};
  })()`);
  assert(result, `Unable to set input value for ${selector}`);
}

async function showBlockList(client) {
  // The beginner editor uses ONE left pane; return from the selected editor
  // before using the list. Compact keeps three explicit task choices.
  await evaluate(client, `(() => {
    const layout = document.querySelector('.edit-layout');
    if (!layout) return;
    if (layout.dataset.editorDensity === 'compact') {
      if (layout.dataset.compactView !== 'blocks') {
        [...layout.querySelectorAll('.editor-workflow-compact-switch button')]
          .find(button => button.textContent.trim() === '블록 목록')?.click();
      }
    } else if (!document.querySelector('.editor-composition-panel')?.getClientRects().length) {
      document.querySelector('.editor-canvas-blocks-toggle')?.click();
    }
  })()`);
  await waitForBrowser(client,
    "!!document.querySelector('.editor-composition-panel .screen-order-v2-list-view')?.getClientRects().length",
    'beginner block list visible');
  // Let the return-to-list focus transfer complete before the next keyboard action.
  await evaluate(client, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
}

async function openBlockSettings(client, blockId) {
  const panelId = `editor-block-settings-${blockId}`;
  if (!(await evaluate(client, `!!document.getElementById(${JSON.stringify(panelId)})`))) {
    await clickSelector(client, `#editor-block-${blockId} .screen-order-v2-head`);
    await waitForBrowser(client, `!!document.getElementById(${JSON.stringify(panelId)})`, 'selected block settings');
  }
}

async function revealWorkspaceNavigation(client, selector) {
  await evaluate(client, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); const menu = el?.closest('details.workspace-editor-nav'); if (menu && el !== menu.querySelector('summary') && !menu.open) menu.querySelector('summary')?.click(); })()`);
}

async function clickSelector(client, selector) {
  await revealWorkspaceNavigation(client, selector);
  if (/^#editor-block-(?!settings-)|^\.topnav-fixed-card|^\.bottom-cta-card|^\.footer-fixed-card|^\.fixed-add-dock|^\.add-toggle/.test(selector) || selector.includes('editor-page-settings-button')) await showBlockList(client);
  // Open the actual optional fixed region before interacting with a hidden row.
  await evaluate(client, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); const group = el?.closest('.screen-order-fixed-blocks'); const toggle = group?.querySelector('.editor-fixed-group-toggle'); if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click(); })()`);
  if (selector.includes('editor-page-settings-button')) {
    await evaluate(client, "document.querySelector('.editor-page-more:not([open]) > summary')?.click()");
  }
  const clicked = await evaluate(client, `(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element || element.getClientRects().length === 0) return false;
    element.scrollIntoView({ block: 'center', inline: 'center' });
    element.click();
    return true;
  })()`);
  assert(clicked, `Unable to click ${selector}`);
}

async function clickButtonByText(client, scopeSelector, text) {
  await revealWorkspaceNavigation(client, scopeSelector);
  if (scopeSelector.startsWith('.fixed-add-dock')) await showBlockList(client);
  const clicked = await evaluate(client, `(() => {
    const scope = document.querySelector(${JSON.stringify(scopeSelector)}) || document;
    const button = [...scope.querySelectorAll('button')].find((item) => item.textContent.trim() === ${JSON.stringify(text)});
    if (!button) return false;
    button.scrollIntoView({ block: 'center', inline: 'center' });
    button.click();
    return true;
  })()`);
  assert(clicked, `Unable to click button "${text}" in ${scopeSelector}`);
}

const KEYBOARD_KEYS = {
  Tab: { key: 'Tab', code: 'Tab', virtualKeyCode: 9 },
  Enter: { key: 'Enter', code: 'Enter', virtualKeyCode: 13 },
  Space: { key: ' ', code: 'Space', virtualKeyCode: 32 },
  Escape: { key: 'Escape', code: 'Escape', virtualKeyCode: 27 },
};

async function pressKeyboardKey(client, keyName, { shift = false } = {}) {
  const config = KEYBOARD_KEYS[keyName];
  assert(config, `Unsupported browser QA key: ${keyName}`);
  const modifiers = shift ? 8 : 0;
  const base = {
    key: config.key,
    code: config.code,
    windowsVirtualKeyCode: config.virtualKeyCode,
    nativeVirtualKeyCode: config.virtualKeyCode,
    modifiers,
  };
  await client.send('Input.dispatchKeyEvent', {
    type: 'keyDown', ...base,
    // Native summary activation listens for Enter's character event in Chrome.
    ...(keyName === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}),
  });
  await client.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  await wait(120);
}

async function focusSelector(client, selector) {
  await revealWorkspaceNavigation(client, selector);
  if (/^#editor-block-(?!settings-)/.test(selector)) await showBlockList(client);
  await evaluate(client, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); const group = el?.closest('.screen-order-fixed-blocks'); const toggle = group?.querySelector('.editor-fixed-group-toggle'); if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click(); })()`);
  const focused = await evaluate(client, `(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return false;
    element.scrollIntoView({ block: 'center', inline: 'center' });
    element.focus();
    return document.activeElement === element;
  })()`);
  assert(focused, `Unable to focus ${selector}`);
  await waitForBrowser(client, `document.activeElement === document.querySelector(${JSON.stringify(selector)})`, `keyboard target ${selector}`);
}

async function clickPointer(client, selector) {
  await revealWorkspaceNavigation(client, selector);
  if (/^#editor-block-(?!settings-)|^\.fixed-add-dock|^\.add-toggle/.test(selector)) await showBlockList(client);
  const point = await evaluate(client, `(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element?.getClientRects().length) return null;
    element.scrollIntoView({ block: 'center', inline: 'center' });
    const rect = element.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  assert(point, `Unable to resolve click geometry: ${selector}`);

  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', buttons: 1, clickCount: 1 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', buttons: 0, clickCount: 1 });
  await wait(150);
}

// Click the matching row's portal action rather than whichever menu happens
// to be mounted while focus is transferring between the list and Inspector.
async function clickRowMenuAction(client, blockId, label) {
  const trigger = `#editor-block-${blockId} .screen-order-v2-action`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const ready = await evaluate(client, `(() => {
      const button = document.querySelector(${JSON.stringify(trigger)});
      const menu = button?.getAttribute('aria-expanded') === 'true'
        ? document.getElementById(button.getAttribute('aria-controls') || '')
        : null;
      return !!menu && [...menu.querySelectorAll('button')].some((b) =>
        b.textContent.trim() === ${JSON.stringify(label)} && !b.disabled);
    })()`);
    if (!ready) await clickSelector(client, trigger);
    const clicked = await evaluate(client, `(() => {
      const trigger = document.querySelector(${JSON.stringify(trigger)});
      const menu = trigger?.getAttribute('aria-expanded') === 'true'
        ? document.getElementById(trigger.getAttribute('aria-controls') || '')
        : null;
      const action = [...(menu?.querySelectorAll('button') || [])]
        .find((item) => item.textContent.trim() === ${JSON.stringify(label)} && !item.disabled);
      if (!action) return false;
      action.click();
      return true;
    })()`);
    if (clicked) return;
  }
  throw new Error(`Could not activate ${label} for exact row ${blockId}`);
}

async function normalBlockOrder(client) {
  return evaluate(client, `[...document.querySelectorAll('.screen-order-v2-list .screen-order-v2-item')].map((item) => item.id)`);
}

async function normalBlockCount(client) {
  return evaluate(client, `document.querySelectorAll('.screen-order-v2-list .screen-order-v2-item').length`);
}

async function dragPointer(client, sourceSelector, targetSelector) {
  await showBlockList(client);
  const sourcePoint = await evaluate(client, `(() => {
    const source = document.querySelector(${JSON.stringify(sourceSelector)});
    if (!source) return null;
    source.scrollIntoView({ block: 'center', inline: 'center' });
    const rect = source.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  assert(sourcePoint, `Unable to resolve drag source geometry: ${sourceSelector}`);

  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sourcePoint.x, y: sourcePoint.y });
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: sourcePoint.x, y: sourcePoint.y, button: 'left', buttons: 1, clickCount: 1 });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: sourcePoint.x,
    y: sourcePoint.y - 10,
    button: 'left',
    buttons: 1,
  });
  await wait(80);

  const targetPoint = await evaluate(client, `(() => {
    const target = document.querySelector(${JSON.stringify(targetSelector)});
    if (!target) return null;
    target.scrollIntoView({ block: 'center', inline: 'center' });
    const rect = target.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + Math.max(2, rect.height / 2) };
  })()`);
  assert(targetPoint, `Unable to resolve drag target geometry: ${targetSelector}`);
  await wait(100);

  for (let step = 1; step <= 10; step += 1) {
    const ratio = step / 10;
    await client.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: sourcePoint.x + (targetPoint.x - sourcePoint.x) * ratio,
      y: (sourcePoint.y - 10) + (targetPoint.y - (sourcePoint.y - 10)) * ratio,
      button: 'left',
      buttons: 1,
    });
    await wait(45);
  }
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: targetPoint.x, y: targetPoint.y, button: 'left', buttons: 0, clickCount: 1 });
  await wait(250);
}

async function capture(client, name) {
  qaStep('screenshot: ' + name);
  const image = await client.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
  const target = path.join(screenshotDir, `${name}.png`);
  await writeFile(target, Buffer.from(image.data, 'base64'));
  return target;
}

async function assertEditorHeader(client, label) {
  const metrics = await evaluate(client, `(() => {
    const header = document.querySelector('.editor-panel-header');
    const heading = header?.querySelector('.panel-editor-heading');
    const title = heading?.querySelector('h1');
    const publish = header?.querySelector('.panel-actions .primary-btn');
    const announcement = header?.querySelector('.panel-save-announce[role="status"]');
    if (!header || !title || !publish || !announcement) return null;
    const box = header.getBoundingClientRect();
    const titleBox = title.getBoundingClientRect();
    const actionsBox = header.querySelector('.panel-actions').getBoundingClientRect();
    const controls = [...header.querySelectorAll('button, summary')].filter((item) => item.getClientRects().length);
    const chromeButtons = [...header.querySelectorAll('.workspace-editor-nav-inline .top-tabs > button,.panel-actions > button,.panel-backup-action > summary,.editor-header-task-tools button')].filter(item => item.getClientRects().length);
    const chromeStyles = chromeButtons.map(item => { const css = getComputedStyle(item); return { height: css.height, radius: css.borderTopLeftRadius, shadow: css.boxShadow }; });
    const activeTab = header.querySelector('.workspace-editor-nav-inline [aria-selected="true"]');
    const preview = header.querySelector('.panel-preview-button');
    const publishLabel = publish.querySelector('.editor-command-label');
    const publishIcon = publish.querySelector('svg');
    return { chromeStyles, publishBackground: getComputedStyle(publish).backgroundColor,
      publishColor: getComputedStyle(publish).color,
      publishFill: getComputedStyle(publish).webkitTextFillColor,
      publishLabelColor: publishLabel && getComputedStyle(publishLabel).webkitTextFillColor,
      publishIconColor: publishIcon && getComputedStyle(publishIcon).stroke,
      navigationCentered: !activeTab || activeTab.closest('nav')?.parentElement === header,
      activeIndicator: activeTab ? getComputedStyle(activeTab, '::after').backgroundColor : null,
      previewBackground: preview ? getComputedStyle(preview).backgroundColor : null,
      activeTabBackground: activeTab ? getComputedStyle(activeTab).backgroundColor : null,
      title: title.textContent, titleAttribute: title.title, titleWidth: titleBox.width,
      statusBoxRemoved: !header.querySelector('.panel-save-status,.operations-save-status,.panel-status-track'),
      statusAnnouncement: announcement.textContent,
      announceHidden: announcement.getBoundingClientRect().width <= 1 && announcement.getBoundingClientRect().height <= 1,
      publicState: publish.dataset.publicState,
      draftState: publish.dataset.draftState,
      publishTitle: publish.title,
      publishDescription: publish.getAttribute('aria-describedby'),
      fullTitle: titleBox.right <= box.right + 2 && (titleBox.right <= actionsBox.left - 4 || titleBox.bottom <= actionsBox.top),
      controlsFit: controls.every((item) => { const rect = item.getBoundingClientRect(); return rect.left >= box.left && rect.right <= box.right + 2; }),
      duplicateHeading: !!header.querySelector('.operations-panel-title-row'),
      preview: controls.some((item) => item.textContent.trim() === '미리보기'),
      publish: !!header.querySelector('.panel-actions .primary-btn'),
      back: !!header.querySelector('[aria-label="페이지 목록으로"]') };
  })()`);
  assert(metrics && metrics.title === createQaPage().title && metrics.titleAttribute === metrics.title
    && metrics.titleWidth >= 130 && metrics.fullTitle
    && metrics.statusBoxRemoved && metrics.announceHidden && metrics.statusAnnouncement.includes('공개:')
    && metrics.publicState && metrics.draftState && metrics.publishDescription === 'panel-save-announce'
    && metrics.publishTitle.includes('편집본:')
    && metrics.controlsFit && !metrics.duplicateHeading && metrics.preview && metrics.publish && metrics.back,
    label + ' must retain readable page identity, save state and primary actions: ' + JSON.stringify(metrics));
  assert(metrics.publishBackground === 'rgb(17, 122, 102)'
    && metrics.previewBackground === 'rgb(255, 255, 255)'
    && metrics.publishColor === 'rgb(255, 255, 255)' && metrics.publishFill === 'rgb(255, 255, 255)'
    && metrics.publishLabelColor === 'rgb(255, 255, 255)' && metrics.publishIconColor === 'rgb(255, 255, 255)'
    && metrics.navigationCentered
    && (!metrics.activeIndicator || metrics.activeIndicator === 'rgb(17, 122, 102)')
    && metrics.chromeStyles.every(css => css.height === '40px' && css.radius === '7px' && css.shadow === 'none'),
    label + ' must use one green, flat, 40px header control system: ' + JSON.stringify(metrics));
  await clickPointer(client, '.panel-backup-action summary');
  const menuFits = await evaluate(client, `(() => {
    const button = document.querySelector('.panel-backup-dropdown button');
    const rect = button.getBoundingClientRect();
    return rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight
      && button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
  })()`);
  assert(menuFits, label + ' menu must remain visible and pointer-reachable');
  await pressKeyboardKey(client, 'Escape');
  assert(await evaluate(client, `!document.querySelector('.panel-backup-action').open
    && document.querySelector('.panel-backup-dropdown').getClientRects().length === 0`),
    label + ' closed menu must leave the layout and keyboard order');
}

async function collectDesktopMetrics(client) {
  return evaluate(client, String.raw`(() => {
    const rect = (element) => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
    };
    const shell = document.querySelector('.builder-shell');
    const left = document.querySelector('.work-panel');
    const preview = document.querySelector('.preview-workspace');
    const frame = document.querySelector('.phone-frame');
    const header = document.querySelector('.panel-header');
    const workPanel = document.querySelector('.work-panel');
    const topTabs = document.querySelector('.top-tabs');
    const pageSettings = document.querySelector('.edit-layout[data-persistent-navigator=true] .editor-page-settings-button') || document.querySelector('.editor-page-more > summary');
    const cockpit = document.querySelector('.conversion-cockpit');
    return {
      path: location.pathname,
      bodyScrollWidth: document.body?.scrollWidth || 0,
      documentScrollWidth: document.documentElement?.scrollWidth || 0,
      innerWidth,
      shell: rect(shell),
      left: rect(left),
      preview: rect(preview),
      frame: rect(frame),
      previewContentCenterX: preview ? (() => {
        const bounds = preview.getBoundingClientRect();
        const style = getComputedStyle(preview);
        return (bounds.left + parseFloat(style.paddingLeft)
          + bounds.right - parseFloat(style.paddingRight)) / 2;
      })() : null,
      composition: rect(document.querySelector('.editor-composition-panel')),
      inspector: rect(document.querySelector('.editor-properties-panel')),
      separateDesktop: document.querySelector('.edit-layout')?.dataset.editorExperience === 'separate-settings' && innerWidth >= 1280,
      inspectorOpen: document.querySelector('.edit-layout')?.dataset.inspectorOpen === 'true',
      pageOnly: document.querySelector('.edit-layout')?.dataset.pageOnly === 'true',
      persistentNavigator: document.querySelector('.edit-layout')?.dataset.persistentNavigator === 'true',
      inspectorKind: document.querySelector('.edit-layout')?.dataset.inspectorKind,
      selectedEditorType: document.querySelector('.edit-layout')?.dataset.selectedBlockType,
      previewDirectChildren: preview?.children?.length || 0,
      previewFrameCount: preview?.querySelectorAll('.phone-frame').length || 0,
      frameContentWidth: frame?.querySelector('.landing-page')?.clientWidth || 0,
      header: rect(header),
      workPanel: rect(workPanel),
      topTabs: rect(topTabs?.getClientRects().length ? topTabs : document.querySelector('.workspace-editor-nav > summary')),
      pageSettings: rect(pageSettings),
      cockpit: rect(cockpit),
      shellGridColumns: shell ? getComputedStyle(shell).gridTemplateColumns : '',
      mobile: shell?.classList.contains('mobile-operations-shell') || false,
      heroTitleVisible: !!frame && (frame.innerText || '').includes(${JSON.stringify(finalHeroTitle)}),
      fallback: !!document.querySelector('.app-error-screen, .error-screen, .block-render-fallback'),
    };
  })()`);
}

async function collectNarrowDesktopMetrics(client) {
  return evaluate(client, String.raw`(() => {
    const rect = (element) => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
    };
    return {
      path: location.pathname,
      innerWidth,
      bodyScrollWidth: document.body?.scrollWidth || 0,
      documentScrollWidth: document.documentElement?.scrollWidth || 0,
      shell: rect(document.querySelector('.builder-shell')),
      left: rect(document.querySelector('.work-panel')),
      workPanel: rect(document.querySelector('.work-panel')),
      editLayout: rect(document.querySelector('.edit-layout')),
      composition: rect(document.querySelector('.editor-composition-panel')),
      inspector: rect(document.querySelector('.editor-properties-panel')),
      inspectorOpen: document.querySelector('.edit-layout')?.dataset.inspectorOpen === 'true',
      pageOnly: document.querySelector('.edit-layout')?.dataset.pageOnly === 'true',
      persistentNavigator: document.querySelector('.edit-layout')?.dataset.persistentNavigator === 'true',
      frameContentWidth: document.querySelector('.preview-workspace .phone-frame .landing-page')?.clientWidth || 0,
      compactView: document.querySelector('.edit-layout')?.dataset.compactView,
      minIdentityWidth: Math.min(...[...document.querySelectorAll('.editor-composition-panel .screen-order-v2-identity-copy')].map(el => el.getBoundingClientRect().width)),
      inspectorGroupLabelHeights: [...document.querySelectorAll('.inspector-primary-heading, .inspector-disclosure > summary > strong')].map(el => el.getBoundingClientRect().height),
      duplicateInspectorNavigation: !!document.querySelector('.inspector-navigation'),
      frame: rect(document.querySelector('.preview-workspace .phone-frame')),
      preview: rect(document.querySelector('.preview-workspace')),
      topTabs: rect(document.querySelector('.top-tabs')),
      pageSettings: rect(document.querySelector('.edit-layout[data-persistent-navigator=true] .editor-page-settings-button') || document.querySelector('.editor-page-more > summary')),
      cockpit: rect(document.querySelector('.conversion-cockpit')),
      shellGridColumns: getComputedStyle(document.querySelector('.builder-shell')).gridTemplateColumns,
      mobile: document.querySelector('.builder-shell')?.classList.contains('mobile-operations-shell') || false,
      fallback: !!document.querySelector('.app-error-screen, .error-screen, .block-render-fallback'),
    };
  })()`);
}

async function collectMobileMetrics(client) {
  return evaluate(client, String.raw`(() => {
    const rect = (element) => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
    };
    const shell = document.querySelector('.builder-shell');
    const left = document.querySelector('.work-panel');
    const header = document.querySelector('.mobile-operations-header');
    const workPanel = document.querySelector('.work-panel');
    const tabs = document.querySelector('.top-tabs');
    const tabButtons = [...document.querySelectorAll('.top-tabs > button')];
    const tabStyle = tabs ? getComputedStyle(tabs) : null;
    return {
      path: location.pathname,
      innerWidth,
      bodyScrollWidth: document.body?.scrollWidth || 0,
      documentScrollWidth: document.documentElement?.scrollWidth || 0,
      shell: rect(shell),
      left: rect(left),
      header: rect(header),
      workPanel: rect(workPanel),
      tabs: rect(tabs),
      tabButtonRects: tabButtons.map(rect),
      tabButtonCount: tabButtons.length,
      activeTabCount: tabButtons.filter((button) => button.classList.contains('active')).length,
      tabsGridColumns: tabStyle?.gridTemplateColumns || '',
      tabsPosition: tabStyle?.position || '',
      tabsTop: tabStyle?.top || '',
      mobile: shell?.classList.contains('mobile-operations-shell') || false,
      previewExists: !!document.querySelector('.preview-workspace, .phone-frame'),
      text: (document.body?.innerText || '').slice(0, 500),
      fallback: !!document.querySelector('.app-error-screen, .error-screen, .block-render-fallback'),
    };
  })()`);
}

function assertInsideViewport(rect, width, label, tolerance = 3) {
  assert(rect, `${label} bounds are missing`);
  assert(rect.left >= -tolerance, `${label} spills left: ${JSON.stringify(rect)}`);
  assert(rect.right <= width + tolerance, `${label} spills right: ${JSON.stringify({ rect, width })}`);
}

function assertDesktop(metrics) {
  assert(metrics.path === '/app', `desktop editor route changed: ${metrics.path}`);
  assert(!metrics.mobile, 'desktop editor unexpectedly entered mobile operations mode');
  assert(!metrics.fallback, 'desktop editor rendered an error fallback');
  assert(metrics.bodyScrollWidth <= metrics.innerWidth + 3, `desktop body overflow: ${metrics.bodyScrollWidth} > ${metrics.innerWidth}`);
  assert(metrics.documentScrollWidth <= metrics.innerWidth + 3, `desktop document overflow: ${metrics.documentScrollWidth} > ${metrics.innerWidth}`);
  assertInsideViewport(metrics.shell, metrics.innerWidth, 'desktop builder shell');
  assertInsideViewport(metrics.left, metrics.innerWidth, 'desktop left workspace');
  assertInsideViewport(metrics.preview, metrics.innerWidth, 'desktop preview workspace');
  assert(metrics.frame?.top <= (metrics.preview?.top || 0) + (metrics.innerWidth <= 1450 ? 305 : 145), 'desktop phone follows the editing heading and responsive contextual toolbar without excessive blank space');
  assertInsideViewport(metrics.workPanel, metrics.innerWidth, 'desktop work panel');
  assertInsideViewport(metrics.topTabs, metrics.innerWidth, 'desktop main tabs');
  assertInsideViewport(metrics.pageSettings, metrics.innerWidth, 'desktop page settings entry');
  if (metrics.inspectorOpen) assertInsideViewport(metrics.inspector, metrics.innerWidth, 'desktop left block settings panel');
  assert(!metrics.cockpit, 'desktop preview must not expose the removed conversion cockpit');
  assert(metrics.workPanel?.right <= metrics.preview?.left + 3, `desktop editor and preview overlap: ${JSON.stringify({ left: metrics.left, preview: metrics.preview })}`);
  assert(String(metrics.shellGridColumns || '').trim().split(/\s+/).length === 2,
    `desktop shell must always have one working pane and one preview: ${metrics.shellGridColumns}`);
  assertReferenceTracks(metrics, metrics.innerWidth);
  assert(metrics.workPanel.right <= metrics.preview.left + 3
    && metrics.frame.left >= metrics.workPanel.right + 2
    && (!metrics.inspectorOpen || metrics.frame.left >= metrics.inspector.right + 2),
    `390px page and left task panels must never overlap: ${JSON.stringify(metrics)}`);
  assert(metrics.previewDirectChildren === 1 && metrics.previewFrameCount === 1,
    `preview must contain just one phone and no promotional sidecar: ${JSON.stringify({ children: metrics.previewDirectChildren, frames: metrics.previewFrameCount })}`);
  assert(metrics.frame?.width >= 390 && metrics.frame?.width <= 406 && Math.abs(metrics.frameContentWidth - 390) <= 1,
    `mobile preview content must be 390px: ${JSON.stringify({ frame: metrics.frame, content: metrics.frameContentWidth })}`);
  assert(metrics.frame.left >= metrics.workPanel.right + 2
    && metrics.frame.right <= metrics.preview.right + 3
    && (!metrics.inspectorOpen || metrics.frame.left >= metrics.inspector.right + 2),
    `single real page must remain to the right of the independent editor: ${JSON.stringify({ frame: metrics.frame, inspector: metrics.inspector, preview: metrics.preview })}`);
  assert(metrics.heroTitleVisible, 'saved hero title is not visible in desktop preview');
}

function assertReferenceTracks(metrics, width) {
  const wide = metrics.persistentNavigator;
  const expectedList = Math.min(344, Math.max(264, 0.23 * width));
  const expectedSettings = Math.min(448, Math.max(352, 0.28 * width));
  const expected = wide ? expectedList + (metrics.inspectorOpen ? expectedSettings : 0) : Math.min(468, Math.max(402, 0.33 * width));
  const taskWidth = metrics.workPanel?.width || 0;
  if (metrics.pageOnly) {
    assert(taskWidth <= 2 && (metrics.composition?.width || 0) <= 1 && (metrics.inspector?.width || 0) <= 1, 'page-only entry must hide both task panels');
    return;
  }
  assert(Math.abs(taskWidth - expected) <= 4,
    `beginner task pane must be readable at ${width}px: ${JSON.stringify({taskWidth,expected})}`);
  const listWidth = metrics.composition?.width || 0;
  const settingsWidth = metrics.inspector?.width || 0;
  if (wide) {
    assert(Math.abs(listWidth - expectedList) <= 3 && (metrics.inspectorOpen ? Math.abs(settingsWidth - expectedSettings) <= 3 && metrics.composition.right <= metrics.inspector.left + 2 : settingsWidth < 1),
      `persistent widget list and selected settings must fit at ${width}px: ${JSON.stringify({listWidth,settingsWidth})}`);
  } else {
    assert(metrics.inspectorOpen ? Math.abs(settingsWidth - taskWidth) <= 3 && listWidth < 1 : Math.abs(listWidth - taskWidth) <= 3 && settingsWidth < 1,
      `only one laptop task must be visible at ${width}px: ${JSON.stringify({listWidth,settingsWidth})}`);
  }
}

function assertNarrowDesktop(metrics, width) {
  // A laptop has one page with an on-click left editor; at 200%
  // zoom, the same fine-pointer editor stacks into full-width sections.
  const stacked = width < 900;
  assert(metrics.path === '/app', `narrow desktop editor route changed: ${metrics.path}`);
  assert(!metrics.mobile, 'narrow desktop unexpectedly entered mobile operations mode');
  assert(!metrics.fallback, 'narrow desktop rendered an error fallback');
  assert(metrics.bodyScrollWidth <= width + 3, `narrow desktop body overflow: ${metrics.bodyScrollWidth} > ${width}`);
  assert(metrics.documentScrollWidth <= width + 3, `narrow desktop document overflow: ${metrics.documentScrollWidth} > ${width}`);
  assertInsideViewport(metrics.shell, width, 'narrow desktop builder shell');
  assertInsideViewport(metrics.left, width, 'narrow desktop left workspace');
  assertInsideViewport(metrics.topTabs, width, 'narrow desktop main tabs');
  assertInsideViewport(metrics.inspector, width, 'narrow desktop properties inspector');
  assertInsideViewport(metrics.preview, width, 'narrow desktop preview workspace');
  // The laptop uses the same visible task pane as desktop, not a hidden drawer.
  if (!stacked && !metrics.inspectorOpen && !metrics.pageOnly) assert(metrics.minIdentityWidth >= 60, `long Korean block names need space at ${width}px: ${metrics.minIdentityWidth}`);
  assert(!metrics.duplicateInspectorNavigation && metrics.inspectorGroupLabelHeights.every(height => height <= 40),
    `selected inspector headings must stay accessible: ${JSON.stringify(metrics.inspectorGroupLabelHeights)}`);
  assert(!metrics.cockpit, 'narrow desktop preview must not expose removed conversion cockpit');
  assert(String(metrics.shellGridColumns || '').trim().split(/\s+/).length === (stacked ? 1 : 2),
    `laptop must keep one task column alongside its preview at ${width}px: ${metrics.shellGridColumns}`);
  if (stacked) {
    assert(metrics.compactView === 'page' && metrics.frameContentWidth === 390
      && metrics.preview?.width >= Math.min(width, 390) - 3,
      `zoomed desktop must offer its real-page-first view without squashing the preview: ${JSON.stringify({compactView:metrics.compactView,preview:metrics.preview})}`);
  } else {
    assertReferenceTracks(metrics, width);
    assert(!metrics.inspectorOpen || metrics.frame.left >= metrics.inspector.right + 2,
      `narrow desktop selected editor must appear left of the 390px page at ${width}px`);
  }
  assert(Math.abs(metrics.frameContentWidth - 390) <= 1,
    `narrow desktop real page must retain 390px default: ${metrics.frameContentWidth}`);
  assert(metrics.frame.left >= metrics.preview.left - 2 && metrics.frame.right <= metrics.preview.right + 2,
    `narrow desktop phone must remain in canvas at ${width}px: ${JSON.stringify(metrics.frame)}`);
  if (stacked) {
    assert(Math.abs((metrics.preview.left + metrics.preview.right) / 2
      - (metrics.frame.left + metrics.frame.right) / 2) <= 6,
      `narrow desktop phone must be centered at ${width}px: ${JSON.stringify(metrics.frame)}`);
  } else {
    assert((!metrics.inspectorOpen || metrics.frame.left >= metrics.inspector.right + 2)
      && Math.abs(metrics.frame.left - (metrics.workPanel.width + (width - metrics.workPanel.width - 394) / 2)) <= 7,
      `laptop phone must stay to the right of the left settings at ${width}px: ${JSON.stringify(metrics.frame)}`);
  }
}

function assertMobile(metrics, viewport) {
  assert(metrics.path === '/app', `${viewport.name} editor route changed: ${metrics.path}`);
  assert(metrics.mobile, `${viewport.name} did not enter mobile operations mode`);
  assert(!metrics.previewExists, `${viewport.name} must not render the desktop preview pane`);
  assert(!metrics.fallback, `${viewport.name} rendered an error fallback`);
  assert(metrics.bodyScrollWidth <= viewport.width + 3, `${viewport.name} body overflow: ${metrics.bodyScrollWidth} > ${viewport.width}`);
  assert(metrics.documentScrollWidth <= viewport.width + 3, `${viewport.name} document overflow: ${metrics.documentScrollWidth} > ${viewport.width}`);
  assertInsideViewport(metrics.shell, viewport.width, `${viewport.name} builder shell`);
  assertInsideViewport(metrics.left, viewport.width, `${viewport.name} left workspace`);
  assertInsideViewport(metrics.header, viewport.width, `${viewport.name} operations header`);
  assertInsideViewport(metrics.workPanel, viewport.width, `${viewport.name} work panel`);
  assertInsideViewport(metrics.tabs, viewport.width, `${viewport.name} tabs`);
  assert(metrics.tabButtonCount === 2, `${viewport.name} must expose exactly two operations tabs: ${metrics.tabButtonCount}`);
  assert(metrics.activeTabCount === 1, `${viewport.name} must keep exactly one active operations tab: ${metrics.activeTabCount}`);
  assert(String(metrics.tabsGridColumns || '').trim().split(/\s+/).length === 2, `${viewport.name} tabs must render as two grid columns: ${metrics.tabsGridColumns}`);
  assert(metrics.tabsPosition === 'sticky' && metrics.tabsTop === '0px', `${viewport.name} operations tabs must stay sticky at the top: ${JSON.stringify({ position: metrics.tabsPosition, top: metrics.tabsTop })}`);
  assert(metrics.tabButtonRects.every((button) => button && button.width > 0 && button.height >= 36), `${viewport.name} operations tab hit areas are invalid: ${JSON.stringify(metrics.tabButtonRects)}`);
  for (const [index, button] of metrics.tabButtonRects.entries()) assertInsideViewport(button, viewport.width, `${viewport.name} tab button ${index + 1}`);
  assert(metrics.header?.bottom <= metrics.tabs?.top + 4, `${viewport.name} operations header overlaps the tab bar: ${JSON.stringify({ header: metrics.header, tabs: metrics.tabs })}`);
  assert(metrics.text.includes('모바일 운영'), `${viewport.name} mobile operations heading is missing`);
  assert(metrics.text.includes('접수함') && metrics.text.includes('통계'), `${viewport.name} operations tabs are missing`);
}

async function run() {
  const chrome = resolveChrome();
  assert(chrome, 'Chrome or Chromium executable was not found');
  await mkdir(screenshotDir, { recursive: true });
  const profileDir = await mkdtemp(path.join(tmpdir(), 'inlet-editor-browser-'));
  const backupDownloadDir = path.join(profileDir, 'backup-e2e');
  const browserErrors = [];
  let child = null;
  let client = null;
  let secondClient = null;
  let draftTabClient = null;
  let longPageClient = null;

  try {
    qaStep('starting Chrome');
    child = spawn(chrome, [
      '--headless=new',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--no-sandbox',
      '--hide-scrollbars',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profileDir}`,
      'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    const chromeStderr = [];
    child.stderr?.on('data', (chunk) => {
      chromeStderr.push(String(chunk));
      if (chromeStderr.length > 60) chromeStderr.shift();
    });
    child.on('error', (error) => {
      chromeStderr.push('Chrome spawn error: ' + error.message);
    });
    console.log('[editor-qa] chrome executable:', chrome, 'debug port:', debugPort, 'pid:', child.pid || 'unavailable');
    try {
      await waitForChrome(debugPort);
    } catch (error) {
      const reason = chromeStderr.join('').slice(-6000).trim();
      throw new Error(error.message
        + '; chrome exit=' + String(child.exitCode)
        + '; signal=' + String(child.signalCode)
        + (reason ? '; chrome stderr=' + reason : '; chrome produced no stderr'));
    }
    await mkdir(backupDownloadDir, { recursive: true });
    const targets = await fetchJson(`http://127.0.0.1:${debugPort}/json/list`);
    const target = targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
    assert(target, 'Chrome page target was not found');

    client = createCdp(target.webSocketDebuggerUrl);
    client.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      browserErrors.push(exceptionDetails?.exception?.description || exceptionDetails?.text || 'Browser exception');
    });

    await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: backupDownloadDir });
    await client.send('DOM.enable');
    await client.send('Page.enable');
    // A real unsaved-work warning must be acknowledged for an automated reload.
    // Without a CDP dialog handler, Page.reload can remain pending indefinitely.
    client.on('Page.javascriptDialogOpening', (dialog) => {
      if (dialog.type === 'beforeunload') {
        client.send('Page.handleJavaScriptDialog', { accept: true }).catch((error) => {
          browserErrors.push('beforeunload dialog handling: ' + error.message);
        });
      }
    });
    await client.send('Runtime.enable');
    await client.send('Network.enable');
    await client.send('Fetch.enable', { patterns: [{ urlPattern: '*://*/*', requestStage: 'Request' }] });
    const apiState = createApiMock(client);
    // Valid conversion tags make accidentally installing tracking observable.
    apiState.currentPage.meta = {
      ...apiState.currentPage.meta,
      gtm: 'GTM-F04QA', ga4: 'G-F04QA123', googleAdsTag: 'AW-12345678',
      pixel: '123456789012345', naver: 's_f04qa', kakao: '1234567890',
    };
    apiState.currentPage.integrations.conversion = {
      enabled: true, dataLayer: true, metaPixel: true,
      googleAds: true, naver: true, kakao: true,
    };
    qaStep('launch authenticated editor');

    await setViewport(client, 1280, 900, false);
    await client.send('Page.navigate', { url: `${origin}/login` });
    await waitForBrowser(client, `!!document.querySelector('.auth-card')`, 'login screen');

    await setInputValue(client, 'input[placeholder="email@example.com"]', createQaUser().email);
    await setInputValue(client, 'input[type="password"]', 'Editor1234');
    await clickSelector(client, '.auth-form button[type="submit"]');

    await waitForBrowser(client, `!!document.querySelector('.service-dashboard') && (document.body?.innerText || '').includes('편집 E2E 페이지')`, 'dashboard page list');
    assert(apiState.loginCount === 1, `login API must run exactly once: ${apiState.loginCount}`);
    assert(apiState.loginBody?.email === createQaUser().email, `login email mismatch: ${JSON.stringify(apiState.loginBody)}`);
    assert(String(apiState.loginBody?.password || '').length >= 6, 'login password was not submitted');
    assert(apiState.projectListCount >= 1, 'dashboard project list API did not run');
    await capture(client, 'desktop-dashboard');

    const opened = await evaluate(client, `(() => {
      const card = [...document.querySelectorAll('.service-landing-card')].find((item) => (item.innerText || '').includes('편집 E2E 페이지'));
      const button = card && [...card.querySelectorAll('button')].find((item) => item.textContent.trim() === '편집');
      if (!button) return false;
      button.click();
      return true;
    })()`);
    assert(opened, 'dashboard editor button was not found');

    await waitForBrowser(client, `!!document.querySelector('.builder-shell:not(.mobile-operations-shell)') && !!document.querySelector('#editor-block-editor-hero') && !!document.querySelector('.phone-frame')`, 'desktop editor');
    await waitForBrowser(client, `(document.querySelector('.phone-frame')?.innerText || '').includes('저장 전 히어로 제목')`, 'initial editor preview');
    assert(apiState.pageLoadCount >= 1, 'selected page was not loaded from the page API');
    await waitForBrowser(client, `(() => {
      const shell = document.querySelector('.editor-properties-panel');
      return !!shell?.querySelector('.editor-workbench-close-inspector')
        && !shell.querySelector('.editor-properties-heading-copy')
        && !shell.querySelector('.style-panel')
        && document.querySelector('.edit-layout')?.dataset.inspectorOpen === 'false'
        && document.querySelector('.edit-layout')?.dataset.persistentNavigator === 'true'
        && document.querySelector('.editor-composition-panel')?.getClientRects().length > 0
        && !shell.getClientRects().length
        && document.querySelector('.phone-frame .landing-page')?.clientWidth === 390;
    })()`, 'wide editor opens the persistent widget list beside one real 390px page').catch(async (error) => {
      const actual = await evaluate(client, `(() => {
        const editor = document.querySelector('.editor-properties-panel');
        return {
          panelTitle: editor?.querySelector('.editor-properties-heading')?.textContent?.trim(),
          hasStyle: !!editor?.querySelector('.style-panel'),
          hasStart: !!editor?.querySelector('.editor-workflow-start'),
          selected: [...document.querySelectorAll('.editor-composition-panel .screen-order-v2-item[data-selected="true"]')].map(e => e.id),
          blockCount: document.querySelectorAll('.editor-composition-panel .screen-order-v2-item').length,
          selectedFixed: [...document.querySelectorAll('.fixed-composition-row[aria-pressed="true"]')].map(e=>e.id),
          phoneWidth: document.querySelector('.phone-frame .landing-page')?.clientWidth,
          inspectorText: editor?.innerText?.slice(0, 150),
          layoutSection: document.querySelector('.edit-layout')?.dataset.editorLayout,
        };
      })()`);
      throw new Error(error.message + ': ' + JSON.stringify(actual));
    });
    assert(apiState.saveCount === 0, 'first visible content auto-selection must not publish or persist content');

    // Real mobile preview quick edit must use the same draft as Inspector,
    // without silently submitting, navigating or publishing.
    const inlineTitle = '.phone-frame #block-editor-text h2.editor-inline-text-trigger';
    await waitForBrowser(client, '!!document.querySelector(' + JSON.stringify(inlineTitle) + ')', 'preview text quick-edit trigger');
    await clickSelector(client, inlineTitle);
    await waitForBrowser(client, "!!document.querySelector('#editor-block-settings-editor-text')", 'preview selected text inspector');
    // One click now enters direct editing; no undiscoverable double click.
    const inlineTextarea = '.phone-frame #block-editor-text textarea[aria-label="제목 바로 수정"]';
    await waitForBrowser(client, '!!document.querySelector(' + JSON.stringify(inlineTextarea) + ')', 'preview inline title editor');
    await waitForBrowser(client, 'document.activeElement === document.querySelector(' + JSON.stringify(inlineTextarea) + ')',
      'single click must focus the actual editable title so the next keystroke works');
    await setInputValue(client, inlineTextarea, '모바일 화면에서 직접 바꾼 제목');
    await clickSelector(client, '.phone-frame #block-editor-text .editor-inline-text-actions button:last-child');
    await waitForBrowser(client, "document.querySelector('.phone-frame #block-editor-text h2')?.textContent === '모바일 화면에서 직접 바꾼 제목'", 'preview direct edit applied');
    await waitForBrowser(client, "document.querySelector('#editor-block-settings-editor-text textarea[placeholder=\"제목을 입력하세요\"]')?.value === '모바일 화면에서 직접 바꾼 제목'", 'direct edit synchronized to Inspector');
    // Revert through the same workflow so later fixture assertions stay valid.
    await focusSelector(client, inlineTitle);
    await pressKeyboardKey(client, 'Enter');
    await waitForBrowser(client, '!!document.querySelector(' + JSON.stringify(inlineTextarea) + ')', 'preview keyboard quick-edit entry');
    await setInputValue(client, inlineTextarea, '편집기 회귀 방지');
    await clickSelector(client, '.phone-frame #block-editor-text .editor-inline-text-actions button:last-child');
    await waitForBrowser(client, "document.querySelector('.phone-frame #block-editor-text h2')?.textContent === '편집기 회귀 방지'", 'quick edit restored original title');
    await focusSelector(client, '.phone-frame #block-editor-text p.editor-inline-text-trigger');
    await pressKeyboardKey(client, 'Enter');
    const inlineBody = '.phone-frame #block-editor-text textarea[aria-label="본문 바로 수정"]';
    await waitForBrowser(client, '!!document.querySelector(' + JSON.stringify(inlineBody) + ')', 'preview inline body editor');
    await setInputValue(client, inlineBody, '취소해야 할 내용');
    await pressKeyboardKey(client, 'Escape');
    await waitForBrowser(client, "!document.querySelector('.phone-frame #block-editor-text textarea[aria-label=\"본문 바로 수정\"]')", 'preview inline Escape cancel');
    assert((await evaluate(client, "document.querySelector('.phone-frame #block-editor-text p')?.textContent || ''")).includes('페이지 선택, 블록 편집'),
      'cancel must keep the previously saved draft text');

    // Clicking the real phone image (including empty-image state) must choose
    // the exact ImageBlock and focus its existing safe upload control.
    await clickSelector(client, '.phone-frame #block-editor-image .image-placeholder');
    await waitForBrowser(client,
      "!!document.querySelector('#editor-block-settings-editor-image')",
      'preview image selects matching Inspector');
    await waitForBrowser(client,
      "!!document.querySelector('#editor-block-settings-editor-image .image-input-upload-action')",
      'preview image loads existing Inspector image uploader');
    await waitForBrowser(client,
      "document.activeElement === document.querySelector('#editor-block-settings-editor-image .image-input-upload-action')",
      'preview image focuses its existing photo replacement action');
    assert(apiState.saveCount === 0, 'preview image selection must not publish');
    // Clicking the selected photo runs the existing ImageInput picker.
    // Stub the native input click to avoid opening the OS file dialog.
    await waitForBrowser(client, "!!document.querySelector('.phone-frame #block-editor-image button.editor-preview-image-replace')", 'selected image displays replace action');
    const imagePickerStubbed = await evaluate(client, '(() => { const input = document.querySelector("#editor-block-settings-editor-image .image-input input[type=file]"); if (!input) return false; window.__previewImageFileOpenCount = 0; input.click = () => { window.__previewImageFileOpenCount += 1; }; return true; })()');
    assert(imagePickerStubbed, 'existing ImageInput file input must exist');
    await clickSelector(client, '.phone-frame #block-editor-image button.editor-preview-image-replace');
    assert(await evaluate(client, 'window.__previewImageFileOpenCount === 1'), 'photo action invokes current upload input exactly once');
    assert(apiState.saveCount === 0, 'image action must not publish before choosing a file');

    // Clicking the second fixed CTA selects the exact Inspector button;
    // neither phone nor outbound link is executed from the editor preview.
    await evaluate(client, 'window.__previewBottomWindowOpens = 0; window.__previousBottomWindowOpen = window.open; window.open = () => { window.__previewBottomWindowOpens += 1; };');
    const secondPreviewBottomButton = '.phone-frame .bottom-bar-buttons button[data-preview-bottom-index="1"]';
    await waitForBrowser(client, '!!document.querySelector(' + JSON.stringify(secondPreviewBottomButton) + ')', 'second bottom CTA is editable');
    await clickSelector(client, secondPreviewBottomButton);
    const bottomLabelInput = '#editor-block-settings-editor-bottom input[data-bottom-button-label-index="1"]';
    await waitForBrowser(client, 'document.activeElement === document.querySelector(' + JSON.stringify(bottomLabelInput) + ')', 'selected CTA opens exact button label setting');
    assert(await evaluate(client, 'window.__previewBottomWindowOpens === 0'), 'CTA must never open phone or link from editor');
    const originalBottomLabel = await evaluate(client, 'document.querySelector(' + JSON.stringify(bottomLabelInput) + ')?.value');
    await setInputValue(client, bottomLabelInput, '전화 상담 바로 연결');
    await waitForBrowser(client, 'document.querySelector(' + JSON.stringify(secondPreviewBottomButton + ' b') + ')?.textContent === "전화 상담 바로 연결"', 'edited CTA label renders in preview');
    const targetControls = '#editor-block-settings-editor-bottom .bottom-link-compact[data-bottom-button-target-index="1"]';
    await waitForBrowser(client, '!!document.querySelector(' + JSON.stringify(targetControls) + ')', 'matching CTA target controls appear');
    assert(await evaluate(client, 'document.querySelector(' + JSON.stringify(targetControls + ' .bottom-link-modes button:nth-child(3)') + ')?.getAttribute("aria-pressed") === "true"'), 'phone target must not be shown as first widget');
    await clickSelector(client, targetControls + ' .bottom-link-modes button:nth-child(2)');
    await waitForBrowser(client, 'document.querySelector(' + JSON.stringify(targetControls + ' .bottom-link-modes button:nth-child(2)') + ')?.getAttribute("aria-pressed") === "true"', 'CTA changes to URL target mode');
    await waitForBrowser(client, '!!document.querySelector(' + JSON.stringify(targetControls + ' input[aria-label="링크 URL"]') + ')', 'URL setting appears');
    await clickSelector(client, targetControls + ' .bottom-link-modes button:nth-child(3)');
    await waitForBrowser(client, 'document.querySelector(' + JSON.stringify(targetControls + ' .bottom-link-modes button:nth-child(3)') + ')?.getAttribute("aria-pressed") === "true"', 'CTA restores phone mode');
    await setInputValue(client, bottomLabelInput, originalBottomLabel);
    await waitForBrowser(client, 'document.querySelector(' + JSON.stringify(secondPreviewBottomButton + ' b') + ')?.textContent === ' + JSON.stringify(originalBottomLabel), 'CTA label restored');
    assert(await evaluate(client, 'window.__previewBottomWindowOpens === 0'), 'CTA editing never creates external window');
    await evaluate(client, 'window.open = window.__previousBottomWindowOpen; delete window.__previousBottomWindowOpen;');
    assert(apiState.saveCount === 0, 'CTA edits stay local until save');


    // Custom HTML/CSS/JS must be visible and interactive in the actual editor,
    // while the iframe cannot inherit editor credentials or submit live leads.
    await waitForBrowser(client, `!!document.querySelector('.phone-frame #block-editor-code iframe.custom-code-frame')`, 'custom code iframe in editor preview');
    await evaluate(client, `document.querySelector('.phone-frame #block-editor-code').scrollIntoView({block:'center'})`);
    await waitForBrowser(client, `parseInt(document.querySelector('.phone-frame #block-editor-code iframe').style.height, 10) > 48`, 'custom code content loaded and measured');
    // Chrome may put the opaque-origin sandbox in a separate renderer process.
    const codeTargets = await client.send('Target.getTargets');
    const codeTarget = codeTargets.targetInfos.find((target) => target.type === 'iframe' && target.url === 'about:srcdoc');
    let codeSessionId, codeContextId;
    if (codeTarget) {
      ({ sessionId: codeSessionId } = await client.send('Target.attachToTarget', { targetId: codeTarget.targetId, flatten: true }));
    } else {
      const codeFrameTree = await client.send('Page.getFrameTree');
      const findCodeFrame = (tree) => tree.frame.url === 'about:srcdoc'
        ? tree.frame : (tree.childFrames || []).map(findCodeFrame).find(Boolean);
      const codeFrame = findCodeFrame(codeFrameTree.frameTree);
      assert(codeFrame, 'custom code must create a real srcdoc frame');
      ({ executionContextId: codeContextId } = await client.send('Page.createIsolatedWorld', { frameId: codeFrame.id, worldName: 'code-preview-qa' }));
    }
    const evaluateCode = async (expression) => {
      const result = await client.send('Runtime.evaluate', { expression, ...(codeContextId ? { contextId: codeContextId } : {}), returnByValue: true, awaitPromise: true }, codeSessionId);
      assert(!result.exceptionDetails, 'custom code frame evaluation failed: ' + JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    const codeContent = await evaluateCode(`(() => ({ text: document.body.innerText, color: getComputedStyle(document.querySelector('#code-preview-qa')).backgroundColor }))()`);
    assert(codeContent.text.includes('QA code block') && codeContent.color === 'rgb(219, 234, 254)', 'editor must render stored HTML and CSS: ' + JSON.stringify(codeContent));
    await evaluateCode(`document.querySelector('#code-toggle').click()`);
    assert(await evaluateCode(`!document.querySelector('#code-details').hidden`), 'stored widget JavaScript must respond to clicks');
    await waitForBrowser(client, `parseInt(document.querySelector('.phone-frame #block-editor-code iframe').style.height, 10) >= 280`, 'custom code iframe expands after interaction');
    await capture(client, 'desktop-code-preview');
    const codeApiBefore = apiState.unexpectedApis.length;
    const codeIsolation = await evaluateCode(`(async () => {
      let parentBlocked = false, storageBlocked = false, fetchBlocked = false;
      try { void parent.document.body; } catch { parentBlocked = true; }
      try { localStorage.setItem('code-preview-qa', 'unsafe'); } catch { storageBlocked = true; }
      try { await fetch(${JSON.stringify(origin + '/api/leads')}, { method: 'POST', body: '{}' }); } catch { fetchBlocked = true; }
      return { parentBlocked, storageBlocked, fetchBlocked };
    })()`);
    assert(codeIsolation.parentBlocked && codeIsolation.storageBlocked && codeIsolation.fetchBlocked, 'custom preview must isolate editor session and reject live API writes: ' + JSON.stringify(codeIsolation));
    assert(apiState.unexpectedApis.length === codeApiBefore, 'custom preview must block requests before they reach a live API');
    const codeSandbox = await evaluate(client, `document.querySelector('.phone-frame #block-editor-code iframe').getAttribute('sandbox')`);
    assert(codeSandbox === 'allow-scripts', 'custom preview must not permit forms, popups, downloads or top navigation');
    await evaluateCode(`document.querySelector('#code-toggle').click()`);
    // F04: execute a real editor form with valid tracking IDs in the page.
    // Only fake same-origin APIs are accessible; outbound origins are blocked.
    const f04Before = await evaluate(client, `(() => {
      window.__f04ConversionCount = 0;
      window.addEventListener('inlet:form_submit', () => { window.__f04ConversionCount += 1; });
      return {
        keys: Object.keys(localStorage).filter((key) => key === 'pagero_client_id' || key.startsWith('inlet-duplicate-')).sort(),
        clientCookie: document.cookie.includes('pagero_client_id='),
        dataLayerLength: window.dataLayer?.length || 0,
      };
    })()`);
    const f04ApiBefore = apiState.unexpectedApis.length;
    const f04ExternalBefore = apiState.externalRequests.length;
    await waitForBrowser(client,
      `!!document.querySelector('.phone-frame .editor-preview #block-editor-form form')`,
      'F04 consultation form mounted in editor preview');
    await setInputValue(client, '.phone-frame #block-editor-form input[type="text"]', '미리보기 QA');
    await setInputValue(client, '.phone-frame #block-editor-form input[type="tel"]', '01098765432');
    await clickSelector(client, '.phone-frame #block-editor-form input[type="checkbox"]');
    await clickSelector(client, '.phone-frame #block-editor-form button[type="submit"]');
    await waitForBrowser(client, `!!document.querySelector('.phone-frame #block-editor-form .success')`,
      'F04 simulated consultation succeeded without a stored lead');
    const f04After = await evaluate(client, `(() => ({
      keys: Object.keys(localStorage).filter((key) => key === 'pagero_client_id' || key.startsWith('inlet-duplicate-')).sort(),
      clientCookie: document.cookie.includes('pagero_client_id='),
      dataLayerLength: window.dataLayer?.length || 0,
      conversionCount: window.__f04ConversionCount,
      injectedPixelScripts: [...document.querySelectorAll('script[src]')].map((el) => el.src).filter(
        (url) => ['googletagmanager.com', 'facebook.net/en_US/fbevents', 'wcs.naver.net', 'kas/static/kp.js'].some((token) => url.includes(token))
      ),
    }))()`);
    assert(JSON.stringify(f04After.keys) === JSON.stringify(f04Before.keys)
      && f04After.clientCookie === f04Before.clientCookie,
      'F04 preview must not write visitor identity or duplicate leads: ' + JSON.stringify({ f04Before, f04After }));
    assert(f04After.conversionCount === 0
      && f04After.dataLayerLength === f04Before.dataLayerLength
      && f04After.injectedPixelScripts.length === 0,
      'F04 editor preview must not fire conversion or install advertising scripts: ' + JSON.stringify(f04After));
    assert(apiState.unexpectedApis.length === f04ApiBefore && apiState.saveCount === 0,
      'F04 preview must not call lead, event, analytics or save endpoints: '
        + JSON.stringify(apiState.unexpectedApis.slice(f04ApiBefore)));
    assert(apiState.externalRequests.length === f04ExternalBefore,
      'F04 preview attempted outbound third-party tracking: '
        + JSON.stringify(apiState.externalRequests.slice(f04ExternalBefore)));
    await clickSelector(client, '.phone-frame #block-editor-form .success button');
    await waitForBrowser(client, `!!document.querySelector('.phone-frame #block-editor-form form')`,
      'F04 consultation preview reset without persisting');


    await checkReferenceEditor({ client, evaluate, assert, waitForBrowser, clickPointer, setInputValue, focusSelector, pressKeyboardKey, capture, setViewport, apiState });
    await checkFormDirectFlow({ client, evaluate, assert, waitForBrowser, clickPointer, setInputValue, focusSelector, pressKeyboardKey, capture, setViewport, apiState });

    // ED-R08 integrated Chrome QA: download an actual JSON backup, attempt a
    // wrong-page upload, then import the real downloaded file through Chrome's
    // file-input protocol. No publish is allowed until the user chooses it.
    await waitForBrowser(client, `!!document.querySelector('.panel-backup-action summary') && !!document.querySelector('.panel-backup-action ~ input[type="file"][accept*="json"]')`, 'backup and restore menu in authenticated editor');
    await assertEditorHeader(client, 'stage5 desktop header');
    await capture(client, 'desktop-panel-header-stage5');
    await focusSelector(client, '.panel-backup-action summary');
    await pressKeyboardKey(client, 'Enter');
    await waitForBrowser(client, `document.querySelector('.panel-backup-action')?.open === true`, 'stage5 menu keyboard open');
    await pressKeyboardKey(client, 'Escape');
    assert(await evaluate(client, `!document.querySelector('.panel-backup-action').open && document.activeElement === document.querySelector('.panel-backup-action summary')`), 'stage5 Escape must close the menu and return focus');
    await clickPointer(client, '.panel-backup-action summary');
    const stageFiveMenuReachable = await evaluate(client, `(() => {
      const button = document.querySelector('.panel-backup-dropdown button');
      const rect = button.getBoundingClientRect();
      return rect.width > 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth
        && button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    })()`);
    assert(stageFiveMenuReachable, 'stage5 menu must be pointer-reachable below the header without clipping');
    await capture(client, 'desktop-panel-menu-stage5');
    await clickPointer(client, '.panel-editor-heading h1');
    assert(await evaluate(client, `!document.querySelector('.panel-backup-action').open`), 'stage5 outside pointer must close the menu');
    await clickPointer(client, '.panel-backup-action summary');
    await clickPointer(client, '.panel-backup-dropdown button:first-child');
    let downloadedBackupName = '';
    for (let attempt = 0; attempt < 75; attempt += 1) {
      downloadedBackupName = (await readdir(backupDownloadDir)).find((file) => /^pagero-editor-e2e-backup-[0-9]{4}-[0-9]{2}-[0-9]{2}\.json$/.test(file)) || '';
      if (downloadedBackupName) break;
      await wait(100);
    }
    assert(downloadedBackupName, 'real Chrome backup file download did not complete');
    const backupFiles = await readdir(backupDownloadDir);
    const backupName = backupFiles.find((file) => /^pagero-editor-e2e-backup-[0-9]{4}-[0-9]{2}-[0-9]{2}\.json$/.test(file));
    assert(backupName, 'Chrome downloaded backup filename is missing');
    const backupPath = path.join(backupDownloadDir, backupName);
    const backupText = await readFile(backupPath, 'utf8');
    const portableBackup = JSON.parse(backupText);
    assert(portableBackup.kind === 'pagero-page-draft-backup' && portableBackup.version === 1, 'downloaded backup format must be portable JSON v1');
    assert(portableBackup.draft?.page?.id === 'editor-e2e-page', 'downloaded backup must match active page');
    assert(portableBackup.draft?.page?.blocks?.find((block) => block.id === 'editor-hero')?.s?.title === '저장 전 히어로 제목', 'download must include current unpublished editor content');
    assert(!backupText.includes('editor-e2e-session'), 'backup must never include login session material');

    const uploadFileToEditor = async (absolutePath) => {
      const documentNode = await client.send('DOM.getDocument');
      const inputNode = await client.send('DOM.querySelector', {
        nodeId: documentNode.root.nodeId,
        selector: '.panel-backup-action ~ input[type="file"][accept*="json"]',
      });
      assert(inputNode.nodeId > 0, 'backup file input must be in the authenticated header');
      await client.send('DOM.setFileInputFiles', { files: [absolutePath], nodeId: inputNode.nodeId });
    };

    const mismatchedBackup = { ...portableBackup, identity: 'wrong-account:other-page' };
    const invalidBackupPath = path.join(backupDownloadDir, 'wrong-page.json');
    await writeFile(invalidBackupPath, JSON.stringify(mismatchedBackup));
    await uploadFileToEditor(invalidBackupPath);
    await waitForBrowser(client, `(document.querySelector('.toast-notice')?.innerText || '').includes('다른 계정이나 페이지')`, 'cross-page backup import rejected');
    assert(!await evaluate(client, `!!document.querySelector('.confirm-modal[role="dialog"]')`), 'invalid backup must not open restore confirmation');
    assert(apiState.saveCount === 0, 'invalid backup must not publish');

    await clickSelector(client, '#editor-block-editor-hero .screen-order-v2-head');
    const backupHeroInput = '#editor-block-settings-editor-hero textarea[placeholder="핵심 제목을 입력하세요"]';
    await waitForBrowser(client, `!!document.querySelector(${JSON.stringify(backupHeroInput)})`, 'hero editor before backup restore');
    await setInputValue(client, backupHeroInput, 'ED-R08 복원 전 임시 수정');
    await waitForBrowser(client, `(document.querySelector('.phone-frame')?.innerText || '').includes('ED-R08 복원 전 임시 수정')`, 'live edit before backup restore');
    await uploadFileToEditor(backupPath);
    await waitForBrowser(client, `(document.querySelector('.confirm-modal[role="dialog"]')?.innerText || '').includes('편집본 파일 복원')`, 'backup restore confirmation');
    await clickSelector(client, '.confirm-modal .confirm-primary');
    await waitForBrowser(client, `(document.querySelector('.phone-frame')?.innerText || '').includes('저장 전 히어로 제목') && !(document.querySelector('.phone-frame')?.innerText || '').includes('ED-R08 복원 전 임시 수정')`, 'downloaded file restored original hero');
    assert(apiState.saveCount === 0, 'manual file restore must not auto-publish');
    const restoredUnsavedGuard = await evaluate(client, `(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    })()`);
    assert(restoredUnsavedGuard, 'manual backup restore must mark the page as unpublished');
    const stageFiveBackGuard = await evaluate(client, `(() => {
      const originalConfirm = window.confirm;
      let message = '';
      window.confirm = (text) => { message = String(text); return false; };
      try { document.querySelector('.panel-dashboard-button').click(); }
      finally { window.confirm = originalConfirm; }
      return { message, stays: !!document.querySelector('.editor-panel-header') };
    })()`);
    assert(stageFiveBackGuard.message.includes('변경사항') && stageFiveBackGuard.message.includes('대시보드') && stageFiveBackGuard.stays
      && apiState.saveCount === 0, 'stage5 back action must preserve the unpublished-work guard: ' + JSON.stringify(stageFiveBackGuard));
    await capture(client, 'editor-backup-restore-success');


    // The editor preview should contain the phone itself, without the redundant
    // canvas URL header or the inquiry/publish control strip above it.
    const previewManagementUi = await evaluate(client, `(() => ({
      canvasHeading: !!document.querySelector('.preview-top'),
      conversionCockpit: !!document.querySelector('.conversion-cockpit'),
      publishChecklist: !!document.querySelector('.publish-checklist'),
      frame: !!document.querySelector('.phone-frame'),
    }))()`);
    assert(
      previewManagementUi.frame
        && !previewManagementUi.canvasHeading
        && !previewManagementUi.conversionCockpit
        && !previewManagementUi.publishChecklist,
      `editor preview must not render the removed management toolbar: ${JSON.stringify(previewManagementUi)}`,
    );

    // D04: one fixed 390px preview, with no width picker or duplicate output.
    await waitForBrowser(client, `Math.round(document.querySelector('.preview-workspace .phone-frame > .landing-page')?.getBoundingClientRect().width || 0) === 390`, 'D04 actual content width 390');
    const d04FixedWidth = await evaluate(client, `(() => ({
      labels: document.querySelectorAll('.preview-width-value').length,
      bars: document.querySelectorAll('.preview-stage-toolbar,.preview-selection-toolbar').length,
      options: document.querySelectorAll('.preview-width-option, .preview-width-measured').length,
      actual: Math.round(document.querySelector('.preview-workspace .phone-frame > .landing-page').getBoundingClientRect().width),
      frame: Math.round(document.querySelector('.preview-workspace .phone-frame').getBoundingClientRect().width),
    }))()`);
    assert(d04FixedWidth.labels === 0 && d04FixedWidth.bars === 0
      && d04FixedWidth.options === 0 && d04FixedWidth.actual === 390 && d04FixedWidth.frame >= 392,
      'D04 editor must retain one 390px page without obsolete measurement or selection toolbars: ' + JSON.stringify(d04FixedWidth));
    assert(apiState.saveCount === 0, 'D04 preview setup must never publish a page');

    await showBlockList(client);
    await waitForBrowser(client, "document.querySelector('.editor-page-more')?.open === true", 'wide global settings are visible');
    const editorNavigation = await evaluate(client, `(() => {
      const menu = document.querySelector('.editor-page-more');
      const entry = menu?.querySelector('summary');
      const items = [...(menu?.querySelectorAll('.editor-page-settings-button') || [])];
      return { count: items.length,
        inComposition: !!entry?.closest('.editor-composition-panel'),
        redundantTabs: document.querySelectorAll('.edit-section-tabs').length,
        collapsed: menu?.open === false,
        label: entry?.textContent.trim(),
        height: entry?.getBoundingClientRect().height,
        hiddenByDefault: items.every(item => !item.getClientRects().length),
        actions: items.map(item => item.textContent.trim()) };
    })()`);
    assert(editorNavigation.count === 2 && editorNavigation.inComposition
      && editorNavigation.redundantTabs === 0 && !editorNavigation.collapsed
      && editorNavigation.label.includes('페이지 전체 설정')
      && !editorNavigation.hiddenByDefault
      && editorNavigation.actions[0].includes('전체 디자인')
      && editorNavigation.actions[1].includes('페이지 설정'),
      'global settings must be visible in the persistent navigator footer: ' + JSON.stringify(editorNavigation));

    assert(await evaluate(client, `[...document.querySelectorAll('.workspace-editor-nav-inline [role="tab"]')].length >= 4 && [...document.querySelectorAll('.workspace-editor-nav-inline [role="tab"]')].every(tab => tab.getBoundingClientRect().width > 0)`), 'desktop edit, inbox, stats and settings must be directly visible in the header');
    // Inbox remains accessible through the top workspace menu,
    // and keyboard focus must recover after the workspace transition.
    await focusSelector(client, '#workspace-tab-inbox');
    const inboxTransitionFocused = await evaluate(client, `(() => {
      const button = document.querySelector('#workspace-tab-inbox');
      if (!button) return false;
      button.focus();
      return document.activeElement === button;
    })()`);
    assert(inboxTransitionFocused, 'inbox workspace tab was not focusable');
    await clickSelector(client, '#workspace-tab-inbox');
    await waitForBrowser(client, `document.querySelector('#workspace-tab-inbox')?.getAttribute('aria-selected') === 'true'`, 'inbox workspace transition');
    await waitForBrowser(client, `document.activeElement?.id === 'workspace-tab-inbox'`, 'focus recovery after inbox transition');

    await focusSelector(client, '#workspace-tab-edit');
    await clickSelector(client, '#workspace-tab-edit');
    await waitForBrowser(client, `document.querySelector('#workspace-tab-edit')?.getAttribute('aria-selected') === 'true'`, 'return to edit workspace');
    assert(await evaluate(client, `document.activeElement === (document.querySelector('.workspace-editor-nav-inline #workspace-tab-edit') || document.querySelector('.workspace-editor-nav > summary'))`), 'returning to edit must restore focus to its visible workspace tab or narrow menu trigger');

    // Fixed regions are folded on entry to keep the beginner list short.
    // The user can open them explicitly; their existing eye/selection actions
    // must remain fully accessible once the group is opened.
    await showBlockList(client);
    await evaluate(client, `[...document.querySelectorAll('.editor-fixed-group-toggle[aria-expanded="false"]')].forEach(button => button.click())`);
    await waitForBrowser(client,
      '[...document.querySelectorAll(".screen-order-fixed-blocks .fixed-block-head")].every(row => row.getBoundingClientRect().height >= 44)',
      'optional fixed block groups expand into readable action rows');
    const fixedEyeSelector = '#editor-block-editor-topnav .screen-order-v2-visibility-button';
    const fixedRows = await evaluate(client, `(() => {
      const rows = [...document.querySelectorAll('.screen-order-fixed-blocks .fixed-composition-row')];
      return rows.map((row) => {
        const head = row.querySelector('.fixed-block-head');
        const select = row.querySelector('.fixed-composition-select');
        const label = select?.querySelector('strong');
        const style = label && getComputedStyle(label);
        const eye = row.querySelector('.screen-order-v2-visibility-button');
        return {
          id: row.id,
          selected: row.dataset.selected,
          fixed: row.dataset.fixedPosition,
          draggable: !!row.querySelector('[draggable="true"]'),
          headHeight: head?.getBoundingClientRect().height,
          name: label?.textContent,
          labelOverflow: style?.textOverflow,
          labelWhiteSpace: style?.whiteSpace,
          selectionIsButton: select?.tagName,
          visibleIsSwitch: eye?.getAttribute('role'),
        };
      });
    })()`);
    assert(fixedRows.length === 3
      && fixedRows.every((row) => row.fixed === 'true' && !row.draggable
        && row.headHeight >= 44 && row.labelOverflow === 'ellipsis'
        && row.labelWhiteSpace === 'normal' && row.selectionIsButton === 'BUTTON'
        && row.visibleIsSwitch === 'switch'),
      'fixed list entries must show plain readable rows without false drag affordances: ' + JSON.stringify(fixedRows));
    const fixedEyeChecked = await evaluate(client, `document.querySelector(${JSON.stringify(fixedEyeSelector)})?.getAttribute('aria-checked')`);
    await focusSelector(client, fixedEyeSelector);
    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(fixedEyeSelector)})?.getAttribute('aria-checked') !== ${JSON.stringify(fixedEyeChecked)}`, 'fixed eye visibility changes by keyboard');
    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(fixedEyeSelector)})?.getAttribute('aria-checked') === ${JSON.stringify(fixedEyeChecked)}`, 'fixed eye visibility restores by keyboard');
    assert(apiState.saveCount === 0, 'fixed visibility must not auto-publish');

    await capture(client, 'desktop-editor-before');

    // P9-1: real keyboard-only operation for editor rows and overflow dropdown.
    const heroTitleSelector = '#editor-block-editor-hero .screen-order-v2-title-wrap';
    const heroActionSelector = '#editor-block-editor-hero .screen-order-v2-action';
    const formActionSelector = '#editor-block-editor-form .screen-order-v2-action';

    await showBlockList(client);
    const dragKeyboardState = await evaluate(client, `(() => {
      const drag = document.querySelector('#editor-block-editor-hero .screen-order-v2-drag');
      return drag ? { tabIndex: drag.tabIndex, role: drag.getAttribute('role'), ariaHidden: drag.getAttribute('aria-hidden') } : null;
    })()`);
    assert(dragKeyboardState, 'hero drag handle was not found for keyboard audit');
    assert(dragKeyboardState.tabIndex < 0, `pointer-only drag handle must not create a dead Tab stop: ${JSON.stringify(dragKeyboardState)}`);
    assert(!dragKeyboardState.role, `pointer-only drag handle must not expose a non-operable button role: ${JSON.stringify(dragKeyboardState)}`);

    await focusSelector(client, heroTitleSelector);
    await pressKeyboardKey(client, 'Enter');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(heroTitleSelector)})?.getAttribute('aria-pressed') === 'true'`, 'hero row Enter activation');
    await waitForBrowser(client, `!!document.querySelector('#editor-block-settings-editor-hero[data-block-settings-id="editor-hero"]')`, 'focused hero settings from Enter');
    await waitForBrowser(client, `!!document.querySelector('#block-editor-hero.preview-selected-block')`, 'selected hero canvas outline');
    const canvasSelectionStyle = await evaluate(client, `(() => {
      const block = document.querySelector('#block-editor-hero.preview-selected-block');
      const style = getComputedStyle(block);
      return { outline: style.outlineWidth, shadow: style.boxShadow,
        badge: getComputedStyle(block, '::after').display };
    })()`);
    assert(canvasSelectionStyle.outline === '2px'
      && (canvasSelectionStyle.shadow === 'none' || canvasSelectionStyle.shadow.includes('rgba(128, 145, 168, 0.08)'))
      && canvasSelectionStyle.badge === 'none',
      'mobile block selection must use a clear 2px outline without a covering badge: ' + JSON.stringify(canvasSelectionStyle));


    await focusSelector(client, heroActionSelector);
    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client, `!!document.querySelector('.screen-order-v2-menu [role="switch"][aria-checked="true"]')`,
      'hero visibility switch opens in actions menu');
    await clickSelector(client, '.screen-order-v2-menu [role="switch"]');
    await waitForBrowser(client, `document.querySelector('#editor-block-editor-hero')?.classList.contains('is-hidden')`,
      'hero visibility disabled through existing actions menu');
    await focusSelector(client, heroActionSelector);
    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client, `!!document.querySelector('.screen-order-v2-menu [role="switch"][aria-checked="false"]')`,
      'hero hidden state exposed in menu');
    await clickSelector(client, '.screen-order-v2-menu [role="switch"]');
    await waitForBrowser(client, `!document.querySelector('#editor-block-editor-hero')?.classList.contains('is-hidden')`,
      'hero visibility restored through existing actions menu');

    // ScreenOrderRowActions deliberately returns focus to the previous menu
    // trigger on the next animation frame. Wait for that focus recovery before
    // moving to a second block's keyboard action, otherwise the test may
    // accidentally press Enter on the old hero trigger.
    await wait(160);
    await focusSelector(client, formActionSelector);
    await waitForBrowser(client,
      `document.activeElement === document.querySelector(${JSON.stringify(formActionSelector)})`,
      'form action trigger receives keyboard focus after hero menu closes');
    await pressKeyboardKey(client, 'Enter');
    await waitForBrowser(client, `!!document.querySelector('.screen-order-v2-menu')`, 'form action dropdown from Enter');
    await waitForBrowser(client, `document.activeElement?.matches?.('.screen-order-v2-menu button:not(:disabled)')`, 'dropdown first keyboard action focus');
    const firstMenuActionText = await evaluate(client, 'document.activeElement?.textContent?.trim() || ""');
    await pressKeyboardKey(client, 'Tab');
    assert(await evaluate(client, `document.activeElement?.closest?.('.screen-order-v2-menu') !== null`), 'Tab must move within the open block action dropdown');
    assert((await evaluate(client, 'document.activeElement?.textContent?.trim() || ""')) !== firstMenuActionText, 'Tab must advance to the next dropdown action');
    await pressKeyboardKey(client, 'Tab', { shift: true });
    assert((await evaluate(client, 'document.activeElement?.textContent?.trim() || ""')) === firstMenuActionText, 'Shift+Tab must return to the previous dropdown action');
    await pressKeyboardKey(client, 'Escape');
    await waitForBrowser(client, `!document.querySelector('.screen-order-v2-menu')`, 'dropdown Escape close');
    assert(await evaluate(client, `document.activeElement === document.querySelector(${JSON.stringify(formActionSelector)})`), 'Escape must return dropdown focus to its trigger');

    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client, `!!document.querySelector('.screen-order-v2-menu')`, 'form action dropdown from Space');
    await waitForBrowser(client, `document.activeElement?.matches?.('.screen-order-v2-menu button:not(:disabled)')`, 'Space-opened dropdown action focus');
    await pressKeyboardKey(client, 'Escape');
    await waitForBrowser(client, `!document.querySelector('.screen-order-v2-menu')`, 'Space-opened dropdown Escape close');

    const heroEditorSelector = '.screen-order-v2-settings textarea[placeholder="핵심 제목을 입력하세요"]';
    // Even if the hero stays selected, its editor is no longer visible while
    // the block list task is open. Explicitly reopen the same original editor.
    await openBlockSettings(client, 'editor-hero');
    await waitForBrowser(client, `!!document.querySelector(${JSON.stringify(heroEditorSelector)})`, 'focused hero settings textarea');
    await waitForBrowser(client, `!!document.querySelector('#editor-block-settings-editor-hero[data-block-settings-id="editor-hero"]')`, 'hero settings render separately from the list');
    const heroDirectFlow = await evaluate(client, `(() => {
      const hero = document.querySelector('#editor-block-settings-editor-hero');
      const imageInput = hero?.querySelector('.hero-image-section .image-input');
      const imageDetails = hero?.querySelector('.hero-image-adjustments');
      const styleDetails = hero?.querySelector('.hero-editor-design-controls');
      return {
        heroTabs: hero?.querySelectorAll('.editor-tabs-v2-list').length || 0,
        title: !!hero?.querySelector('textarea[placeholder="핵심 제목을 입력하세요"]'),
        description: !!hero?.querySelector('textarea[placeholder="설명 문구를 입력하세요"]'),
        image: !!imageInput,
        imageDetailsOpen: imageDetails?.open,
        styleDetailsOpen: !!styleDetails?.getClientRects().length,
        imageOptionsHidden: !imageDetails?.querySelector('.hero-image-controls')?.getClientRects().length,
        styleOptionsHidden: !styleDetails?.getClientRects().length,
      };
    })()`);
    assert(heroDirectFlow.heroTabs === 1 && heroDirectFlow.title && heroDirectFlow.description
      && heroDirectFlow.image && heroDirectFlow.imageDetailsOpen === false
      && heroDirectFlow.styleDetailsOpen === false
      && heroDirectFlow.imageOptionsHidden && heroDirectFlow.styleOptionsHidden,
      'hero must expose text and image in one direct flow with advanced controls collapsed: ' + JSON.stringify(heroDirectFlow));
    qaStep('stage4 shared fields and choice keyboard behavior');
    const stageFourField = await evaluate(client, `(() => {
      const field = document.querySelector(${JSON.stringify(heroEditorSelector)});
      const style = getComputedStyle(field);
      return { radius: style.borderRadius, size: style.fontSize, minHeight: style.minHeight };
    })()`);
    assert(parseInt(stageFourField.radius, 10) >= 7 && parseInt(stageFourField.radius, 10) <= 9 && parseInt(stageFourField.size, 10) >= 17,
      'stage4 common text fields must use the shared readable input style: ' + JSON.stringify(stageFourField));
    await clickSelector(client, '#editor-block-settings-editor-hero [data-editor-tab-id=design]');
    const stageFourChoice = '#editor-block-settings-editor-hero .editor-segmented-v2[aria-label="정렬"]';
    await waitForBrowser(client, `!!document.querySelector(${JSON.stringify(stageFourChoice)})`, 'stage4 named alignment control');
    assert(await evaluate(client, `document.querySelector(${JSON.stringify(stageFourChoice + ' button:nth-child(2)')})?.getAttribute('aria-pressed') === 'false'`), 'stage4 must select a previously unselected alignment');
    await focusSelector(client, `${stageFourChoice} button:nth-child(2)`);
    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(stageFourChoice + ' button:nth-child(2)')})?.getAttribute('aria-pressed') === 'true'`, 'stage4 choice keyboard selection');
    const stageFourChoiceStyle = await evaluate(client, `(() => {
      const group = document.querySelector(${JSON.stringify(stageFourChoice)});
      const button = group.querySelector('[aria-pressed="true"]');
      const style = getComputedStyle(button);
      return { focused: document.activeElement === button, active: { tag: document.activeElement?.tagName, className: document.activeElement?.className, label: document.activeElement?.getAttribute('aria-label') }, border: getComputedStyle(group.querySelector('.editor-segmented-v2-options')).borderTopWidth, background: style.backgroundColor,
        outline: style.outlineStyle, outlineWidth: style.outlineWidth,
        overflow: button.scrollWidth > button.clientWidth + 2 };
    })()`);
    assert(stageFourChoiceStyle.border === '1px' && stageFourChoiceStyle.background === 'rgb(232, 244, 239)'
      && stageFourChoiceStyle.focused && stageFourChoiceStyle.outline === 'solid' && stageFourChoiceStyle.outlineWidth === '2px'
      && !stageFourChoiceStyle.overflow,
      'stage4 choices must have one rail, visible selection and keyboard focus: ' + JSON.stringify(stageFourChoiceStyle));
    await capture(client, 'desktop-shared-choices-stage4');
    // Owner-reported regression: three hero choices must not become a 2+1 grid.
    for (const width of [900, 1280]) {
      await setViewport(client, width, 900, false);
      const heroChoiceRails = await evaluate(client, `(() => {
        const inspector = document.querySelector('#editor-block-settings-editor-hero')
          ?.closest('.editor-inspector-panel');
        const design = inspector?.querySelector('.hero-editor-design-controls');
        const header = inspector?.querySelector('.screen-order-v2-settings-header');
        const scroller = inspector?.closest('.editor-properties-content, .editor-composition-content');
        if (!scroller || !design || !header || !design.getClientRects().length) return [];
        scroller.scrollTop += design.getBoundingClientRect().top - scroller.getBoundingClientRect().top - header.offsetHeight - 12;
        return [...design.querySelectorAll('.editor-segmented-v2')].map(group => {
          const buttons = [...group.querySelectorAll('button')];
          const boxes = buttons.map(button => button.getBoundingClientRect());
          const label = group.querySelector('.editor-control-v2-copy').getBoundingClientRect();
          const rail = group.querySelector('.editor-segmented-v2-options').getBoundingClientRect();
          return { label:group.getAttribute('aria-label'), visible:rail.height >= 36, count:buttons.length,
            rowSpread:Math.max(...boxes.map(box=>box.top))-Math.min(...boxes.map(box=>box.top)),
            labelHeight:label.height, labelCenterOffset:Math.abs((label.top+label.height/2)-(rail.top+rail.height/2)),
            overflow:buttons.some(button=>button.scrollWidth > button.clientWidth + 2) };
        });
      })()`);
      assert(heroChoiceRails.length === 3 && heroChoiceRails.every(rail => rail.visible && rail.count === 3 && rail.rowSpread <= 1 && rail.labelHeight <= 24 && rail.labelCenterOffset <= 45 && !rail.overflow),
        'hero alignment/title/body options must each stay on one readable row at ' + width + 'px: ' + JSON.stringify(heroChoiceRails));
      await capture(client, 'desktop-hero-design-single-row-' + width);
    }
    await clickSelector(client, `${stageFourChoice} button:first-child`);
    await clickSelector(client, '#editor-block-settings-editor-hero [data-editor-tab-id=content]');
    await clickSelector(client, '#editor-block-settings-editor-hero .hero-image-adjustments > summary');
    const stageFourRange = await evaluate(client, `(() => {
      const range = document.querySelector('#editor-block-settings-editor-hero input[type="range"]');
      const style = getComputedStyle(range);
      return { padding: style.paddingLeft, border: style.borderTopWidth, width: range.getBoundingClientRect().width };
    })()`);
    assert(stageFourRange.padding === '0px' && stageFourRange.border === '0px' && stageFourRange.width > 100,
      'stage4 range must retain its native slider geometry: ' + JSON.stringify(stageFourRange));
    qaStep('stage6 hero image controls');
    const stageSixHero = '#editor-block-settings-editor-hero';
    const heroHeightNumber = `${stageSixHero} input[aria-label="이미지 높이 (px)"]`;
    // Numeric text is buffered until blur or Enter so multi-digit edits keep
    // their focus even if the editor remounts after model changes.
    const setCommittedNumber = async (selector, value) => {
      await setInputValue(client, selector, value);
      await focusSelector(client, selector);
      await pressKeyboardKey(client, 'Enter');
    };
    const heroFilterNumber = `${stageSixHero} input[aria-label="필터 진하기 (%)"]`;
    const heroPlacement = `${stageSixHero} .editor-segmented-v2[aria-label="이미지 배치"]`;
    await setCommittedNumber(heroHeightNumber, '360');
    await waitForBrowser(client, `document.querySelector('.phone-frame #block-editor-hero')?.style.getPropertyValue('--hero-image-height') === '360px'`, 'stage6 height numeric preview');
    await focusSelector(client, heroHeightNumber);
    await setCommittedNumber(heroHeightNumber, '');
    await focusSelector(client, `${heroPlacement} button:first-child`);
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(heroHeightNumber)})?.value === '360'`, 'stage6 empty height restores its value');
    await focusSelector(client, heroHeightNumber);
    await setCommittedNumber(heroHeightNumber, '999');
    await focusSelector(client, `${heroPlacement} button:first-child`);
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(heroHeightNumber)})?.value === '720'`, 'stage6 height upper bound');
    await setCommittedNumber(heroHeightNumber, '360');
    // A separate slider gesture must start outside the existing 350ms history group.
    await wait(400);
    await setInputValue(client, `${stageSixHero} .hero-image-range input[type="range"]`, '420');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(heroHeightNumber)})?.value === '420'`, 'stage6 slider updates the number');
    await clickSelector(client, '.panel-history-btn[aria-label="실행 취소"]');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(heroHeightNumber)})?.value === '360'`, 'stage6 number follows undo');
    await clickSelector(client, '.panel-history-btn[aria-label="다시 실행"]');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(heroHeightNumber)})?.value === '420'`, 'stage6 number follows redo');
    await setCommittedNumber(heroHeightNumber, '360');
    await clickSelector(client, `${heroPlacement} button:nth-child(3)`);
    await waitForBrowser(client, `!!document.querySelector('.phone-frame #block-editor-hero.hero-full .hero-full-content')`, 'stage6 full image with text');
    const heroTextSwitch = `${stageSixHero} [role="switch"][aria-label="글자 표시"]`;
    await clickSelector(client, heroTextSwitch);
    await waitForBrowser(client, `!document.querySelector('.phone-frame #block-editor-hero .hero-full-content') && !document.querySelector(${JSON.stringify(heroFilterNumber)})`, 'stage6 text off hides text and its filter controls');
    assert(await evaluate(client, `document.querySelector(${JSON.stringify(heroEditorSelector)})?.value === '저장 전 히어로 제목'`), 'stage6 hiding preview text must preserve the continuously visible editor title');
    await clickSelector(client, heroTextSwitch);
    await waitForBrowser(client, `!!document.querySelector('.phone-frame #block-editor-hero .hero-full-content') && !!document.querySelector(${JSON.stringify(heroFilterNumber)})`, 'stage6 text on restores content');
    await setCommittedNumber(heroFilterNumber, '25');
    const heroFilterSwitch = `${stageSixHero} [role="switch"][aria-label="사진 필터"]`;
    await clickSelector(client, heroFilterSwitch);
    await waitForBrowser(client, `!document.querySelector('.phone-frame #block-editor-hero .hero-full-media > i') && !document.querySelector(${JSON.stringify(heroFilterNumber)})`, 'stage6 filter off');
    await clickSelector(client, heroFilterSwitch);
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(heroFilterNumber)})?.value === '25' && !!document.querySelector('.phone-frame #block-editor-hero .hero-full-media > i')`, 'stage6 filter strength survives off and on');
    await capture(client, 'desktop-hero-full-stage6');
    await clickSelector(client, `${heroPlacement} button:nth-child(2)`);
    await waitForBrowser(client, `!!document.querySelector('.phone-frame #block-editor-hero.hero-background') && !document.querySelector(${JSON.stringify(heroHeightNumber)})`, 'stage6 background mode shows relevant controls');
    await showBlockList(client);
    await clickSelector(client, '#editor-block-editor-hero .screen-order-v2-head');
    await waitForBrowser(client, `!!document.querySelector('#editor-block-settings-editor-hero')`, 'stage6 hero after reselection');
    await clickSelector(client, `${stageSixHero} .hero-image-adjustments > summary`);
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(heroPlacement + ' button:nth-child(2)')})?.getAttribute('aria-pressed') === 'true' && document.querySelector(${JSON.stringify(heroFilterNumber)})?.value === '25'`, 'stage6 stored background mode must not appear as top');
    assert(apiState.saveCount === 0, 'stage6 image editing must not publish');
    await capture(client, 'desktop-hero-background-stage6');
    assert(await evaluate(client, `document.querySelector(${JSON.stringify(heroEditorSelector)})?.value === '저장 전 히어로 제목'`), 'content must stay available alongside background-image settings');
    // The list and actual selected editor have separate native scroll regions.
    const independentScroll = await evaluate(client, `(() => {
      const settings = document.querySelector('#editor-block-settings-editor-hero');
      const properties = document.querySelector('.editor-properties-content');
      const list = document.querySelector('.editor-composition-content');
      const composition = document.querySelector('.editor-composition-panel');
      const workPanel = document.querySelector('.work-panel');
      const content = settings?.querySelector('.block-editor-v2');
      const order = list?.querySelector('.screen-order-v2-list-view');
      if (!settings || !properties || !list || !composition || !content || !order) return null;
      const before = [content.style.minHeight, order.style.minHeight, list.scrollTop, properties.scrollTop];
      let result;
      try {
        content.style.minHeight = '1600px';
        order.style.minHeight = '1500px';
        list.scrollTop = 320;
        const listPosition = list.scrollTop;
        properties.scrollTop = 300;
        const footer = composition.querySelector('.editor-composition-footer')?.getBoundingClientRect();
        result = {
          propertyRegion: properties.getAttribute('role'),
          propertyLabel: properties.getAttribute('aria-label'),
          listRegion: list.getAttribute('role'),
          listLabel: list.getAttribute('aria-label'),
          listOverflow: getComputedStyle(list).overflowY,
          propertiesOverflow: getComputedStyle(properties).overflowY,
          settingsOverflow: getComputedStyle(settings).overflowY,
          outerOverflow: getComputedStyle(workPanel).overflowY,
          listScroll: list.scrollTop, propertiesScroll: properties.scrollTop,
          listHidden: composition.getClientRects().length === 0,
          isolated: list.scrollTop === listPosition,
          singleEditor: document.querySelectorAll('#editor-block-settings-editor-hero').length === 1,
          inInspector: properties.contains(settings),
          footerPinned: Math.abs(footer.bottom - composition.getBoundingClientRect().bottom) <= 2,
          outerScroll: workPanel.scrollTop,
        };
      } finally {
        content.style.minHeight = before[0];
        order.style.minHeight = before[1];
        list.scrollTop = before[2];
        properties.scrollTop = before[3];
      }
      return result;
    })()`);
    assert(independentScroll?.propertyRegion === 'region'
      && independentScroll.propertyLabel?.includes('선택 항목 편집')
      && independentScroll.listRegion === 'region'
      && independentScroll.listLabel?.includes('블록 순서')
      && independentScroll.listOverflow === 'auto'
      && independentScroll.propertiesOverflow === 'auto'
      && independentScroll.settingsOverflow === 'visible'
      && independentScroll.outerOverflow === 'hidden'
      && !independentScroll.listHidden && independentScroll.propertiesScroll > 0
      && independentScroll.isolated && independentScroll.singleEditor
      && independentScroll.inInspector && independentScroll.footerPinned && independentScroll.outerScroll === 0,
      'selected task and visible list must scroll independently without nested widget scrollers: ' + JSON.stringify(independentScroll));

    // D02: the anchor moves to a native, collapsed advanced disclosure; the
    // existing anchorId must remain editable and drive the live preview anchor.
    const heroAdvanced = '#editor-block-settings-editor-hero .block-editor-advanced-settings';
    const heroAnchorInput = `${heroAdvanced} .block-editor-anchor-value input`;
    const initialAdvancedState = await evaluate(client, `(() => {
      const details = document.querySelector(${JSON.stringify(heroAdvanced)});
      const editor = details?.closest('.block-editor-v2-content');
      const input = details?.querySelector('.block-editor-anchor-value input');
      return details && input ? {
        open: details.open,
        last: editor?.lastElementChild === details,
        visibleBeforeOpening: input.getClientRects().length > 0,
        original: input.value,
        summary: details.querySelector('summary')?.textContent.trim(),
      } : null;
    })()`);
    assert(initialAdvancedState?.open === false
      && initialAdvancedState.last && !initialAdvancedState.visibleBeforeOpening
      && initialAdvancedState.original === 'editor-hero'
      && initialAdvancedState.summary?.includes('고급 설정'),
      `D02 anchor should start hidden after primary editor fields: ${JSON.stringify(initialAdvancedState)}`);
    await clickSelector(client, `${heroAdvanced} > summary`);
    await waitForBrowser(client,
      `document.querySelector(${JSON.stringify(heroAdvanced)})?.open === true`,
      'D02 advanced anchor disclosure opens');
    assert(await evaluate(client,
      `document.querySelector(${JSON.stringify(heroAnchorInput)})?.getClientRects().length > 0`),
      'D02 expanded anchor input must be visible and reachable');
    await setInputValue(client, heroAnchorInput, 'editor-hero-d02');
    await waitForBrowser(client,
      `document.querySelector(${JSON.stringify(heroAnchorInput)})?.value === 'editor-hero-d02' && !!document.querySelector('.phone-frame #editor-hero-d02')`,
      'D02 anchor update reaches preview landing DOM');
    await setInputValue(client, heroAnchorInput, 'editor-hero');
    await waitForBrowser(client,
      `document.querySelector(${JSON.stringify(heroAnchorInput)})?.value === 'editor-hero' && !!document.querySelector('.phone-frame #editor-hero')`,
      'D02 original anchor restored without changing save behavior');
    await clickSelector(client, `${heroAdvanced} > summary`);
    assert(await evaluate(client,
      `document.querySelector(${JSON.stringify(heroAdvanced)})?.open === false`),
      'D02 advanced anchor must close without dropping its value');
    // Pinned top navigation uses the same separate editor as normal widgets.
    await showBlockList(client);
    const listScrollBeforeSwitch = await evaluate(client, `(() => {
      const scroller = document.querySelector('.editor-composition-content');
      const list = scroller?.querySelector('.screen-order-v2-list');
      const row = list?.querySelector('.screen-order-v2-slot');
      const properties = document.querySelector('.editor-properties-content');
      if (!list || !row || !properties) return null;
      const clones = [];
      const previousPropertiesScroll = properties.scrollTop;
      try {
        for (let index = 0; index < 18; index++) {
          const clone = row.cloneNode(true);
          clone.dataset.qaDeepBlock = String(index);
          clone.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
          list.appendChild(clone);
          clones.push(clone);
        }
        scroller.scrollTop = 240;
        return {
          scroll: scroller.scrollTop,
          settingsStayed: properties.scrollTop === previousPropertiesScroll,
          listOverflow: getComputedStyle(scroller).overflowY,
        };
      } finally {
        clones.forEach(clone => clone.remove());
        scroller.scrollTop = 0;
      }
    })()`);
    assert(listScrollBeforeSwitch?.scroll > 100 && listScrollBeforeSwitch.settingsStayed
      && listScrollBeforeSwitch.listOverflow === 'auto',
      'a 25-block navigator must scroll without moving its independent settings: '
        + JSON.stringify(listScrollBeforeSwitch));
    await evaluate(client, "document.querySelector('[data-fixed-group=top] .editor-fixed-group-toggle[aria-expanded=false]')?.click()");
    await clickSelector(client, '.topnav-fixed-card .fixed-composition-select');
    await waitForBrowser(client,
      `!!document.querySelector('#editor-block-settings-editor-topnav .block-editor-advanced-settings')
        && document.querySelector('#editor-block-editor-topnav')?.dataset.selected === 'true'
        && document.querySelector('#editor-block-editor-hero')?.dataset.selected === 'false'`,
      'fixed top navigation selects its existing separate editor');
    const fixedSelection = await evaluate(client, `(() => {
      const selected = document.querySelector('#editor-block-editor-topnav');
      const body = document.querySelector('#editor-block-settings-editor-topnav');
      return {
        selectPressed: selected?.querySelector('.fixed-composition-select')?.getAttribute('aria-pressed'),
        duplicateEditButton: !!selected?.querySelector('.fixed-open-button'),
        rowEditors: document.querySelectorAll('.screen-order-fixed-blocks .fixed-block-editor').length,
        insideInspector: !!body?.closest('.editor-properties-content'),
        onlyOne: document.querySelectorAll('#editor-block-settings-editor-topnav').length === 1,
        inspectorVisible: getComputedStyle(document.querySelector('.editor-properties-panel')).display !== 'none',
        editorVisible: !!body?.getClientRects().length,
        inspectorTitle: body?.closest('.screen-order-v2-settings-view')
          ?.querySelector('.screen-order-v2-settings-title h2')?.textContent,
      };
    })()`);
    assert(fixedSelection.selectPressed === 'true' && !fixedSelection.duplicateEditButton
      && fixedSelection.rowEditors === 0 && fixedSelection.insideInspector
      && fixedSelection.onlyOne && fixedSelection.inspectorVisible
      && fixedSelection.editorVisible && fixedSelection.inspectorTitle === '상단 메뉴',
      'pinned top navigation must use one independent inspector without duplicates: '
        + JSON.stringify(fixedSelection));
    const fixedAdvancedState = await evaluate(client, `(() => {
      const details = document.querySelector('#editor-block-settings-editor-topnav .block-editor-advanced-settings');
      const root = details?.closest('.block-editor-v2-content');
      const input = details?.querySelector('.block-editor-anchor-value input');
      return details && input ? {
        open: details.open,
        last: root?.lastElementChild === details,
        hidden: input.getClientRects().length === 0,
      } : null;
    })()`);
    assert(fixedAdvancedState && !fixedAdvancedState.open
      && fixedAdvancedState.last && fixedAdvancedState.hidden,
      `D02 fixed editor anchor must be hidden after its content: ${JSON.stringify(fixedAdvancedState)}`);
    // D08 top navigation: logo and menu names are editable at the same time,
    // while appearance stays collapsed until intentionally requested.
    await waitForBrowser(client,
      `!!document.querySelector('#editor-block-settings-editor-topnav .topnav-editor-flow')`,
      'D08 top navigation direct editor lazy-loaded');
    const topnavDirectState = await evaluate(client, `(() => {
      const panel = document.querySelector('#editor-block-settings-editor-topnav');
      const flow = panel?.querySelector('.topnav-editor-flow');
      const design = flow?.querySelector('.topnav-editor-design');
      const toggle = design?.querySelector('.editor-toggle-row-v2 [role="switch"]');
      return {
        direct: !!flow,
        duplicateTabs: panel?.querySelectorAll('.editor-tabs-v2-list').length,
        logoText: flow?.querySelector('.topnav-editor-logo .editor-field-v2 input')?.value,
        menuRows: flow?.querySelectorAll('.topnav-editor-menus .topnav-menu-card').length,
        menuTitle: flow?.querySelector('.topnav-editor-menus > h3')?.textContent,
        designClosed: design?.open === false,
        designHidden: toggle?.getClientRects().length === 0,
      };
    })()`);
    assert(topnavDirectState.direct && topnavDirectState.duplicateTabs === 0
      && topnavDirectState.logoText === 'QA' && topnavDirectState.menuRows === 2
      && topnavDirectState.menuTitle === '메뉴' && topnavDirectState.designClosed
      && topnavDirectState.designHidden,
      'D08 top navigation must show logo/menu directly and hide design until requested: ' + JSON.stringify(topnavDirectState));
    await clickSelector(client, '#editor-block-settings-editor-topnav .topnav-menu-card:first-child > summary');
    await waitForBrowser(client,
      `document.querySelector('#editor-block-settings-editor-topnav .topnav-menu-card:first-child')?.open === true`,
      'D08 first navigation menu expands in the direct flow');
    const topnavFirstMenuName = '#editor-block-settings-editor-topnav .topnav-menu-card:first-child .editor-field-v2-control input';
    await setInputValue(client, topnavFirstMenuName, '서비스 소개');
    await waitForBrowser(client,
      `document.querySelector('.phone-frame #block-editor-topnav .top-menu-label')?.textContent === '서비스 소개'`,
      'D08 menu name live preview updates without entering another tab');
    await setInputValue(client, topnavFirstMenuName, '소개');
    await waitForBrowser(client,
      `document.querySelector('.phone-frame #block-editor-topnav .top-menu-label')?.textContent === '소개'`,
      'D08 existing menu name restores in preview');
    await clickSelector(client, '#editor-block-settings-editor-topnav .topnav-menu-card:first-child > summary');
    await waitForBrowser(client,
      `document.querySelector('#editor-block-settings-editor-topnav .topnav-menu-card:first-child')?.open === false`,
      'D08 menu disclosure closes without losing the selected top navigation');
    await clickSelector(client, '#editor-block-settings-editor-topnav .topnav-editor-design > summary');
    await waitForBrowser(client,
      `document.querySelector('#editor-block-settings-editor-topnav .topnav-editor-design')?.open === true`,
      'D08 optional top navigation design options expand');
    const stageFourToggle = '#editor-block-settings-editor-topnav .editor-toggle-row-v2 [role="switch"]';
    await waitForBrowser(client, `!!document.querySelector(${JSON.stringify(stageFourToggle)})`, 'stage4 fixed-block switch');
    const stageFourToggleBefore = await evaluate(client, `(() => {
      const toggle = document.querySelector(${JSON.stringify(stageFourToggle)});
      const row = toggle.closest('.editor-toggle-row-v2');
      return { checked: toggle.getAttribute('aria-checked'), height: toggle.getBoundingClientRect().height,
        border: getComputedStyle(row).borderTopWidth, padding: getComputedStyle(row).paddingTop };
    })()`);
    assert(stageFourToggleBefore.height === 44 && stageFourToggleBefore.border === '0px'
      && stageFourToggleBefore.padding === '0px',
      'stage4 switch must have a 44px target without an outer card: ' + JSON.stringify(stageFourToggleBefore));
    await focusSelector(client, stageFourToggle);
    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(stageFourToggle)})?.getAttribute('aria-checked') !== ${JSON.stringify(stageFourToggleBefore.checked)}`, 'stage4 switch toggles by keyboard');
    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(stageFourToggle)})?.getAttribute('aria-checked') === ${JSON.stringify(stageFourToggleBefore.checked)}`, 'stage4 switch original value restored');
    await capture(client, 'desktop-shared-toggle-stage4');
    assert(apiState.saveCount === 0, 'stage4 shared controls must not publish');

    // D09: bottom CTA buttons open directly without the former buttons/timer/style tabs.
    await clickSelector(client, '.bottom-cta-card .fixed-composition-select');
    await waitForBrowser(client,
      `!!document.querySelector('#editor-block-settings-editor-bottom .bottom-bar-editor-flow')`,
      'D09 bottom CTA direct editor lazy-loaded');
    const bottomDirect = await evaluate(client, `(() => {
      const p = document.querySelector('#editor-block-settings-editor-bottom');
      const flow = p?.querySelector('.bottom-bar-editor-flow');
      const first = flow?.querySelector('.editor-list-item-v2:first-child');
      const field = first?.querySelector('input[placeholder="버튼 1"]');
      const timer = flow?.querySelector('.bottom-bar-editor-timer');
      const design = flow?.querySelector('.bottom-bar-editor-design');
      const timerSwitch = timer?.querySelector('[role="switch"]');
      const colorControl = design?.querySelector('.editor-toggle-row-v2 [role="switch"]');
      return {
        tabs: p?.querySelectorAll('.editor-tabs-v2-list').length,
        buttons: flow?.querySelectorAll('.editor-list-item-v2').length,
        firstOpen: first?.querySelector('.editor-list-item-v2-trigger')?.getAttribute('aria-expanded'),
        name: field?.value,
        nameVisible: (field?.getClientRects().length || 0) > 0,
        timerClosed: timer?.open === false,
        timerHidden: timerSwitch?.getClientRects().length === 0,
        designClosed: design?.open === false,
        designHidden: colorControl?.getClientRects().length === 0,
      };
    })()`);
    assert(bottomDirect.tabs === 0 && bottomDirect.buttons === 2
      && bottomDirect.firstOpen === 'true' && bottomDirect.name === '상담'
      && bottomDirect.nameVisible && bottomDirect.timerClosed && bottomDirect.timerHidden
      && bottomDirect.designClosed && bottomDirect.designHidden,
      'D09 first bottom button must be directly editable while timer and style are collapsed: ' + JSON.stringify(bottomDirect));
    const bottomFirstName = '#editor-block-settings-editor-bottom input[placeholder="버튼 1"]';
    await setInputValue(client, bottomFirstName, '상담 바로가기');
    await waitForBrowser(client,
      `document.querySelector('.phone-frame .bottom-bar-buttons button:first-child b')?.textContent === '상담 바로가기'`,
      'D09 bottom CTA text edits update live mobile preview');
    await setInputValue(client, bottomFirstName, '상담');
    await waitForBrowser(client,
      `document.querySelector('.phone-frame .bottom-bar-buttons button:first-child b')?.textContent === '상담'`,
      'D09 bottom CTA original text restored');
    await clickSelector(client, '#editor-block-settings-editor-bottom .bottom-bar-editor-timer > summary');
    await waitForBrowser(client,
      `document.querySelector('#editor-block-settings-editor-bottom .bottom-bar-editor-timer')?.open === true`,
      'D09 bottom timer options expandable');
    const bottomTimerSwitch = '#editor-block-settings-editor-bottom .bottom-bar-editor-timer [role="switch"]';
    const originalTimer = await evaluate(client,
      `document.querySelector(${JSON.stringify(bottomTimerSwitch)})?.getAttribute('aria-checked')`);
    await focusSelector(client, bottomTimerSwitch);
    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client,
      `document.querySelector(${JSON.stringify(bottomTimerSwitch)})?.getAttribute('aria-checked') !== ${JSON.stringify(originalTimer)}`,
      'D09 timer switch remains keyboard accessible');
    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client,
      `document.querySelector(${JSON.stringify(bottomTimerSwitch)})?.getAttribute('aria-checked') === ${JSON.stringify(originalTimer)}`,
      'D09 timer switch restored');
    await clickSelector(client, '#editor-block-settings-editor-bottom .bottom-bar-editor-design > summary');
    await waitForBrowser(client,
      `document.querySelector('#editor-block-settings-editor-bottom .bottom-bar-editor-design')?.open === true
        && !!document.querySelector('#editor-block-settings-editor-bottom .bottom-bar-editor-design [role="switch"]')`,
      'D09 design controls accessible without tabs');
    assert(apiState.saveCount === 0, 'D09 bottom CTA edits must not auto-publish');
    await capture(client, 'desktop-bottom-cta-direct-stage9');
    await clickSelector(client, '#editor-block-editor-hero .screen-order-v2-head');
    await waitForBrowser(client, `!document.querySelector('#editor-block-settings-editor-topnav .block-editor-advanced-settings')`,
      'D02 fixed navigation settings closed after inspection');
    if (!(await evaluate(client, `!!document.querySelector(${JSON.stringify(heroEditorSelector)})`))) {
      await clickSelector(client, '#editor-block-editor-hero .screen-order-v2-head');
    }
    await waitForBrowser(client, `!!document.querySelector(${JSON.stringify(heroEditorSelector)})`,
      'hero settings available after fixed anchor check');


    assert(!(await evaluate(client, `document.body.innerText.includes('선택한 블록 설정')`)), 'redundant selected block settings heading must stay removed');
    await capture(client, 'desktop-editor-settings');
    await setInputValue(client, heroEditorSelector, updatedHeroTitle);
    await waitForBrowser(client, `(document.querySelector('.phone-frame')?.innerText || '').includes(${JSON.stringify(updatedHeroTitle)})`, 'live hero preview');
    await wait(250);
    assert(apiState.saveCount === 0, 'editing must not submit a server save before the save button is pressed');

    // D03: live title edits update row context without saving or changing ids.
    const heroRowIdentity = await evaluate(client, `(() => {
      const row = document.querySelector('#editor-block-editor-hero .screen-order-v2-title-wrap');
      return row ? {
        name: row.querySelector('.screen-order-v2-identity-copy strong')?.textContent,
        detail: row.querySelector('.screen-order-v2-identity-detail')?.textContent,
        accessibleName: row.getAttribute('aria-label'),
      } : null;
    })()`);
    assert(heroRowIdentity?.name === updatedHeroTitle
      && heroRowIdentity.detail?.startsWith('히어로 · ')
      && heroRowIdentity.accessibleName.includes(updatedHeroTitle),
      `D03 hero row should identify its live title: ${JSON.stringify(heroRowIdentity)}`);

    const stageTwoSettings = await evaluate(client, `(() => {
      const settings = document.querySelector('#editor-block-settings-editor-hero');
      const list = document.querySelector('.screen-order-v2-list-view');
      const properties = document.querySelector('.editor-properties-panel');
      const heading = settings?.closest('.screen-order-v2-settings-view')?.querySelector('.screen-order-v2-settings-title h2');
      return {
        listVisible: !!list?.getClientRects().length,
        inInspector: !!settings?.closest('.editor-properties-content'),
        activeEditors: document.querySelectorAll('#editor-block-settings-editor-hero').length,
        rowEditors: document.querySelectorAll('.screen-order-v2-slot .block-editor-v2').length,
        title: heading?.textContent, headingVisible: !!heading?.getClientRects().length,
        panelWidth: settings?.getBoundingClientRect().width,
        inspectorWidth: properties?.getBoundingClientRect().width,
        inspectorVisible: getComputedStyle(properties).display !== 'none',
        fixedVisible: !!document.querySelector('.screen-order-fixed-blocks')?.getClientRects().length,
        helperCopyRemoved: !document.querySelector('.edit-workflow-hint'),
      };
    })()`);
    assert(stageTwoSettings.listVisible && stageTwoSettings.inInspector
      && stageTwoSettings.activeEditors === 1 && stageTwoSettings.rowEditors === 0
      && stageTwoSettings.title === updatedHeroTitle && stageTwoSettings.headingVisible
      && stageTwoSettings.panelWidth > 0 && stageTwoSettings.panelWidth <= stageTwoSettings.inspectorWidth
      && stageTwoSettings.inspectorVisible && stageTwoSettings.fixedVisible
      && stageTwoSettings.helperCopyRemoved,
      'selected hero must edit in one separate settings pane without duplicating list controls: '
        + JSON.stringify(stageTwoSettings));
    const orderBeforeBack = await normalBlockOrder(client);
    await clickSelector(client, '.editor-workbench-close-inspector');
    await showBlockList(client);
    await focusSelector(client, '#editor-block-editor-hero .screen-order-v2-title-wrap');
    assert(await evaluate(client, `!document.querySelector('#editor-block-settings-editor-hero') && document.querySelector('.editor-composition-panel').getClientRects().length > 0`), 'closing selected settings preserves the visible list and block order');
    assert(JSON.stringify(await normalBlockOrder(client)) === JSON.stringify(orderBeforeBack), 'settings navigation must preserve block order');

    const stageOneList = await evaluate(client, `(() => {
      const card = getComputedStyle(document.querySelector('.screen-order-v2-card'));
      const list = getComputedStyle(document.querySelector('.screen-order-v2-list'));
      const item = document.querySelector('#editor-block-editor-hero');
      const row = getComputedStyle(item);
      const head = item.querySelector('.screen-order-v2-head').getBoundingClientRect();
      const title = item.querySelector('.screen-order-v2-identity-copy strong').getBoundingClientRect();
      const action = item.querySelector('.screen-order-v2-action').getBoundingClientRect();
      return {
        outerBorder: card.borderTopWidth, outerPadding: card.paddingTop,
        gap: list.rowGap, rowBorder: row.borderTopWidth, rowRadius: row.borderRadius,
        height: head.height,
        titleHeight: title.height,
        titleFitsRow: title.top >= head.top - 1 && title.bottom <= head.bottom + 1,
        actionFitsRow: action.top >= head.top - 1 && action.bottom <= head.bottom + 1,
        titleWhiteSpace: getComputedStyle(item.querySelector('.screen-order-v2-identity-copy strong')).whiteSpace,
        chevrons: document.querySelectorAll('.screen-order-v2-chevron').length,
        directVisibility: !!item.querySelector('.screen-order-v2-visibility-button[role="switch"]')?.getClientRects().length,
        visibilityWidth: item.querySelector('.screen-order-v2-visibility-button').getBoundingClientRect().width,
        visibilityHeight: item.querySelector('.screen-order-v2-visibility-button').getBoundingClientRect().height,
        actionCount: item.querySelectorAll('.screen-order-v2-action').length,
        actions: !!item.querySelector('.screen-order-v2-action'),
        paneWidth: document.querySelector('.work-panel').getBoundingClientRect().width,
        panelWidth: document.querySelector('.work-panel').getBoundingClientRect().width,
        layoutWidth: document.querySelector('.edit-layout').getBoundingClientRect().width,
        rowWidth: item.getBoundingClientRect().width,
      };
    })()`);
    assert(stageOneList.outerBorder === '0px' && stageOneList.outerPadding === '0px'
      && stageOneList.gap === '0px' && stageOneList.rowBorder === '1px'
      && stageOneList.rowRadius === '8px' && stageOneList.height >= 54 && stageOneList.height <= 82
      && stageOneList.titleFitsRow && stageOneList.actionFitsRow && stageOneList.titleHeight > 0
      && stageOneList.titleWhiteSpace === 'normal'
      && stageOneList.chevrons === 0 && stageOneList.directVisibility && stageOneList.visibilityWidth >= 36 && stageOneList.visibilityHeight >= 40
      && stageOneList.actionCount === 1 && stageOneList.actions,
      'navigator rows must fit a two-line Korean title and retain a reachable actions menu: ' + JSON.stringify(stageOneList));
    assert(stageOneList.panelWidth <= stageOneList.paneWidth + 1
      && stageOneList.layoutWidth <= stageOneList.panelWidth + 1,
      'editor controls must fit inside the desktop sidebar rather than being clipped: ' + JSON.stringify(stageOneList));
    await clickSelector(client, '.fixed-add-dock .add-toggle');
    await waitForBrowser(client, `!!document.querySelector('.add-panel')`, 'add picker before preview selection');
    const addCatalogScroll = await evaluate(client, `(() => {
      const dialog = document.querySelector('.editor-gallery-dialog[role="dialog"][aria-modal="true"]');
      const catalog = dialog?.querySelector('.add-panel');
      const workspace = document.querySelector('.work-panel');
      if (!dialog || !catalog || !workspace) return null;
      return {
        dialogWidth: dialog.getBoundingClientRect().width,
        dialogBottom: dialog.getBoundingClientRect().bottom,
        viewportHeight: innerHeight,
        workOverflowY: getComputedStyle(workspace).overflowY,
        quickCards: dialog.querySelectorAll('.editor-gallery-quick').length,
        namedCards: [...dialog.querySelectorAll('.editor-gallery-quick')].filter(card => card.querySelector('.editor-gallery-quick-title')?.getClientRects().length && card.textContent.trim() === card.querySelector('.editor-gallery-quick-title').textContent.trim()).length,
        insideModal: !!catalog.closest('[aria-modal="true"]'),
      };
    })()`);
    assert(addCatalogScroll?.dialogWidth >= 440 && addCatalogScroll.dialogWidth <= 500
      && addCatalogScroll.quickCards >= 8 && addCatalogScroll.namedCards === addCatalogScroll.quickCards
      && addCatalogScroll.workOverflowY === 'hidden'
      && addCatalogScroll.dialogBottom <= addCatalogScroll.viewportHeight
      && addCatalogScroll.insideModal,
      'block gallery must use a compact accessible portal without scrolling the editor: ' + JSON.stringify(addCatalogScroll));
    await pressKeyboardKey(client, 'Escape');
    await waitForBrowser(client, `!document.querySelector('.editor-gallery-dialog')`,
      'close gallery before selecting a canvas block');
    await clickPointer(client, '.phone-frame #block-editor-hero');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(heroEditorSelector)})?.value === ${JSON.stringify(updatedHeroTitle)}`, 'preview click opens focused settings with the existing content');
    await clickPointer(client, '.phone-frame #block-editor-hero');
    assert(await evaluate(client, `!!document.querySelector('#editor-block-settings-editor-hero')`), 'reselecting the same preview block must keep its settings open');
    await openBlockSettings(client, 'editor-hero');
    assert(!await evaluate(client, `!!document.querySelector('.editor-gallery-dialog')`), 'canvas selection must leave the dismissed gallery closed');
    await openBlockSettings(client, 'editor-hero');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(heroEditorSelector)})?.value === ${JSON.stringify(updatedHeroTitle)}`, 'content survives returning to list and reopening settings');
    await clickSelector(client, '.editor-page-settings-button');
    await waitForBrowser(client, `!!document.querySelector('.editor-page-options-stack .style-panel')`, 'page options after block selection');
    await clickPointer(client, '.phone-frame #block-editor-hero');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(heroEditorSelector)})?.value === ${JSON.stringify(updatedHeroTitle)}`, 'preview reselects the previous block after page options');
    assert(apiState.saveCount === 0, 'settings navigation must not publish the page');

    // Duplicate a real text block through the UI and verify the two rows get
    // different ordinal identities, then undo to avoid affecting later QA.
    await clickSelector(client, '#editor-block-editor-text .screen-order-v2-head');
    await waitForBrowser(client, `!!document.querySelector('#editor-block-settings-editor-text .text-editor-flow')`, 'text settings load directly without tabs');
    // Content-first: the optional design disclosure can remember a prior open
    // state, but it must be reachable before inspecting spacing controls.
    const textDesignSummary = '#editor-block-settings-editor-text [data-editor-tab-id=design]';
    const textContentTab = '#editor-block-settings-editor-text [data-editor-tab-id=content]';
    if (!(await evaluate(client,
      `document.querySelector('#editor-block-settings-editor-text [data-editor-tab-id=design]')?.getAttribute('aria-selected') === 'true'`))) {
      await clickSelector(client, textDesignSummary);
      await waitForBrowser(client,
        `document.querySelector('#editor-block-settings-editor-text [data-editor-tab-id=design]')?.getAttribute('aria-selected') === 'true'`,
        'optional text design disclosure opens from the selected inspector');
    }
    const textFlow = await evaluate(client, `(() => {
      const panel = document.querySelector('#editor-block-settings-editor-text');
      return { tabs: panel.querySelectorAll('[role="tablist"]').length,
        textareas: [...panel.querySelectorAll('textarea')].filter((el) => el.getClientRects().length > 0).length,
        spacingInputs: panel.querySelectorAll('.widget-spacing-controls input[type="number"]').length,
        spacingRanges: panel.querySelectorAll('.widget-spacing-controls input[type="range"]').length,
        spacingPresets: panel.querySelectorAll('.widget-spacing-controls .editor-number-presets').length,
        designOpen: panel.querySelector('[data-editor-tab-id=design]').getAttribute('aria-selected') === 'true' };
    })()`);
    assert(textFlow.tabs === 1 && textFlow.textareas === 0 && textFlow.spacingInputs === 2
      && textFlow.spacingRanges === 0 && textFlow.spacingPresets === 0 && textFlow.designOpen,
      'text settings must open content and exact spacing directly without duplicate controls: ' + JSON.stringify(textFlow));
    const innerSpacing = '#editor-block-settings-editor-text input[aria-label="내용 안쪽 (px)"]';
    const outerSpacing = '#editor-block-settings-editor-text input[aria-label="블록 사이 (px)"]';
    await focusSelector(client, innerSpacing);
    await setInputValue(client, innerSpacing, '0');
    await waitForBrowser(client,
      `document.querySelector('#editor-block-settings-editor-text [data-editor-tab-id=design]')?.getAttribute('aria-selected') === 'true'`,
      'text styling remains expanded after changing its inner spacing');
    await focusSelector(client, outerSpacing);
    await setInputValue(client, outerSpacing, '16');
    await pressKeyboardKey(client, 'Enter');
    await waitForBrowser(client, `(() => { const style = getComputedStyle(document.querySelector('.phone-frame #block-editor-text')); return style.paddingTop === '0px' && style.marginTop === '16px'; })()`, 'exact zero padding and numeric outer spacing render without publishing').catch(async (error) => {
      const actual = await evaluate(client, `(() => { const style = getComputedStyle(document.querySelector('.phone-frame #block-editor-text')); return { padding: style.paddingTop, margin: style.marginTop, paddingValue: style.getPropertyValue('--widget-padding'), marginValue: style.getPropertyValue('--widget-margin') }; })()`);
      throw new Error(error.message + ': ' + JSON.stringify(actual));
    });
    await capture(client, 'desktop-common-settings-spacing');
    const textValues = await evaluate(client, `[...document.querySelectorAll('#editor-block-settings-editor-text textarea')].map((el) => el.value)`);
    await focusSelector(client, textContentTab);
    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client, `document.querySelector('#editor-block-settings-editor-text [data-editor-tab-id=content]')?.getAttribute('aria-selected') === 'true'`, 'text content tab opens with keyboard');
    assert(await evaluate(client, `[...document.querySelectorAll('#editor-block-settings-editor-text textarea')].every((el, index) => el.getClientRects().length > 0 && el.value === ${JSON.stringify(textValues)}[index])`), 'content tab restores title and body values');
    await focusSelector(client, textDesignSummary);
    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client, `document.querySelector('#editor-block-settings-editor-text [data-editor-tab-id=design]')?.getAttribute('aria-selected') === 'true'`, 'text design opens with keyboard');
    assert(await evaluate(client, `[...document.querySelectorAll('#editor-block-settings-editor-text textarea')].every((el, index) => el.getClientRects().length === 0 && el.value === ${JSON.stringify(textValues)}[index])`),
      'design tab must preserve mounted title and body inputs while hiding them');
    await clickSelector(client, '#editor-block-settings-editor-text .editor-segmented-v2[aria-label="형태"] button:nth-child(3)');
    await waitForBrowser(client, `document.querySelector('.phone-frame #block-editor-text')?.dataset.textLayout === 'notice'`, 'text design edits still update page preview');
    await capture(client, 'desktop-text-design-expanded');
    await clickSelector(client, '#editor-block-settings-editor-text .editor-segmented-v2[aria-label="형태"] button:nth-child(2)');
    await focusSelector(client, textContentTab);
    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client, `document.querySelector('#editor-block-settings-editor-text [data-editor-tab-id=content]')?.getAttribute('aria-selected') === 'true'`, 'text design closes without replacing content');
    // The compact inspector hides secondary spacing while closed. Reopen it
    // before the numeric range and blur scenarios instead of focusing hidden fields.
    await focusSelector(client, textDesignSummary);
    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client,
      `document.querySelector('#editor-block-settings-editor-text [data-editor-tab-id=design]')?.getAttribute('aria-selected') === 'true'`,
      'text spacing remains reachable after explicitly reopening design');

    await focusSelector(client, outerSpacing);
    await setInputValue(client, outerSpacing, '999');
    await focusSelector(client, innerSpacing);
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(outerSpacing)})?.value === '48'`, 'out-of-range spacing clamps on blur');
    await focusSelector(client, outerSpacing);
    await setInputValue(client, outerSpacing, '');
    await focusSelector(client, innerSpacing);
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(outerSpacing)})?.value === '48'`, 'empty number input keeps the previous spacing');
    await focusSelector(client, innerSpacing);
    await setInputValue(client, innerSpacing, '22');
    await pressKeyboardKey(client, 'Enter');
    await focusSelector(client, outerSpacing);
    await setInputValue(client, outerSpacing, '24');
    await pressKeyboardKey(client, 'Enter');
    assert(apiState.saveCount === 0, 'number and spacing changes must not publish');
    await clickSelector(client, textContentTab);
    await clickSelector(client, '#editor-block-editor-text .screen-order-v2-action');
    await waitForBrowser(client, `!!document.querySelector('.screen-order-v2-menu')`, 'D03 text duplicate menu');
    await clickButtonByText(client, '.screen-order-v2-menu', '복제');
    await waitForBrowser(client,
      `document.querySelectorAll('.screen-order-v2-list .screen-order-v2-item[data-block-type="text"]').length === 2`,
      'D03 two identical text types after duplication');
    const repeatedText = await evaluate(client, `(() => [...document.querySelectorAll(
      '.screen-order-v2-list .screen-order-v2-item[data-block-type="text"]'
    )].map((row) => ({
      id: row.id,
      label: row.querySelector('.screen-order-v2-identity-copy strong')?.textContent,
      detail: row.querySelector('.screen-order-v2-identity-detail')?.textContent,
      accessibleName: row.querySelector('.screen-order-v2-title-wrap')?.getAttribute('aria-label'),
    })))()`);
    assert(repeatedText.length === 2 && repeatedText[0].id !== repeatedText[1].id
      && repeatedText.every((row, index) => row.label === '편집기 회귀 방지'
        && row.detail?.startsWith(`텍스트 ${index + 1}`)
        && row.accessibleName?.includes(row.label) && row.accessibleName?.includes(row.detail)),
      `D03 content-first duplicate rows must retain distinct type numbering and accessible names: ${JSON.stringify(repeatedText)}`);
    await clickSelector(client, '.panel-history-btn[aria-label="실행 취소"]');
    await waitForBrowser(client, `(() => {
      const rows = document.querySelectorAll('.screen-order-v2-list .screen-order-v2-item[data-block-type="text"]');
      return rows.length === 1 && rows[0].querySelector('.screen-order-v2-identity-copy strong')?.textContent === '편집기 회귀 방지'
        && rows[0].querySelector('.screen-order-v2-identity-detail')?.textContent?.startsWith('텍스트');
    })()`, 'D03 undo duplicate restores singleton label');
    assert(apiState.saveCount === 0, 'D03 row identities must not trigger server saves');

    // E2E-02 / E2E-03: the block-add dock is intentionally simple: open it and add a block directly.
    await clickSelector(client, '#editor-block-editor-text .screen-order-v2-head');
    await waitForBrowser(client, "!!document.querySelector('#editor-block-settings-editor-text')", 'selected text before insertion');
    const initialNormalBlockCount = await normalBlockCount(client);
    const normalOrderBeforeAdd = await normalBlockOrder(client);
    await clickSelector(client, '.add-toggle');
    await waitForBrowser(client, `!!document.querySelector('.editor-gallery-dialog .widget-group-grid')`, 'visual block gallery'); 
    assert(await evaluate(client, "document.querySelector('.editor-gallery-dialog-head p')?.textContent === '선택한 블록 다음에 추가합니다.'"),
      'gallery must announce insertion immediately below selected content');

    assert(!(await evaluate(client, `!!document.querySelector('.section-add-modes')`)), 'block add panel must not expose recommendation/industry mode tabs');
    assert(await evaluate(client, `!!document.querySelector('.editor-gallery-dialog input[aria-label="추가할 블록 검색"]')`),
      'the new gallery offers content-first block search');
    assert(!(await evaluate(client, `!!document.querySelector('.section-pattern-card')`)), 'block add panel must not expose recommended section cards');
    await setInputValue(client, '.editor-gallery-search input', '사진');
    await waitForBrowser(client, `!document.querySelector('.editor-block-gallery-all')?.hidden && [...document.querySelectorAll('.widget-group button')].some(button => button.textContent.includes('이미지'))`, 'photo alias finds the real image widget');
    await setInputValue(client, '.editor-gallery-search input', '');
    await waitForBrowser(client, `!document.querySelector('.editor-block-gallery-featured')?.hidden`, 'clearing search returns quick catalog');
    await clickSelector(client, '.editor-gallery-show-all');
    await waitForBrowser(client,
      `document.querySelector('.editor-block-gallery-all')?.hidden === false`,
      'full block catalog becomes visible only after explicit request');
    await clickButtonByText(client, '.add-panel', '구분선');
    await waitForBrowser(client, `document.querySelectorAll('.screen-order-v2-list .screen-order-v2-item').length === ${initialNormalBlockCount + 1}`, 'added divider row');
    const addedDividerId = (await normalBlockOrder(client)).find((id) => !normalOrderBeforeAdd.includes(id));
    assert(addedDividerId, 'added divider block id was not resolved');
    const selectedInsertionOrder = await normalBlockOrder(client);
    assert(selectedInsertionOrder.indexOf(addedDividerId) === selectedInsertionOrder.indexOf('editor-block-editor-text') + 1,
      'new divider must be immediately below selected text in navigator order: ' + JSON.stringify(selectedInsertionOrder));

    assert(apiState.saveCount === 0, 'adding a block must remain local before publish');

    await clickSelector(client, '.panel-history-btn[aria-label="실행 취소"]');
    await waitForBrowser(client, `document.querySelectorAll('.screen-order-v2-list .screen-order-v2-item').length === ${initialNormalBlockCount}`, 'undo block add');
    await clickSelector(client, '.panel-history-btn[aria-label="다시 실행"]');
    await waitForBrowser(client, `document.querySelectorAll('.screen-order-v2-list .screen-order-v2-item').length === ${initialNormalBlockCount + 1}`, 'redo block add');

    // ED-UX spacing: the divider exposes direct numeric properties, not a tab,
    // three sliders, or per-property preset strips.
    const addedDividerBlockId = addedDividerId.replace(/^editor-block-/, '');
    await openBlockSettings(client, addedDividerBlockId);
    const dividerSettingsRoot = `#editor-block-settings-${addedDividerBlockId}`;
    await waitForBrowser(client, `!!document.querySelector(${JSON.stringify(dividerSettingsRoot + ' .layout-editor-direct-flow')})`, 'direct divider editor lazy-loaded');
    const directDivider = await evaluate(client, `(() => {
      const editor = document.querySelector(${JSON.stringify(dividerSettingsRoot)});
      const flow = editor?.querySelector('.layout-editor-direct-flow');
      return {
        direct: !!flow,
        tabs: editor?.querySelectorAll('.editor-tabs-v2-list').length ?? -1,
        numbers: flow?.querySelectorAll('input[type="number"]').length ?? -1,
        sliders: flow?.querySelectorAll('input[type="range"]').length ?? -1,
        presets: flow?.querySelectorAll('.editor-number-presets').length ?? -1,
        spacing: !!flow?.querySelector('input[aria-label="위아래 간격 (px)"]'),
      };
    })()`);
    assert(directDivider.direct && directDivider.tabs === 0
      && directDivider.numbers === 3 && directDivider.sliders === 0
      && directDivider.presets === 0 && directDivider.spacing,
      'divider editor must provide three direct numbers and no redundant navigation: ' + JSON.stringify(directDivider));
    const dividerSpacing = `${dividerSettingsRoot} input[aria-label="위아래 간격 (px)"]`;
    const dividerLength = `${dividerSettingsRoot} input[aria-label="길이 (%)"]`;
    const initialDividerSpacing = await evaluate(client, `document.querySelector(${JSON.stringify(dividerSpacing)})?.value`);
    const initialDividerWidth = await evaluate(client, `document.querySelector(${JSON.stringify(dividerLength)})?.value`);
    await setInputValue(client, dividerSpacing, '16');
    await focusSelector(client, dividerSpacing);
    await pressKeyboardKey(client, 'Enter');
    await waitForBrowser(client, `getComputedStyle(document.querySelector('.phone-frame #block-' + ${JSON.stringify(addedDividerBlockId)})).marginTop === '16px'
      && getComputedStyle(document.querySelector('.phone-frame #block-' + ${JSON.stringify(addedDividerBlockId)})).marginBottom === '16px'`,
      'divider single spacing input updates both visible preview margins');
    await setInputValue(client, dividerSpacing, String(initialDividerSpacing));
    await focusSelector(client, dividerSpacing);
    await pressKeyboardKey(client, 'Enter');
    await setInputValue(client, dividerLength, '60');
    await focusSelector(client, dividerLength);
    await pressKeyboardKey(client, 'Enter');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(dividerSettingsRoot)})?.querySelector('[aria-label="정렬"]') !== null
      && getComputedStyle(document.querySelector('.phone-frame #block-' + ${JSON.stringify(addedDividerBlockId)} + ' > div')).width !== '0px'`,
      'divider narrow line exposes alignment while remaining visible');
    await setInputValue(client, dividerLength, String(initialDividerWidth));
    await focusSelector(client, dividerLength);
    await pressKeyboardKey(client, 'Enter');
    assert(apiState.saveCount === 0, 'direct divider numeric edits must remain unpublished');

    // E2E-04: visibility toggle must update the preview without publishing.
    const textEye = '#editor-block-editor-text .screen-order-v2-visibility-button';
    await focusSelector(client, textEye);
    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client, `document.querySelector('#editor-block-editor-text')?.classList.contains('is-hidden')`,
      'text visibility off');
    await waitForBrowser(client, `document.querySelector('#editor-block-editor-text .screen-order-v2-visibility-button')?.getAttribute('aria-checked') === 'false' && !document.querySelector('#editor-block-editor-text .screen-order-v2-hidden-badge')`, 'direct eye switch announces hidden state without a redundant badge');
    await waitForBrowser(client, `!(document.querySelector('.phone-frame')?.innerText || '').includes('편집기 회귀 방지')`, 'hidden text removed from preview');

    // E2E-03: move the form above the text row through the real overflow menu.
    const orderBeforeMove = await normalBlockOrder(client);
    await clickRowMenuAction(client, 'editor-form', '위로 이동');
    // A newly inserted divider is immediately below the selected text.
    // Move the form past the divider and the text, preserving real one-step
    // keyboard/menu move semantics instead of assuming it was appended last.
    await clickRowMenuAction(client, 'editor-form', '위로 이동');
    await waitForBrowser(client, `(() => {
      const ids = [...document.querySelectorAll('.screen-order-v2-list .screen-order-v2-item')].map((item) => item.id);
      return ids.indexOf('editor-block-editor-form') < ids.indexOf('editor-block-editor-text');
    })()`, 'form moved above text');
    const orderAfterMove = await normalBlockOrder(client);
    assert(JSON.stringify(orderAfterMove) !== JSON.stringify(orderBeforeMove), 'block order did not change');

    // E2E-06: use real Chrome mouse input to drag the newly added divider to the first drop-zone.
    const dragOrderBefore = await normalBlockOrder(client);
    await dragPointer(
      client,
      `#${addedDividerId} .screen-order-v2-drag`,
      '.screen-order-v2-list .screen-order-v2-slot:first-child .screen-order-v2-drop-zone',
    );
    await waitForBrowser(client, `(() => {
      const ids = [...document.querySelectorAll('.screen-order-v2-list .screen-order-v2-item')].map((item) => item.id);
      return ids[0] === ${JSON.stringify(addedDividerId)};
    })()`, 'pointer drag moved divider to first position');
    const dragOrderAfter = await normalBlockOrder(client);
    assert(JSON.stringify(dragOrderAfter) !== JSON.stringify(dragOrderBefore), 'pointer drag did not change block order');

    // F05: move HERO below a visible form through the actual editor UI.
    // The previous renderer hoisted HERO regardless of the stored order.
    await clickSelector(client, '#editor-block-editor-hero .screen-order-v2-action');
    await waitForBrowser(client, `!!document.querySelector('.screen-order-v2-menu')`,
      'F05 hero action menu');
    await clickButtonByText(client, '.screen-order-v2-menu', '아래로 이동');
    await waitForBrowser(client, `(() => {
      const rows = [...document.querySelectorAll('.screen-order-v2-list .screen-order-v2-item')].map((x) => x.id);
      return rows.indexOf('editor-block-editor-form') < rows.indexOf('editor-block-editor-hero');
    })()`, 'F05 hero moved below form in editor');
    const f05Order = await evaluate(client, `(() => {
      const visibleIds = [...document.querySelectorAll('.screen-order-v2-list .screen-order-v2-item:not(.is-hidden)')]
        .map((row) => row.id.replace(/^editor-block-/, ''));
      const previewIds = [...document.querySelectorAll('.phone-frame .landing-content > [id^="block-"]')]
        .map((el) => el.id.replace(/^block-/, ''))
        .filter((id) => visibleIds.includes(id));
      return { visibleIds, previewIds };
    })()`);
    assert(f05Order.visibleIds.includes('editor-form')
      && f05Order.visibleIds.indexOf('editor-form') < f05Order.visibleIds.indexOf('editor-hero'),
      'F05 fixture must put HERO behind form, not merely verify the default order');
    assert(JSON.stringify(f05Order.previewIds) === JSON.stringify(f05Order.visibleIds),
      'F05 live preview order must match editor order including HERO: ' + JSON.stringify(f05Order));
    assert(apiState.saveCount === 0, 'F05 reordering must remain a local draft until explicit publish');


    // The form exposes primary fields directly; preserve the shared-control
    // keyboard and preview/publish safety checks through its disclosures.
    await openBlockSettings(client, 'editor-form');
    await waitForBrowser(client, `(() => {
      const panel = document.querySelector('#editor-block-settings-editor-form');
      return !!panel?.querySelector('.form-editor-flow .form-title-task .form-basic-grid') && !!panel.querySelector('[data-editor-tab-id=design]') && !!panel.querySelector('[role="tablist"]');
    })()`, 'D06 form direct flow exposes content and design');
    assert(apiState.saveCount === 0, 'D06 switching editor tabs must not auto-publish');

    // Older form controls and modern widget controls share the same visual owner.
    const stageFourLegacyField = await evaluate(client, `(() => {
      const input = document.querySelector('#editor-block-settings-editor-form .field input');
      const style = getComputedStyle(input);
      return { radius: style.borderRadius, size: style.fontSize, minHeight: style.minHeight };
    })()`);
    assert(stageFourLegacyField.radius === stageFourField.radius && stageFourLegacyField.size === stageFourField.size
      && stageFourLegacyField.minHeight === '48px',
      'stage4 legacy form fields must match modern fields: ' + JSON.stringify(stageFourLegacyField));
    // The primary form fields lead to one disclosure for consent and success.
    // No nested accordion is required to reach the actual consent toggle.
    if (!(await evaluate(client, `document.querySelector('#editor-block-settings-editor-form .form-outcome-detail')?.open`))) {
      await clickSelector(client, '#editor-block-settings-editor-form .form-outcome-detail > summary');
    }
    await waitForBrowser(client,
      `document.querySelector('#editor-block-settings-editor-form .form-outcome-detail')?.open === true
        && !!document.querySelector('#editor-block-settings-editor-form .form-one-line-panel')`,
      'form consent and success fields available after one disclosure');
    assert(await evaluate(client,
      `document.querySelectorAll('#editor-block-settings-editor-form .form-outcome-detail details').length === 0`),
      'form consent panel must not require a second accordion');
    const stageFourLegacyToggle = '#editor-block-settings-editor-form .privacy-compact-panel .toggle [role="switch"]';
    const stageFourLegacyChecked = await evaluate(client, `document.querySelector(${JSON.stringify(stageFourLegacyToggle)}).getAttribute('aria-checked')`);
    await focusSelector(client, stageFourLegacyToggle);
    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(stageFourLegacyToggle)})?.getAttribute('aria-checked') !== ${JSON.stringify(stageFourLegacyChecked)}`, 'stage4 legacy switch keyboard off');
    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(stageFourLegacyToggle)})?.getAttribute('aria-checked') === ${JSON.stringify(stageFourLegacyChecked)}`, 'stage4 legacy switch value restored');
    assert(await evaluate(client, `document.querySelector(${JSON.stringify(stageFourLegacyToggle)}).getBoundingClientRect().height === 44`), 'stage4 legacy switch must share the 44px target');
    const stageFourLegacyTrack = await evaluate(client, `(() => {
      const toggle = document.querySelector(${JSON.stringify(stageFourLegacyToggle)});
      return { background: getComputedStyle(toggle).backgroundColor,
        track: getComputedStyle(toggle, '::before').borderRadius,
        thumb: getComputedStyle(toggle.querySelector('i')).width };
    })()`);
    assert(stageFourLegacyTrack.background === 'rgba(0, 0, 0, 0)' && stageFourLegacyTrack.track === '999px'
      && stageFourLegacyTrack.thumb === '22px',
      'stage4 legacy active styles must not paint a second switch background: ' + JSON.stringify(stageFourLegacyTrack));
    await capture(client, 'desktop-shared-form-stage4');
    // A prior form test may already have opened this persisted disclosure.
    // Do not toggle it closed when revisiting the same selected block.
    if (!(await evaluate(client, `document.querySelector('#editor-block-settings-editor-form .form-behavior-detail')?.open`))) {
      await clickSelector(client, '#editor-block-settings-editor-form .form-behavior-detail > summary');
    }
    await waitForBrowser(client,
      `document.querySelector('#editor-block-settings-editor-form .form-behavior-detail')?.open === true`,
      'duplicate policy and embed remain reachable without nested panels');
    const stageFourLegacyChoice = '#editor-block-settings-editor-form .choice[aria-label="연락처"]';
    await waitForBrowser(client, `!!document.querySelector(${JSON.stringify(stageFourLegacyChoice)})`, 'stage4 legacy contact choice');
    await focusSelector(client, `${stageFourLegacyChoice} button:nth-child(2)`);
    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(stageFourLegacyChoice + ' button:nth-child(2)')})?.getAttribute('aria-pressed') === 'true'`, 'stage4 legacy choice keyboard selection');
    await capture(client, 'desktop-shared-form-choices-stage4');
    await clickSelector(client, `${stageFourLegacyChoice} button:first-child`);
    assert(apiState.saveCount === 0, 'stage4 legacy controls must not publish');

    // E2E-11 / E2E-12: page/theme inspector previews the style draft, then applies it into the page draft.
    await clickSelector(client, '.editor-page-settings-button');
    await waitForBrowser(client, `!!document.querySelector('.editor-page-options-stack .style-panel')`, 'page theme editor');
    assert(!await evaluate(client, `!!document.querySelector('.edit-workflow-hint')`),
      'focused editor must omit redundant global helper copy');
    assert(await evaluate(client, `(document.querySelector('.style-apply-bar span')?.innerText || '').includes('스타일 적용됨')`),
      'D06 initially applied style status must be explicit');
    const stageThreePageSettings = await evaluate(client, `(() => {
      const stack = document.querySelector('.editor-page-options-stack');
      const cards = [...document.querySelectorAll('.page-global-options-list > .edit-animation-card')];
      return {
        pageEntrySelected: document.querySelector('.editor-page-settings-button')?.getAttribute('aria-pressed') === 'true',
        redundantTabs: document.querySelectorAll('.edit-section-tabs').length,
        designFirst: stack.querySelector('.editor-page-options-heading') === stack.firstElementChild
          && !!stack.querySelector('.style-panel') && !stack.querySelector('.page-global-options-card'),
        designTitle: stack.querySelector('.style-apply-bar strong')?.textContent,
        status: stack.querySelector('.style-apply-bar span')?.textContent,
        globalHeadingRemoved: !stack.querySelector('.page-global-options-title'),
        rows: cards.map((node) => ({ border: getComputedStyle(node).borderTopWidth, radius: getComputedStyle(node).borderRadius })),
        collapsed: cards.every((node) => node.querySelector('.page-option-expand')?.getAttribute('aria-expanded') === 'false'),
        shareControlsHidden: !document.querySelector('.share-position-control')?.getClientRects().length,
        rowWidth: document.querySelector('.style-panel').getBoundingClientRect().width,
        paneWidth: document.querySelector('.editor-properties-panel').getBoundingClientRect().width,
      };
    })()`);
    assert(stageThreePageSettings.pageEntrySelected && stageThreePageSettings.redundantTabs === 0
      && stageThreePageSettings.designFirst && stageThreePageSettings.designTitle === '전체 디자인'
      && stageThreePageSettings.status === '스타일 적용됨' && stageThreePageSettings.globalHeadingRemoved
      && stageThreePageSettings.rows.length === 0 && stageThreePageSettings.collapsed
      && stageThreePageSettings.shareControlsHidden,
      'the entire-design inspector must not mix page settings into the same surface: ' + JSON.stringify(stageThreePageSettings));
    // A finished page look is one click. The existing staged theme prevents
    // accidental publishing and reset restores the prior appearance exactly.
    await waitForBrowser(client,
      `document.querySelectorAll('.page-design-preset').length === 4
        && !document.querySelector('.style-custom-settings')?.open`,
      'four complete page looks shown before dense manual controls');
    await clickSelector(client, '.page-design-preset:nth-child(2)');
    await waitForBrowser(client,
      `document.querySelector('.page-design-preset:nth-child(2)')?.getAttribute('aria-pressed') === 'true'
        && document.querySelector('.style-primary-colors input[type="color"]')?.value === '#a64a33'
        && document.querySelector('.style-apply-btn')?.disabled === false`,
      'warm page look previews existing font and color model without applying it');
    assert(apiState.saveCount === 0, 'a page look is a staged live preview, not an automatic server write');
    await capture(client, 'page-design-quick-looks');
    await clickSelector(client, '.style-reset-btn');
    await waitForBrowser(client, `document.querySelector('.style-apply-btn')?.disabled === true`,
      'one-click page look can be undone before applying');
    await clickSelector(client, '.style-custom-settings > summary');
    await waitForBrowser(client, `document.querySelector('.style-custom-settings')?.open === true`,
      'manual page styling remains available on demand');
    // D07: expert typography and effects are disclosures behind the simple looks.
    const designDirectFlow = await evaluate(client, `(() => {
      const panel = document.querySelector('.editor-page-options-stack .style-panel');
      const extra = [...panel.querySelectorAll('.style-more-groups > details')];
      const mode = panel.querySelector('.style-background-group > .style-segment-line');
      return {
        duplicateTabs: panel.querySelectorAll('.style-subnav').length,
        accent: !!panel.querySelector('input[aria-label="버튼색 HEX"]'),
        text: !!panel.querySelector('input[aria-label="글자색 HEX"]'),
        font: !!panel.querySelector('.style-primary-colors .style-segment'),
        background: !!mode,
        backgroundChoices: mode?.querySelectorAll('button').length,
        extraClosed: extra.length === 2 && extra.every((item) => !item.open),
        extraHidden: extra.every((item) => !item.querySelector('.style-advanced-body')?.getClientRects().length),
      };
    })()`);
    assert(designDirectFlow.duplicateTabs === 0 && designDirectFlow.accent
      && designDirectFlow.text && designDirectFlow.font && designDirectFlow.background
      && designDirectFlow.backgroundChoices === 3 && designDirectFlow.extraClosed && designDirectFlow.extraHidden,
      'D07 design essentials must be visible without tabs: ' + JSON.stringify(designDirectFlow));
    await clickSelector(client, '.style-more-groups > details:first-child > summary');
    await waitForBrowser(client, `!!document.querySelector('.style-more-groups > details:first-child[open] .style-advanced-body .style-segment')`, 'D07 typography options expand');
    await clickSelector(client, '.style-more-groups > details:first-child > summary');
    await waitForBrowser(client, `!document.querySelector('.style-more-groups > details:first-child .style-advanced-body')?.getClientRects().length`, 'D07 typography options collapse');
    await capture(client, 'desktop-page-settings-stage3');
    await waitForBrowser(client, `!!document.querySelector('.style-primary-colors input[aria-label="버튼색 HEX"]')`, 'direct style accent input');
    await setInputValue(client, '.style-panel input[type="color"]', updatedAccent);
    await waitForBrowser(client, `!document.querySelector('.style-apply-btn')?.disabled`, 'style apply enabled');
    assert(await evaluate(client, `(document.querySelector('.style-apply-bar span')?.innerText || '').includes('스타일 미적용')`),
      'D06 pending style must say it is preview-only until applied');
    await waitForBrowser(client, `document.querySelector('.panel-actions .primary-btn')?.dataset.draftState === 'unapplied'
      && document.querySelector('.panel-actions .primary-btn')?.dataset.publicState === 'unapplied'
      && (document.querySelector('.panel-actions .primary-btn')?.textContent || '').includes('적용 후 발행')`,
      'UX-034 unapplied theme must identify both local editor draft and unpublished public change without a server write');
    await capture(client, 'publish-action-unapplied-theme');
    assert(apiState.saveCount === 0, 'style preview must not publish automatically');

    // Page behavior updates must merge into an existing style draft without
    // applying or discarding its pending color.
    await clickSelector(client, '.editor-composition-footer .editor-page-settings-button:nth-child(2)');
    await waitForBrowser(client, `!!document.querySelector('.page-global-options-card') && !document.querySelector('.style-panel')`,
      'page behavior is a dedicated inspector rather than sharing all design controls');
    await clickSelector(client, '.edit-animation-card:not(.share-options-card) [role="switch"]');
    await waitForBrowser(client, `!!document.querySelector('.phone-frame .landing-page.anim-on') && document.querySelector('.edit-animation-settings')?.getClientRects().length > 0`, 'animation enabled and expanded without losing pending design');
    assert(await evaluate(client, `document.querySelector('.panel-actions .primary-btn')?.dataset.draftState === 'unapplied'`),
      'changing page behavior must not apply an uncommitted global design');
    await clickSelector(client, '.editor-composition-footer .editor-page-settings-button:first-child');
    await waitForBrowser(client, `!!document.querySelector('.style-panel') && !document.querySelector('.page-global-options-card')`,
      'reopen design without discarding staged theme color');
    await clickSelector(client, '.style-custom-settings > summary');
    await waitForBrowser(client, `document.querySelector('.style-custom-settings')?.open === true`,
      'manual color controls reopen after page options');
    const accentHex = '.style-panel input[aria-label="버튼색 HEX"]';
    await typeInputValue(client, accentHex, '#abc');
    await focusSelector(client, '.style-background-group .style-segment button:first-child');
    await evaluate(client, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    assert(await evaluate(client, `document.activeElement === document.querySelector('.style-background-group .style-segment button:first-child')`),
      'page-options heading must not steal focus from the active design control');
    await waitForBrowser(client, `document.querySelector('.style-panel input[type="color"]')?.value === '#aabbcc'`, 'shared HEX input accepts short colors');
    await typeInputValue(client, accentHex, '#oops');
    await focusSelector(client, '.style-background-group .style-segment button:first-child');
    await waitForBrowser(client, `(() => {
      const field = document.querySelector(${JSON.stringify(accentHex)});
      const parent = field?.closest('.color-clean');
      return field?.value === '#oops'
        && field.getAttribute('aria-invalid') === 'true'
        && !!parent?.querySelector('[role="alert"]')
        && !!field.getAttribute('aria-describedby')
        && parent.querySelector('[role="alert"]')?.id === field.getAttribute('aria-describedby')
        && document.querySelector('.style-panel input[type="color"]')?.value === '#aabbcc';
    })()`, 'invalid HEX is explained inline but never commits or changes the last valid swatch');
    await capture(client, 'desktop-common-settings-invalid-hex');
    await focusSelector(client, accentHex);
    await pressKeyboardKey(client, 'Escape');
    await waitForBrowser(client, `(() => {
      const field = document.querySelector(${JSON.stringify(accentHex)});
      return field?.value.toLowerCase() === '#aabbcc'
        && field.getAttribute('aria-invalid') === 'false'
        && !field.closest('.color-clean').querySelector('[role="alert"]');
    })()`, 'Escape restores last valid HEX and clears its error');
    await typeInputValue(client, accentHex, 'a1b2c3');
    await focusSelector(client, '.style-background-group .style-segment button:first-child');
    await waitForBrowser(client, `(() => {
      const field = document.querySelector(${JSON.stringify(accentHex)});
      return field?.value === '#A1B2C3'
        && document.querySelector('.style-panel input[type="color"]')?.value === '#a1b2c3'
        && field.getAttribute('aria-invalid') === 'false';
    })()`, 'six-digit pasted HEX without # normalizes to a valid swatch');
    await focusSelector(client, accentHex);
    await typeInputValue(client, accentHex, updatedAccent);
    await focusSelector(client, '.style-background-group .style-segment button:first-child');
    await capture(client, 'desktop-common-settings-color');
    await clickSelector(client, '.editor-composition-footer .editor-page-settings-button:nth-child(2)');
    await waitForBrowser(client, `(() => {
      const expand = document.querySelector('.edit-animation-card:not(.share-options-card) .page-option-expand');
      const controls = document.querySelector('.edit-animation-settings');
      return expand?.getAttribute('aria-expanded') === 'false'
        && !!controls && controls.getClientRects().length === 0;
    })()`, 'returning to page settings starts with collapsed, inaccessible secondary controls');
    await clickSelector(client, '.edit-animation-card:not(.share-options-card) .page-option-expand');
    await waitForBrowser(client,
      `document.querySelector('.edit-animation-card:not(.share-options-card) .page-option-expand')?.getAttribute('aria-expanded') === 'true'
        && document.querySelector('.edit-animation-settings')?.getClientRects().length > 0`,
      'page animation controls become visible after an explicit expand');
    await clickButtonByText(client, '.edit-animation-options:not(.edit-animation-playback-options)', '확대');
    await clickButtonByText(client, '.edit-animation-playback-options', '계속 반복');
    await waitForBrowser(client, `!!document.querySelector('.phone-frame .landing-page.anim-scale.anim-loop') && document.querySelector('.panel-actions .primary-btn')?.dataset.draftState === 'unapplied'`, 'page behavior changes retain pending global design');
    await clickSelector(client, '.edit-animation-card:not(.share-options-card) .page-option-expand');
    await waitForBrowser(client,
      `(() => {
        const expand = document.querySelector('.edit-animation-card:not(.share-options-card) .page-option-expand');
        const controls = document.querySelector('.edit-animation-settings');
        return expand?.getAttribute('aria-expanded') === 'false'
          && (!controls || controls.getClientRects().length === 0);
      })()`,
      'collapsed animation controls must leave the keyboard order');
    await focusSelector(client, '.edit-animation-card:not(.share-options-card) .page-option-expand');
    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client, `document.querySelector('.edit-animation-settings')?.getClientRects().length > 0 && document.querySelector('.edit-animation-options button[aria-pressed="true"]')?.textContent?.trim() === '확대'`, 'keyboard expansion retains the animation choice');

    await clickSelector(client, '.share-options-card .page-option-expand');
    await clickButtonByText(client, '.share-position-control', '좌측 하단');
    await clickSelector(client, '.share-options-card [role="switch"]');
    await waitForBrowser(client, `!document.querySelector('.share-position-control')`, 'share disabled without publishing');
    await clickSelector(client, '.share-options-card [role="switch"]');
    await waitForBrowser(client, `document.querySelector('.share-position-control button[aria-pressed="true"]')?.textContent === '좌측 하단'`, 'reenabling share retains its position');
    await capture(client, 'desktop-page-settings-expanded-stage3');
    await clickSelector(client, '.share-options-card .page-option-expand');
    await clickSelector(client, '.edit-animation-card:not(.share-options-card) [role="switch"]');
    await waitForBrowser(client, `!document.querySelector('.phone-frame .landing-page.anim-on') && document.querySelector('.panel-actions .primary-btn')?.dataset.draftState === 'unapplied'`, 'page behavior edits preserve pending design state');
    await clickSelector(client, '.editor-composition-footer .editor-page-settings-button:first-child');
    await waitForBrowser(client, `!document.querySelector('.style-apply-btn')?.disabled && document.querySelector('.style-panel input[type="color"]')?.value === ${JSON.stringify(updatedAccent)}`,
      'pending style survives page-setting changes and returning to design');
    await clickSelector(client, '.style-reset-btn');
    await waitForBrowser(client, `document.querySelector('.style-apply-btn')?.disabled === true && document.querySelector('.style-panel input[type="color"]')?.value !== ${JSON.stringify(updatedAccent)}`, 'design reset discards only pending design changes; page behavior remains independent');
    await clickSelector(client, '.editor-composition-footer .editor-page-settings-button:nth-child(2)');
    await waitForBrowser(client, `!!document.querySelector('.edit-animation-card')`, 'return to page settings after reset');
    await clickSelector(client, '.edit-animation-card:not(.share-options-card) [role="switch"]');
    await waitForBrowser(client, `document.querySelector('.edit-animation-options button[aria-pressed="true"]')?.textContent?.trim() === '확대'`, 'design reset does not destroy independently staged page animation settings');
    await clickButtonByText(client, '.edit-animation-options:not(.edit-animation-playback-options)', '확대');
    await clickButtonByText(client, '.edit-animation-playback-options', '계속 반복');
    await clickSelector(client, '.edit-animation-card:not(.share-options-card) [role="switch"]');
    await clickSelector(client, '.editor-composition-footer .editor-page-settings-button:first-child');
    await clickSelector(client, '.style-custom-settings > summary');
    await waitForBrowser(client, `document.querySelector('.style-custom-settings')?.open === true
      && !!document.querySelector('.style-panel input[type="color"]')`,
      'unapplied expert styling remains accessible after page behavior changes');
    await setInputValue(client, '.style-panel input[type="color"]', updatedAccent);
    assert(apiState.saveCount === 0, 'page settings toggles and disclosures must never auto-publish');


    // F02: an unapplied style survives leaving the edit tab and remounting
    // StylePanel. The top-level publish action must offer confirmation even
    // while another allowed workspace tab (the inbox) is selected.
    await clickSelector(client, '#workspace-tab-inbox');
    await waitForBrowser(client,
      `document.querySelector('#workspace-tab-inbox')?.getAttribute('aria-selected') === 'true'`,
      'F02 inbox tab selected while unapplied style is staged');
    assert(!await evaluate(client, `!!document.querySelector('.confirm-modal')`),
      'F02 changing workspace tabs must not ask to discard a style draft');
    assert(apiState.saveCount === 0, 'F02 workspace tab switch must not publish');
    await clickSelector(client, '.panel-actions .primary-btn');
    await waitForBrowser(client,
      `document.querySelector('.confirm-modal #confirm-modal-title')?.textContent?.includes('미적용 변경을 발행할까요?')`,
      'F02 tab-independent confirmation for an unapplied style');
    assert(apiState.saveCount === 0, 'F02 confirmation must not publish without user approval');
    await clickSelector(client, '.confirm-modal .confirm-cancel');
    await waitForBrowser(client, `!document.querySelector('.confirm-modal')`,
      'F02 cancelled confirmation keeps draft unsaved');
    await clickSelector(client, '#workspace-tab-edit');
    await waitForBrowser(client,
      `document.querySelector('#workspace-tab-edit')?.getAttribute('aria-selected') === 'true'`,
      'F02 back to edit tab');
    await showBlockList(client);
    await waitForBrowser(client,
      `document.querySelector('.editor-settings-pending[aria-label="미적용 디자인 변경"]')?.getClientRects().length > 0`,
      'F02 unapplied style badge survives workspace switch and list opens with pending design');
    if (!(await evaluate(client, `!!document.querySelector('.editor-page-options-stack .style-panel')`))) {
      await clickSelector(client, '.editor-page-settings-button');
    }
    await waitForBrowser(client, `!!document.querySelector('.editor-page-options-stack .style-panel')`,
      'F02 style panel remounted after returning to edit');
    await waitForBrowser(client,
      `document.querySelector('.style-primary-colors input[type="color"]')?.value === ${JSON.stringify(updatedAccent)}`,
      'F02 staged accent survives workspace switch without tab navigation');
    assert(await evaluate(client, `document.querySelector('.style-apply-btn')?.disabled === false`),
      'F02 restored staged style must remain unapplied');
    assert(apiState.saveCount === 0, 'F02 cancelled publish and tab switches must make no server writes');
    await clickSelector(client, '.style-apply-btn');
    await waitForBrowser(client, `document.querySelector('.style-apply-btn')?.disabled === true`, 'style applied to page draft');
    assert(await evaluate(client, `(document.querySelector('.style-apply-bar span')?.innerText || '').includes('스타일 적용됨')`),
      'D06 style apply must clearly distinguish page draft from public publish');

    await openBlockSettings(client, 'editor-hero');
    await waitForBrowser(client, `!!document.querySelector('.screen-order-v2-list')`, 'screen order after style apply');

    // E2E-13 / 23rd patch: open a real Chromium tab, not a window.open mock.
    // Inspect its rendered image, mobile 390px content and fixed CTA while
    // proving that the editor stays open and no draft is published.
    const targetsBeforePreview = new Set((await fetchJson(`http://127.0.0.1:${debugPort}/json/list`)).map(item => item.id));
    const saveCountBeforeTab = apiState.saveCount;
    const publicChecksBeforeTab = apiState.publicVerifyCount;
    await clickButtonByText(client, '.panel-actions', '미리보기');

    let draftTarget = null;
    for (let attempt = 0; attempt < 70; attempt += 1) {
      const tabs = await fetchJson(`http://127.0.0.1:${debugPort}/json/list`);
      draftTarget = tabs.find(item => item.type === 'page'
        && !targetsBeforePreview.has(item.id)
        && item.url?.startsWith(`${origin}/app?__pagero_preview=`)
        && item.webSocketDebuggerUrl);
      if (draftTarget) break;
      await wait(200);
    }
    assert(draftTarget, 'preview button must create a real separate Chrome tab with an opaque token');
    const draftAddress = new URL(draftTarget.url);
    assert(draftAddress.pathname === '/app' && draftAddress.searchParams.get('__pagero_preview')?.length === 36
      && draftAddress.searchParams.size === 1,
      'new tab address must contain only the opaque handshake token, not page data: ' + draftTarget.url);

    draftTabClient = createCdp(draftTarget.webSocketDebuggerUrl);
    await draftTabClient.send('Runtime.enable');
    await draftTabClient.send('Page.enable');
    await setViewport(draftTabClient, 390, 844, false);
    await waitForBrowser(draftTabClient, `!!document.querySelector('.pagero-draft-preview-tab .phone-frame .landing-page #block-editor-hero')`,
      'real new tab receives the current unpublished HERO without an intermediate modal');
    const draftTabMetrics = await evaluate(draftTabClient, `(() => {
      const wrap = document.querySelector('.pagero-draft-preview-content');
      const page = wrap?.querySelector('.landing-page');
      const hero = page?.querySelector('#block-editor-hero');
      const cta = page?.querySelector('.bottom-bar');
      const image = hero?.querySelector('img');
      const r = element => element?.getBoundingClientRect();
      const frame = r(wrap), fixed = r(cta);
      return {
        width: page?.clientWidth,
        containerWidth: frame?.width,
        heroImage: !!hero && (hero.outerHTML.includes('data:image/svg') || (image?.complete && image.naturalWidth > 0)),
        heroText: hero?.innerText || '',
        ctaButtons: cta?.querySelectorAll('button').length || 0,
        ctaWithinFrame: !!fixed && fixed.left >= frame.left - 2 && fixed.right <= frame.right + 2,
        editorChrome: !!document.querySelector('.panel-header,.editor-draft-preview-dialog,.preview-stage-toolbar'),
        pageRoute: location.pathname,
        hasPreviewToken: new URLSearchParams(location.search).has('__pagero_preview'),
        visibleIds: [...(page?.querySelectorAll('.landing-content > [id^="block-"]') || [])]
          .map(element => element.id.replace(/^block-/, '')),
      };
    })()`);
    const actualDraftIds = draftTabMetrics.visibleIds.filter(id => f05Order.visibleIds.includes(id));
    assert(draftTabMetrics.width === 390 && draftTabMetrics.containerWidth === 390
      && draftTabMetrics.heroImage && draftTabMetrics.ctaButtons >= 1
      && draftTabMetrics.ctaWithinFrame && !draftTabMetrics.editorChrome
      && draftTabMetrics.pageRoute === '/app' && draftTabMetrics.hasPreviewToken
      && JSON.stringify(actualDraftIds) === JSON.stringify(f05Order.visibleIds),
      'actual new tab must render current draft images, ordered blocks and contained CTA at 390px: '
        + JSON.stringify({ draftTabMetrics, expectedOrder: f05Order.visibleIds }));
    await capture(draftTabClient, 'real-draft-preview-new-tab-390');
    assert(apiState.saveCount === saveCountBeforeTab
      && apiState.publicVerifyCount === publicChecksBeforeTab,
      'new-tab preview must not publish, save, or publicly verify the unpublished draft');
    assert((await evaluate(client, 'location.pathname')) === '/app'
      && !(await evaluate(client, '!!document.querySelector(".editor-draft-preview-dialog")')),
      'new-tab preview must leave the editable page mounted without an overlay');
    await evaluate(draftTabClient, 'window.close()');
    await draftTabClient.close();
    draftTabClient = null;

    await clickSelector(client, '#editor-block-editor-hero .screen-order-v2-head');
    await waitForBrowser(client, `!!document.querySelector(${JSON.stringify(heroEditorSelector)})`,
      'hero editor after new-tab preview');
    await setInputValue(client, heroEditorSelector, updatedHeroTitle);

    // E2E-14: delay the first publish response, edit again while it is in-flight, and ensure late response does not erase the newer local draft.
    apiState.saveDelayMs = 900;
    await clickSelector(client, '.panel-actions .primary-btn');
    await waitForState(() => apiState.saveCount === 1, 'first publish request start');
    await setInputValue(client, heroEditorSelector, continuedHeroTitle);
    await waitForBrowser(client, `(document.querySelector('.phone-frame')?.innerText || '').includes(${JSON.stringify(continuedHeroTitle)})`, 'continued edit while publish pending');
    apiState.saveDelayMs = 0;
    await waitForState(() => apiState.publicVerifyCount >= 1, 'first publish public verification');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(heroEditorSelector)})?.value === ${JSON.stringify(continuedHeroTitle)}`, 'newer local draft after delayed publish response');
    assert(apiState.saveSnapshots[0]?.blocks?.find((block) => block.id === 'editor-hero')?.s?.title === updatedHeroTitle, 'first server snapshot should contain the pre-race title');
    const savedHeroStageSix = apiState.saveSnapshots[0]?.blocks?.find((block) => block.id === 'editor-hero')?.s;
    assert(savedHeroStageSix?.imageMode === 'background' && savedHeroStageSix.imageHeightPx === 360
      && savedHeroStageSix.overlayOpacity === 25 && savedHeroStageSix.overlay !== false && savedHeroStageSix.fullText === true,
      'stage6 hero values must persist through explicit publish: ' + JSON.stringify(savedHeroStageSix));
    const f05FirstPublishedOrder = (apiState.saveSnapshots[0]?.blocks || [])
      .filter((block) => !['topnav', 'bottombar', 'footer'].includes(block.type) && block.visible !== false)
      .map((block) => block.id);
    assert(JSON.stringify(f05FirstPublishedOrder) === JSON.stringify(f05Order.visibleIds),
      'F05 persisted block order must equal editor and preview order: '
        + JSON.stringify({ f05FirstPublishedOrder, f05Order }));

    assert(apiState.saveSnapshots[0]?.theme?.accent === updatedAccent, 'style change was not included in the first publish snapshot');

    await waitForState(() => apiState.saveCount >= 2, 'automatic trailing publish');
    assert(apiState.saveCount === 2, `pending edit should require exactly one automatic trailing save, got ${apiState.saveCount}`);
    assert(apiState.saveSnapshots[1]?.blocks?.find((block) => block.id === 'editor-hero')?.s?.title === continuedHeroTitle, 'automatic trailing save did not capture the latest hero title');
    const f05TrailingOrder = (apiState.saveSnapshots[1]?.blocks || [])
      .filter((block) => !['topnav', 'bottombar', 'footer'].includes(block.type) && block.visible !== false)
      .map((block) => block.id);
    assert(JSON.stringify(f05TrailingOrder) === JSON.stringify(f05Order.visibleIds),
      'F05 trailing publish must preserve HERO position despite async saves');

    await waitForState(() => apiState.publicVerifyCount >= 1, 'latest public verification after trailing save');
    await waitForBrowser(client, `(document.querySelector('.phone-frame')?.innerText || '').includes(${JSON.stringify(continuedHeroTitle)})`, 'latest saved editor preview');
    assert(apiState.currentPage.blocks.find((block) => block.id === 'editor-hero')?.s?.title === continuedHeroTitle, 'latest server page does not contain the continued hero title');
    assert(apiState.currentPage.theme?.accent === updatedAccent, 'latest server page does not contain the applied accent');
    const savedFormFlow = apiState.currentPage.blocks.find((block) => block.id === 'editor-form')?.s;
    assert(savedFormFlow?.title === '상담 신청 · 변경 확인' && savedFormFlow?.submit === '상담 예약하기' && savedFormFlow?.questions?.length === 2 && savedFormFlow?.privacyRequired === true, 'form direct editing must persist through publish with retained questions and privacy requirement');
    assert(apiState.currentPage.theme?.animOn === false && apiState.currentPage.theme?.animType === 'scale' && apiState.currentPage.theme?.animPlayback === 'loop', 'applying the staged design must retain page animation edits');
    assert(apiState.currentPage.share?.enabled === true && apiState.currentPage.share?.position === 'bottom-left', 'share position must persist through design apply and publish');
    assert(apiState.currentPage.blocks.find((block) => block.id === 'editor-text')?.visible === false, 'visibility change did not persist');

    await capture(client, 'desktop-editor-saved');

    // P4: restore a prior server revision into the editor draft, verify undo/redo,
    // edit again, publish, then verify the final server/public readback survives reload.
    await clickButtonByText(client, '.top-tabs', '설정');
    await waitForBrowser(client, `!!document.querySelector('.settings-v3-root')`, 'settings panel');
    await waitForBrowser(client, `[...document.querySelectorAll('.settings-v3-sidebar button')].some((button) => button.textContent.trim() === '버전 기록')`, 'advanced settings navigation');
    await clickButtonByText(client, '.settings-v3-sidebar', '버전 기록');
    await waitForBrowser(client, `!!document.querySelector('.page-revision-history-section') && (document.querySelector('.page-revision-history-section')?.innerText || '').includes('버전 2')`, 'revision history list');
    await waitForState(() => apiState.revisionListCount >= 1, 'revision list request');

    await evaluate(client, `window.confirm = () => true; true`);
    await clickPointer(client, '.page-revision-history-section .page-revision-history-row .ghost-btn');
    await waitForBrowser(client, `(document.querySelector('.page-revision-history-section')?.innerText || '').includes('버전 2 불러옴')`, 'revision restored notice');
    await waitForBrowser(client, `(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    })()`, 'revision restore unsaved navigation guard');
    assert(apiState.saveCount === 2, 'revision restore must stay local before explicit publish');

    await clickButtonByText(client, '.top-tabs', '편집');
    await waitForBrowser(client, `!!document.querySelector('.screen-order-v2-list')`, 'edit panel after revision restore');
    await clickSelector(client, '#editor-block-editor-hero .screen-order-v2-head');
    await waitForBrowser(client, `!!document.querySelector(${JSON.stringify(heroEditorSelector)})`, 'hero editor after revision restore');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(heroEditorSelector)})?.value === ${JSON.stringify(revisionHeroTitle)}`, 'restored revision hero title');

    await clickSelector(client, '.panel-history-btn[aria-label="실행 취소"]');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(heroEditorSelector)})?.value === ${JSON.stringify(continuedHeroTitle)}`, 'undo revision restore');
    await clickSelector(client, '.panel-history-btn[aria-label="다시 실행"]');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(heroEditorSelector)})?.value === ${JSON.stringify(revisionHeroTitle)}`, 'redo revision restore');

    await setInputValue(client, heroEditorSelector, finalHeroTitle);
    await waitForBrowser(client, `(document.querySelector('.phone-frame')?.innerText || '').includes(${JSON.stringify(finalHeroTitle)})`, 'post-restore edit preview');
    await clickSelector(client, '.panel-history-btn[aria-label="실행 취소"]');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(heroEditorSelector)})?.value === ${JSON.stringify(revisionHeroTitle)}`, 'undo post-restore edit');
    await clickSelector(client, '.panel-history-btn[aria-label="다시 실행"]');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(heroEditorSelector)})?.value === ${JSON.stringify(finalHeroTitle)}`, 'redo post-restore edit');

    // Code blocks must be distinguishable by a persisted editor-only custom label.
    await clickSelector(client, '#editor-block-editor-code .screen-order-v2-head');
    await waitForBrowser(client, `document.querySelector('#editor-block-settings-editor-code .code-editor-box textarea')?.getClientRects().length > 0`, 'code textarea visible without opening a disclosure');
    await clickPointer(client, '.phone-frame #block-editor-code');
    assert(await evaluate(client, `!document.querySelector('.code-content-fields') && !document.querySelector('.code-advanced-editor') && !document.querySelector('.editor-composition-dialog')`), 'code blocks must expose only code editing and the composition list must have no drawer');
    await evaluate(client, `document.querySelector('.preview-workspace').scrollTop = 0`);
    const directCode = await evaluate(client, `(() => {
      const panel = document.querySelector('#editor-block-settings-editor-code');
      return { tabs: panel.querySelectorAll('[role="tablist"]').length,
        duplicateHeading: !!panel.querySelector('.code-editor-head strong'),
        optionsClosed: !panel.querySelector('.code-editor-options').open,
        aliasVisible: panel.querySelector('input[aria-label="구분 이름"]')?.getClientRects().length > 0,
        aliasOutsideDisclosure: !panel.querySelector('.code-editor-options input[aria-label="구분 이름"]'),
        disclosureLabel: panel.querySelector('.code-editor-options > summary')?.textContent?.trim(),
        height: panel.querySelector('.code-editor-box textarea').getBoundingClientRect().height };
    })()`);
    assert(directCode.tabs === 0 && !directCode.duplicateHeading && directCode.optionsClosed && directCode.height >= 240
      && directCode.aliasVisible && directCode.aliasOutsideDisclosure && directCode.disclosureLabel === '영역 높이',
      'code editor must expose its list nickname before opening height controls: ' + JSON.stringify(directCode));
    await capture(client, 'desktop-left-code-only');
    await waitForBrowser(client, `!!document.querySelector('#editor-block-settings-editor-code input[aria-label="구분 이름"]')`, 'code block custom label input');
    await setInputValue(client, '#editor-block-settings-editor-code input[aria-label="구분 이름"]', persistedCodeLabel);
    await waitForBrowser(client, `(document.querySelector('#editor-block-editor-code .screen-order-v2-title-wrap strong')?.textContent || '').includes(${JSON.stringify(persistedCodeLabel)})`, 'screen order custom code label');

    await waitForBrowser(client, `document.querySelector('.editor-inspector-panel .editor-inspector-selected-copy > h2')?.textContent === ${JSON.stringify(persistedCodeLabel)}`,
      'code list name updates the selected inspector immediately');

    await focusSelector(client, '#editor-block-settings-editor-code .code-editor-options > summary');
    await pressKeyboardKey(client, 'Space');
    await waitForBrowser(client, `document.querySelector('#editor-block-settings-editor-code .code-editor-options')?.open === true`, 'code naming and height options open by keyboard');

    await waitForBrowser(client, `!!document.querySelector('#editor-block-settings-editor-code .code-editor-options .code-editor-options-body button')`,
      'code height settings remain available behind the disclosure');
    await clickSelector(client, '#editor-block-settings-editor-code .code-editor-options > summary');
    await waitForBrowser(client, `document.querySelector('#editor-block-settings-editor-code .code-editor-options')?.open === false`, 'code options close while direct editing stays available');

    // D06: code has a separate apply phase. Editing alone never publishes,
    // while applying updates only the local page draft.
    const codeDraftSelector = '#editor-block-settings-editor-code .code-editor-box textarea';
    const codeOriginal = await evaluate(client, `document.querySelector(${JSON.stringify(codeDraftSelector)})?.value ?? ''`);
    await waitForBrowser(client, `!!document.querySelector('.code-editor-actions [data-code-draft-state="applied"]')`, 'D06 code initially applied');
    await setInputValue(client, codeDraftSelector, `${codeOriginal}\n<!-- D06 staged code regression -->`);
    await waitForBrowser(client, `!!document.querySelector('.code-editor-actions [data-code-draft-state="pending"]')`, 'D06 code draft pending before apply');
    assert(apiState.saveCount === 2, 'D06 pending code edits must not publish');
    await clickSelector(client, '#editor-block-editor-hero .screen-order-v2-head');
    await clickSelector(client, '#editor-block-editor-code .screen-order-v2-head');
    await waitForBrowser(client, `document.querySelector(${JSON.stringify(codeDraftSelector)})?.value === ${JSON.stringify(`${codeOriginal}\n<!-- D06 staged code regression -->`)}`, 'unapplied code draft survives list navigation');
    assert(await evaluate(client, `!!document.querySelector('.code-editor-actions [data-code-draft-state="pending"]')`), 'returning to code settings must retain the pending apply state');
    await clickSelector(client, '.code-editor-actions button');
    await waitForBrowser(client, `!!document.querySelector('.code-editor-actions [data-code-draft-state="applied"]')`, 'D06 code applied to page draft');
    assert(apiState.saveCount === 2, 'D06 code apply must not publish');

    // P9-2: modal focus must stay contained and return to the opener on Escape.
    const codeModalTrigger = '#editor-block-settings-editor-code .code-editor-head button';
    await focusSelector(client, codeModalTrigger);
    await clickSelector(client, codeModalTrigger);
    await waitForBrowser(client, `!!document.querySelector('.code-editor-modal-card[role="dialog"]')`, 'code editor modal open');
    await waitForBrowser(client, `document.activeElement?.closest?.('.code-editor-modal-card') !== null`, 'code editor modal initial focus');

    // P9-6: emulate a keyboard-short visual viewport while an editor textarea is focused.
    await setViewport(client, 390, 360, false);
    await focusSelector(client, '.code-editor-modal-card textarea');
    const keyboardModal = await evaluate(client, `(() => {
      const rect = (element) => {
        if (!element) return null;
        const box = element.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom, left: box.left, right: box.right, width: box.width, height: box.height };
      };
      const card = document.querySelector('.code-editor-modal-card');
      const textarea = card?.querySelector('textarea');
      const action = card?.querySelector('.code-editor-modal-actions button');
      const root = getComputedStyle(document.documentElement);
      return {
        innerHeight,
        visualHeight: Math.round(window.visualViewport?.height || innerHeight),
        cssVisualHeight: parseFloat(root.getPropertyValue('--pagero-visual-viewport-height')) || 0,
        card: rect(card),
        textarea: rect(textarea),
        action: rect(action),
        activeInside: document.activeElement === textarea,
      };
    })()`);
    assert(keyboardModal.activeInside, 'keyboard-short code modal textarea must retain focus');
    assert(keyboardModal.card?.top >= -2 && keyboardModal.card?.bottom <= keyboardModal.innerHeight + 2, `keyboard-short code modal escaped visible viewport: ${JSON.stringify(keyboardModal)}`);
    assert(keyboardModal.action?.bottom <= keyboardModal.card?.bottom + 1, `keyboard-short code modal save action is clipped: ${JSON.stringify(keyboardModal)}`);
    assert(Math.abs(keyboardModal.cssVisualHeight - keyboardModal.visualHeight) <= 2, `visual viewport CSS contract did not update: ${JSON.stringify(keyboardModal)}`);
    await capture(client, 'mobile-keyboard-code-modal-390');
    await setViewport(client, 1440, 960, false);
    await waitForBrowser(client, `!!document.querySelector('.code-editor-modal-card[role="dialog"]')`, 'code editor modal after keyboard viewport restore');

    await focusSelector(client, '.panel-actions .primary-btn');
    await pressKeyboardKey(client, 'Tab');
    assert(await evaluate(client, `document.activeElement?.closest?.('.code-editor-modal-card') !== null`), 'forward Tab from outside must be recovered into the modal');

    await focusSelector(client, '.code-editor-modal-actions button');
    await pressKeyboardKey(client, 'Tab');
    assert(await evaluate(client, `document.activeElement === document.querySelector('.code-editor-modal-head button')`), 'Tab from the last modal control must wrap to the first');
    await pressKeyboardKey(client, 'Tab', { shift: true });
    assert(await evaluate(client, `document.activeElement === document.querySelector('.code-editor-modal-actions button')`), 'Shift+Tab from the first modal control must wrap to the last');

    await pressKeyboardKey(client, 'Escape');
    await waitForBrowser(client, `!document.querySelector('.code-editor-modal-card')`, 'code editor modal Escape close');
    await waitForBrowser(client, `document.activeElement === document.querySelector(${JSON.stringify(codeModalTrigger)})`, 'modal focus return to opener');

    await clickSelector(client, '.panel-actions .primary-btn');
    await waitForState(() => apiState.saveCount === 3, 'publish restored revision with additional edit');
    await waitForState(() => apiState.publicVerifyCount >= 2, 'public verification after revision publish');
    assert(apiState.saveSnapshots[2]?.blocks?.find((block) => block.id === 'editor-hero')?.s?.title === finalHeroTitle, 'revision publish snapshot did not include the final hero title');
    assert(apiState.currentPage.blocks.find((block) => block.id === 'editor-hero')?.s?.title === finalHeroTitle, 'server page did not keep the final post-restore edit');
    assert(apiState.saveSnapshots[2]?.blocks?.find((block) => block.id === 'editor-code')?.s?.editorLabel === persistedCodeLabel, 'final publish snapshot did not include the code block custom label');
    assert(apiState.currentPage.blocks.find((block) => block.id === 'editor-code')?.s?.editorLabel === persistedCodeLabel, 'server page did not keep the code block custom label');

    const pageLoadsBeforeReload = apiState.pageLoadCount;
    await client.send('Page.reload');
    await waitForBrowser(client, `!!document.querySelector('.builder-shell:not(.mobile-operations-shell)') && !!document.querySelector('.phone-frame')`, 'reloaded desktop editor');
    await waitForBrowser(client, `(document.querySelector('.phone-frame')?.innerText || '').includes(${JSON.stringify(finalHeroTitle)})`, 'saved page after reload');
    await waitForBrowser(client, `!!document.querySelector('.panel-actions .primary-btn:not(:disabled)')`, 'publish action after reload');
    await waitForState(() => apiState.pageLoadCount > pageLoadsBeforeReload, 'fresh account page read after reload');
    assert(apiState.saveCount === 3, `reload must not trigger another publish, got ${apiState.saveCount}`);
    const f05AfterReload = await evaluate(client, `(() => {
      const visibleIds = [...document.querySelectorAll('.screen-order-v2-list .screen-order-v2-item:not(.is-hidden)')]
        .map((row) => row.id.replace(/^editor-block-/, ''));
      const previewIds = [...document.querySelectorAll('.phone-frame .landing-content > [id^="block-"]')]
        .map((el) => el.id.replace(/^block-/, ''))
        .filter((id) => visibleIds.includes(id));
      return { visibleIds, previewIds };
    })()`);
    assert(JSON.stringify(f05AfterReload.visibleIds) === JSON.stringify(f05AfterReload.previewIds),
      'F05 renderer must match persisted order after reload: ' + JSON.stringify(f05AfterReload));
    const f05RevisionOrder = (apiState.currentPage.blocks || [])
      .filter((block) => !['topnav', 'bottombar', 'footer'].includes(block.type) && block.visible !== false)
      .map((block) => block.id);
    assert(JSON.stringify(f05AfterReload.visibleIds) === JSON.stringify(f05RevisionOrder),
      'F05 intentionally restored older revision must also render its own saved block order');

    const reloadGuardPrevented = await evaluate(client, `(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    })()`);
    assert(reloadGuardPrevented === false, 'clean saved page must not keep the unsaved navigation guard after reload');
    await clickSelector(client, '#editor-block-editor-code .screen-order-v2-head');
    await waitForBrowser(client, `document.querySelector('#editor-block-settings-editor-code input[aria-label="구분 이름"]')?.value === ${JSON.stringify(persistedCodeLabel)}`, 'persisted code block custom label after reload');
    await waitForBrowser(client, `(document.querySelector('#editor-block-editor-code .screen-order-v2-title-wrap strong')?.textContent || '').includes(${JSON.stringify(persistedCodeLabel)})`, 'persisted screen-order code label after reload');
    assert(apiState.sessionCount >= 1, 'saved login session was not refreshed after reload');
    const desktopMetrics = await collectDesktopMetrics(client);
    assertDesktop(desktopMetrics);
    await capture(client, 'desktop-editor-reloaded');

    for (const desktopViewport of desktopMatrix) {
      await setViewport(client, desktopViewport.width, desktopViewport.height, false);
      await waitForBrowser(client, `!!document.querySelector('.builder-shell:not(.mobile-operations-shell)') && !!document.querySelector('.preview-workspace')`, `${desktopViewport.name} editor`);

      await clickSelector(client, '.editor-page-settings-button:nth-child(2)');
    await waitForBrowser(client, `!!document.querySelector('.page-global-options-card')`, 'narrow desktop page options');
    // The right panel must not consume the 390px phone, and its selected
    // controls must stay inside the inspector instead of clipping horizontally.
    const leftGeometry = await evaluate(client, `(() => {
      const rect = (el) => el?.getBoundingClientRect();
      const list = document.querySelector('.editor-composition-panel');
      const inspector = document.querySelector('.editor-properties-content');
      const properties = document.querySelector('.editor-properties-panel');
      const preview = document.querySelector('.preview-workspace');
      const phone = preview?.querySelector('.phone-frame');
      const style = inspector ? getComputedStyle(inspector) : null;
      return {
        list: rect(list)?.width,
        properties: rect(properties)?.width,
        inspectorInner: inspector?.clientWidth - parseFloat(style?.paddingLeft || '0')
          - parseFloat(style?.paddingRight || '0'),
        inspectorPadding: style?.paddingLeft,
        preview: rect(preview)?.width,
        phone: rect(phone)?.width,
        listSpills: (list?.scrollWidth || 0) > (list?.clientWidth || 0) + 2,
        inspectorSpills: (inspector?.scrollWidth || 0) > (inspector?.clientWidth || 0) + 2,
        editorScroll: getComputedStyle(document.querySelector('.work-panel')).overflowY,
        inspectorScroll: style?.overflowY,
        navigatorScroll: getComputedStyle(list.querySelector('.editor-composition-content')).overflowY,
        propertiesRight: rect(properties)?.right, propertiesLeft: rect(properties)?.left,
        phoneRight: rect(phone)?.right, phoneLeft: rect(phone)?.left, previewLeft: rect(preview)?.left,
      };
    })()`);
    const wideDesktop = desktopViewport.width >= 1280;
    const expectedTaskWidth = wideDesktop ? Math.min(448, Math.max(352, 0.28 * desktopViewport.width)) : Math.min(468, Math.max(402, 0.33 * desktopViewport.width));
    const expectedListWidth = wideDesktop ? Math.min(344, Math.max(264, 0.23 * desktopViewport.width)) : 0;
    assert(leftGeometry && !leftGeometry.listSpills && !leftGeometry.inspectorSpills
      && leftGeometry.inspectorInner >= 260
      && Math.abs(leftGeometry.properties - expectedTaskWidth) <= 4
      && leftGeometry.phone >= 392 && leftGeometry.preview >= desktopViewport.width - expectedTaskWidth - expectedListWidth - 3
      && leftGeometry.editorScroll === 'hidden'
      && leftGeometry.inspectorScroll === 'auto' && leftGeometry.navigatorScroll === 'auto'
      && parseFloat(leftGeometry.inspectorPadding) >= 16
      && leftGeometry.phoneLeft >= leftGeometry.propertiesRight + 2
      && leftGeometry.propertiesRight <= desktopViewport.width + 3
      && Math.abs(leftGeometry.list - expectedListWidth) <= 3,
      'selected properties must remain readable in their own panel without covering the real mobile canvas: '
        + JSON.stringify({ width: desktopViewport.width, leftGeometry }));

    const pageOptionsShellStyle = await evaluate(client, `(() => {
      const el = document.querySelector('.page-global-options-card');
      const style = getComputedStyle(el);
      return {
        padding: style.paddingTop,
        borderWidth: style.borderTopWidth,
        borderRadius: style.borderTopLeftRadius,
        background: style.backgroundColor,
      };
    })()`);
    assert(pageOptionsShellStyle?.padding === '0px', `page options shell padding drifted at desktop matrix width: ${JSON.stringify(pageOptionsShellStyle)}`);
    assert(pageOptionsShellStyle?.borderWidth === '0px', `page options shell border drifted at desktop matrix width: ${JSON.stringify(pageOptionsShellStyle)}`);
    assert(pageOptionsShellStyle?.borderRadius === '0px', `page options shell radius drifted at desktop matrix width: ${JSON.stringify(pageOptionsShellStyle)}`);
    await capture(client, 'desktop-narrow-1180-page-options');

    await openBlockSettings(client, 'editor-hero');
    await showBlockList(client);
    await waitForBrowser(client, `!!document.querySelector('.screen-order-v2-card')`, 'narrow desktop screen order');
    const screenOrderShellStyle = await evaluate(client, `(() => {
      const shell = document.querySelector('.screen-order-v2-card');
      const row = document.querySelector('.screen-order-v2-item');
      const add = document.querySelector('.fixed-add-dock .add-toggle');
      const style = getComputedStyle(shell);
      const rowStyle = row ? getComputedStyle(row) : null;
      const addStyle = add ? getComputedStyle(add) : null;
      return {
        padding: style.paddingTop,
        borderWidth: style.borderTopWidth,
        borderRadius: style.borderTopLeftRadius,
        background: style.backgroundColor,
        rowRadius: rowStyle?.borderTopLeftRadius || '',
        rowBorder: rowStyle?.borderTopWidth || '',
        addBackground: addStyle?.backgroundColor || '',
      };
    })()`);
    assert(screenOrderShellStyle?.padding === '0px' && screenOrderShellStyle?.borderWidth === '0px'
      && screenOrderShellStyle?.borderRadius === '0px', `screen order must retain a flat shell at every desktop width: ${JSON.stringify(screenOrderShellStyle)}`);
    assert(screenOrderShellStyle?.background === 'rgba(0, 0, 0, 0)', `screen order shell must not introduce another filled card: ${JSON.stringify(screenOrderShellStyle)}`);
    assert(screenOrderShellStyle?.rowRadius === (wideDesktop ? '8px' : '0px') && screenOrderShellStyle?.rowBorder === (wideDesktop ? '1px' : '0px'), `redesigned selection rows must retain their distinct shape at narrow widths: ${JSON.stringify(screenOrderShellStyle)}`);
    assert(screenOrderShellStyle?.addBackground === 'rgb(17, 122, 102)', `full-width block addition must retain the approved green primary surface: ${JSON.stringify(screenOrderShellStyle)}`);

      if (desktopViewport.width === 900 || desktopViewport.width === 1024) {
        await clickSelector(client, '#editor-block-editor-form .screen-order-v2-head');
        await waitForBrowser(client, `!!document.querySelector('#editor-block-settings-editor-form .form-question-title')`,
          'narrow inspector form question available');
        const firstQuestion = '#editor-block-settings-editor-form .form-question-title';
        if (!(await evaluate(client, `document.querySelector(${JSON.stringify(firstQuestion)})?.getAttribute('aria-expanded') === 'true'`))) {
          await clickSelector(client, firstQuestion);
        }
        await waitForBrowser(client,
          `!!document.querySelector('#editor-block-settings-editor-form .question-compact-row')`,
          'narrow inspector question controls expanded');
        const questionLayout = await evaluate(client, `(() => {
          const inspector = document.querySelector('.editor-inspector-panel');
          const row = document.querySelector('#editor-block-settings-editor-form .question-compact-row');
          const bounds = row?.getBoundingClientRect();
          const left = row?.children[0]?.getBoundingClientRect();
          const right = row?.children[1]?.getBoundingClientRect();
          const control = row?.querySelector('input,textarea,select')?.getBoundingClientRect();
          return {
            columns: getComputedStyle(row).gridTemplateColumns.trim().split(/\\s+/).length,
            rowWidth: bounds?.width,
            leftWidth: left?.width,
            leftRight: left?.right,
            rightLeft: right?.left,
            controlFits: !!control && control.left >= bounds.left - 1 && control.right <= bounds.right + 1,
            inner: inspector.clientWidth - parseFloat(getComputedStyle(inspector).paddingLeft)
              - parseFloat(getComputedStyle(inspector).paddingRight),
          };
        })()`);
        assert(questionLayout.controlFits && questionLayout.leftWidth >= 100
          && questionLayout.inner >= questionLayout.rowWidth
          && questionLayout.rightLeft >= questionLayout.leftRight - 1
          && [1, 2].includes(questionLayout.columns),
          'narrow inline form questions must preserve readable, nonoverlapping controls: '
            + JSON.stringify({ width:desktopViewport.width, questionLayout }));
        await capture(client, `inspector-form-width-${desktopViewport.width}`);
        await clickSelector(client, '#editor-block-editor-hero .screen-order-v2-head');
      }

      if (desktopViewport.width === 1180) {
        await clickSelector(client, '#editor-block-editor-text .screen-order-v2-head');
        await waitForBrowser(client, `!!document.querySelector('#editor-block-settings-editor-text .text-editor-flow')`, 'narrow desktop inline text editor');
        await clickSelector(client, '#editor-block-settings-editor-text [data-editor-tab-id=content]');
    const inlineDetailStyle = await evaluate(client, `(() => {
      const inline = document.querySelector('#editor-block-settings-editor-text');
      const anchor = inline?.querySelector('.block-editor-anchor-control');
      const label = inline?.querySelector('.editor-field-v2-label strong');
      const textarea = inline?.querySelector('.editor-field-v2 textarea');
      const design = inline?.querySelector('[data-editor-tab-id=design]');
      if (!inline || !anchor || !label || !textarea || !design) return null;
      const inlineStyle = getComputedStyle(inline);
      const anchorStyle = getComputedStyle(anchor);
      const labelStyle = getComputedStyle(label);
      const textareaStyle = getComputedStyle(textarea);

      return {
        inlineMarginTop: inlineStyle.marginTop,
        anchorColumns: anchorStyle.gridTemplateColumns,
        labelFontSize: labelStyle.fontSize,
        textareaFontSize: textareaStyle.fontSize,
        textareaLineHeight: textareaStyle.lineHeight,
        designHeight: Math.round(design.getBoundingClientRect().height),
      };
    })()`);
    assert(inlineDetailStyle?.inlineMarginTop === '0px', `inline editor top spacing drifted: ${JSON.stringify(inlineDetailStyle)}`);
    assert(parseFloat(inlineDetailStyle?.labelFontSize) >= 15, `inline editor labels must use readable shared sizing: ${JSON.stringify(inlineDetailStyle)}`);
    assert(parseFloat(inlineDetailStyle?.textareaFontSize) >= 16
      && parseFloat(inlineDetailStyle?.textareaLineHeight) >= 24, `inline editor text must remain readable: ${JSON.stringify(inlineDetailStyle)}`);
    assert(inlineDetailStyle?.designHeight >= 32, `text design disclosure must remain reachable: ${JSON.stringify(inlineDetailStyle)}`);
        await capture(client, 'desktop-narrow-1180-screen-order-detail');
      }

      if (desktopViewport.narrow) {
        await showBlockList(client);
        // D05: a row the user is already viewing must not make the stacked
        // preview scroll the outer page to the preview area.
        const beforeD05 = await evaluate(client, `(() => {
          // The previous viewport may already have selected the form row:
          // select a different row so this actually exercises a transition.
          const form = document.querySelector('#editor-block-editor-form');
          const candidate = form?.dataset.selected === 'true'
            ? document.querySelector('#editor-block-editor-hero') : form;
          const row = candidate?.querySelector('.screen-order-v2-head');
          if (!row) return null;
          row.scrollIntoView({ behavior: 'instant', block: 'center' });
          const before = document.scrollingElement?.scrollTop ?? window.scrollY;
          row.click();
          return { before, viewport: innerWidth, itemId: candidate.id };
        })()`);
        assert(beforeD05 && beforeD05.viewport === desktopViewport.width, 'D05 stacked editor row click setup failed');
        await waitForBrowser(client,
          `document.getElementById(${JSON.stringify(beforeD05.itemId)})?.dataset.selected === 'true'`,
          `D05 narrow desktop row selection ${desktopViewport.width}px`);
        await wait(160);
        const focusedSettings = await evaluate(client, `(() => {
          const heading = document.querySelector('.screen-order-v2-settings-title h2');
          const rect = heading?.getBoundingClientRect();
          return { focused: document.activeElement === document.querySelector('.screen-order-v2-settings-title h2'), top: rect?.top, bottom: rect?.bottom, height: innerHeight };
        })()`);
        assert(focusedSettings.focused && focusedSettings.top >= 0 && focusedSettings.bottom <= focusedSettings.height,
          `selected settings heading must remain visible at ${desktopViewport.width}px: ${JSON.stringify(focusedSettings)}`);
        const matrixMetrics = await collectNarrowDesktopMetrics(client);
        assertNarrowDesktop(matrixMetrics, desktopViewport.width);
      } else {
        const matrixMetrics = await collectDesktopMetrics(client);
        assertDesktop(matrixMetrics);
      }
      await assertEditorHeader(client, `stage5 header ${desktopViewport.width}px`);
      await capture(client, `desktop-matrix-${desktopViewport.width}`);
    }

    // P9-3: 200% desktop zoom is represented by the halved CSS viewport while
    // keeping a fine-pointer desktop input mode. Builder/settings must remain usable
    // instead of being replaced by the mobile operations-only surface.
    for (const zoomViewport of zoom200Matrix) {
      await setViewport(client, zoomViewport.width, zoomViewport.height, false);
      await waitForBrowser(client, `!!document.querySelector('.builder-shell.edit-mode-shell:not(.mobile-operations-shell)') && !!document.querySelector('.preview-workspace')`, `${zoomViewport.name} editor reflow`);

      await waitForBrowser(client, `document.querySelector('.edit-layout')?.dataset.editorDensity === 'compact'`, 'zoom keeps the current editing task available');
      await evaluate(client, "document.querySelector('.editor-workflow-compact-switch button:first-child')?.click()");
      await waitForBrowser(client, `document.querySelector('.edit-layout')?.dataset.task === 'page' && !!document.querySelector('.phone-frame')?.getClientRects().length`, 'explicit page selection at zoom');
      const zoomMetrics = await collectNarrowDesktopMetrics(client);
      assertNarrowDesktop(zoomMetrics, zoomViewport.width);

      const zoomChrome = await evaluate(client, `(() => {
        const rect = (element) => {
          if (!element) return null;
          const box = element.getBoundingClientRect();
          return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
        };
        const dock = document.querySelector('.fixed-add-dock');
        const add = document.querySelector('.fixed-add-dock .add-toggle');
        const header = document.querySelector('.panel-header');
        const actions = [...document.querySelectorAll('.panel-actions button')].map(rect);
        const dockStyle = dock ? getComputedStyle(dock) : null;
        return {
          dock: rect(dock),
          add: rect(add),
          header: rect(header),
          actions,
          dockPosition: dockStyle?.position || '',
          bodyOverflowX: getComputedStyle(document.body).overflowX,
          bodyOverflowY: getComputedStyle(document.body).overflowY,
        };
      })()`);

      assertInsideViewport(zoomChrome.dock, zoomViewport.width, `${zoomViewport.name} add dock`);
      assertInsideViewport(zoomChrome.add, zoomViewport.width, `${zoomViewport.name} add button`);
      assertInsideViewport(zoomChrome.header, zoomViewport.width, `${zoomViewport.name} panel header`);
      zoomChrome.actions.forEach((action, index) => assertInsideViewport(action, zoomViewport.width, `${zoomViewport.name} header action ${index + 1}`));
      assert(zoomChrome.dockPosition !== 'fixed', `${zoomViewport.name} add dock must not become a viewport-fixed overlap: ${zoomChrome.dockPosition}`);
      assert(['auto', 'hidden'].includes(zoomChrome.bodyOverflowX), `${zoomViewport.name} body horizontal overflow mode is unexpected: ${zoomChrome.bodyOverflowX}`);
      assert(['auto', 'visible'].includes(zoomChrome.bodyOverflowY), `${zoomViewport.name} body must stay vertically reachable: ${zoomChrome.bodyOverflowY}`);
      await assertEditorHeader(client, `stage5 header ${zoomViewport.name}`);
      await capture(client, zoomViewport.name);
    }

    // Settings must also reflow at the 200% equivalent viewport without page-level
    // horizontal scrolling or a clipped active panel.
    await setViewport(client, 640, 400, false);
    await clickButtonByText(client, '.top-tabs', '설정');
    await waitForBrowser(client, `!!document.querySelector('.builder-shell.settings-workspace-shell:not(.mobile-operations-shell) .settings-v3-root')`, 'zoom-200 settings workspace');
    await clickButtonByText(client, '.settings-v3-sidebar', 'SEO 설정');
    await waitForBrowser(client, `(document.querySelector('#settings-active-title')?.textContent || '').includes('SEO')`, 'zoom-200 SEO settings section');

    const zoomSettings = await evaluate(client, `(() => {
      const rect = (element) => {
        if (!element) return null;
        const box = element.getBoundingClientRect();
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
      };
      const sidebar = document.querySelector('.settings-v3-sidebar');
      const main = document.querySelector('.settings-v3-main');
      const panel = document.querySelector('#settings-active-panel');
      const content = document.querySelector('.settings-v3-content-wrap');
      return {
        innerWidth,
        bodyScrollWidth: document.body?.scrollWidth || 0,
        documentScrollWidth: document.documentElement?.scrollWidth || 0,
        sidebar: rect(sidebar),
        main: rect(main),
        panel: rect(panel),
        content: rect(content),
        sidebarOverflowX: sidebar ? getComputedStyle(sidebar).overflowX : '',
        rootColumns: getComputedStyle(document.querySelector('.settings-v3-root')).gridTemplateColumns,
      };
    })()`);
    assert(zoomSettings.bodyScrollWidth <= 643, `zoom-200 settings body overflow: ${zoomSettings.bodyScrollWidth}`);
    assert(zoomSettings.documentScrollWidth <= 643, `zoom-200 settings document overflow: ${zoomSettings.documentScrollWidth}`);
    assertInsideViewport(zoomSettings.sidebar, 640, 'zoom-200 settings sidebar');
    assertInsideViewport(zoomSettings.main, 640, 'zoom-200 settings main');
    assertInsideViewport(zoomSettings.panel, 640, 'zoom-200 settings active panel');
    assertInsideViewport(zoomSettings.content, 640, 'zoom-200 settings content');
    assert(String(zoomSettings.rootColumns || '').trim().split(/\s+/).length === 1, `zoom-200 settings must collapse to one column: ${zoomSettings.rootColumns}`);
    assert(zoomSettings.sidebarOverflowX === 'auto', `zoom-200 settings nav should scroll internally instead of clipping the page: ${zoomSettings.sidebarOverflowX}`);
    await capture(client, 'zoom-200-settings');

    await setViewport(client, 1440, 960, false);
    await clickButtonByText(client, '.top-tabs', '편집');
    await waitForBrowser(client, `!!document.querySelector('.builder-shell.edit-mode-shell:not(.mobile-operations-shell)')`, 'desktop editor restored after zoom audit');

    for (let index = 0; index < mobileViewports.length; index += 1) {
      const viewport = mobileViewports[index];
      const keyboardViewport = mobileKeyboardViewports[index];
      await setViewport(client, viewport.width, viewport.height, true);
      await waitForBrowser(client, `!!document.querySelector('.builder-shell.mobile-operations-shell') && !!document.querySelector('.mobile-operations-header')`, `${viewport.name} operations view`);
      const metrics = await collectMobileMetrics(client);
      assertMobile(metrics, viewport);
      await capture(client, viewport.name);

      await focusSelector(client, '.inbox-ops-search input');
      await setViewport(client, keyboardViewport.width, keyboardViewport.height, true);
      await waitForBrowser(client, `!!document.querySelector('.builder-shell.mobile-operations-shell') && document.activeElement === document.querySelector('.inbox-ops-search input')`, `${keyboardViewport.name} focused search`);
      const keyboardMetrics = await evaluate(client, `(() => {
        const rect = (element) => {
          if (!element) return null;
          const box = element.getBoundingClientRect();
          return { top: box.top, bottom: box.bottom, left: box.left, right: box.right, width: box.width, height: box.height };
        };
        const input = document.querySelector('.inbox-ops-search input');
        const workPanel = document.querySelector('.work-panel');
        const tabs = document.querySelector('.top-tabs');
        const rootStyle = getComputedStyle(document.documentElement);
        const fixedOverlap = [...document.querySelectorAll('body *')].some((element) => {
          if (element === input || element.contains(input)) return false;
          const style = getComputedStyle(element);
          if (style.position !== 'fixed' || style.visibility === 'hidden' || style.display === 'none') return false;
          const box = element.getBoundingClientRect();
          const target = input.getBoundingClientRect();
          return box.width > 0 && box.height > 0
            && box.left < target.right && box.right > target.left
            && box.top < target.bottom && box.bottom > target.top;
        });
        return {
          innerHeight,
          visualHeight: Math.round(window.visualViewport?.height || innerHeight),
          cssVisualHeight: parseFloat(rootStyle.getPropertyValue('--pagero-visual-viewport-height')) || 0,
          input: rect(input),
          tabs: rect(tabs),
          workPanelScrollPaddingBottom: parseFloat(getComputedStyle(workPanel).scrollPaddingBottom) || 0,
          active: document.activeElement === input,
          fixedOverlap,
        };
      })()`);
      assert(keyboardMetrics.active, `${keyboardViewport.name} input focus was lost after viewport shrink`);
      assert(keyboardMetrics.input?.top >= -2 && keyboardMetrics.input?.bottom <= keyboardMetrics.innerHeight + 2, `${keyboardViewport.name} focused input is obscured: ${JSON.stringify(keyboardMetrics)}`);
      assert(keyboardMetrics.tabs?.bottom <= keyboardMetrics.input?.top + 2, `${keyboardViewport.name} sticky tabs overlap focused input: ${JSON.stringify(keyboardMetrics)}`);
      assert(!keyboardMetrics.fixedOverlap, `${keyboardViewport.name} fixed UI overlaps focused input`);
      assert(keyboardMetrics.workPanelScrollPaddingBottom >= 96, `${keyboardViewport.name} lacks keyboard-safe scroll padding: ${JSON.stringify(keyboardMetrics)}`);
      assert(Math.abs(keyboardMetrics.cssVisualHeight - keyboardMetrics.visualHeight) <= 2, `${keyboardViewport.name} visual viewport CSS var is stale: ${JSON.stringify(keyboardMetrics)}`);
      await capture(client, keyboardViewport.name);
    }


    qaStep('ED-R11 cross-tab conflict regression');
    // ED-R11: two real Chrome tabs use one simulated server state.
    await setViewport(client, 1440, 960, false);
    await waitForBrowser(client, "!!document.querySelector('.builder-shell:not(.mobile-operations-shell)')", 'tab A desktop editor');
    await clickButtonByText(client, '.top-tabs', '편집');
    await waitForBrowser(client, "!!document.querySelector('#editor-block-editor-hero')", 'tab A hero block');
    const twoTabHeroInput = '#editor-block-settings-editor-hero textarea[placeholder="핵심 제목을 입력하세요"]';
    if (!await evaluate(client, "!!document.querySelector(" + JSON.stringify(twoTabHeroInput) + ")")) {
      await clickSelector(client, '#editor-block-editor-hero .screen-order-v2-head');
    }
    await waitForBrowser(client, "!!document.querySelector(" + JSON.stringify(twoTabHeroInput) + ")", 'tab A hero input');

    const newTarget = await client.send('Target.createTarget', { url: 'about:blank' });
    assert(newTarget.targetId, 'real second Chrome tab must open');
    const openTabs = await fetchJson('http://127.0.0.1:' + debugPort + '/json/list');
    const secondTarget = openTabs.find((item) => item.id === newTarget.targetId && item.webSocketDebuggerUrl);
    assert(secondTarget, 'Chrome must expose the second tab CDP target');
    secondClient = createCdp(secondTarget.webSocketDebuggerUrl);
    secondClient.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      browserErrors.push(exceptionDetails?.exception?.description || exceptionDetails?.text || 'Second-tab browser exception');
    });
    await secondClient.send('Page.enable');
    secondClient.on('Page.javascriptDialogOpening', (dialog) => {
      if (dialog.type === 'beforeunload') {
        secondClient.send('Page.handleJavaScriptDialog', { accept: true }).catch((error) => {
          browserErrors.push('second tab beforeunload handling: ' + error.message);
        });
      }
    });
    await secondClient.send('Runtime.enable');
    await secondClient.send('Network.enable');
    await secondClient.send('Fetch.enable', { patterns: [{ urlPattern: '*://*/*', requestStage: 'Request' }] });
    createApiMock(secondClient, apiState);
    await secondClient.send('Page.navigate', { url: origin + '/app' });
    await waitForBrowser(secondClient, "!!document.querySelector('.builder-shell:not(.mobile-operations-shell)') && !!document.querySelector('#editor-block-editor-hero')", 'tab B authenticated editor');
    await waitForBrowser(secondClient, "(document.querySelector('.phone-frame')?.innerText || '').includes(" + JSON.stringify(finalHeroTitle) + ")", 'tab B server snapshot');

    apiState.strictRevisionCheck = true;
    const tabASuccessTitle = 'ED-R11 A탭 최신 서버 발행';
    const tabBLocalTitle = 'ED-R11 B탭 미발행 변경';
    if (!await evaluate(secondClient, "!!document.querySelector(" + JSON.stringify(twoTabHeroInput) + ")")) {
      await clickSelector(secondClient, '#editor-block-editor-hero .screen-order-v2-head');
    }
    await waitForBrowser(secondClient, "!!document.querySelector(" + JSON.stringify(twoTabHeroInput) + ")", 'tab B hero input');
    await setInputValue(secondClient, twoTabHeroInput, tabBLocalTitle);
    await waitForBrowser(secondClient, "(document.querySelector('.phone-frame')?.innerText || '').includes(" + JSON.stringify(tabBLocalTitle) + ")", 'tab B local stale edit');

    await setInputValue(client, twoTabHeroInput, tabASuccessTitle);
    await waitForBrowser(client, "(document.querySelector('.phone-frame')?.innerText || '').includes(" + JSON.stringify(tabASuccessTitle) + ")", 'tab A local edit');
    await clickSelector(client, '.panel-actions .primary-btn');
    await waitForState(() => apiState.saveCount === 4, 'tab A newer publish');
    await waitForBrowser(client, "(document.querySelector('.panel-actions .primary-btn')?.textContent || '').includes('발행됨')", 'tab A scoped save success');
    await waitForBrowser(client, `document.querySelector('.panel-actions .primary-btn')?.dataset.publicState === 'published'
      && document.querySelector('.panel-actions .primary-btn')?.dataset.draftState === 'published'`,
      'UX-034 published current page displays independent editor and public success');
    await capture(client, 'publish-action-current-page');
    assert(apiState.currentPage.blocks.find((block) => block.id === 'editor-hero')?.s?.title === tabASuccessTitle, 'tab A must become authoritative');

    await clickSelector(secondClient, '.panel-actions .primary-btn');
    await waitForState(() => apiState.revisionConflictCount >= 1, 'tab B stale publish denied');
    await waitForBrowser(secondClient, "!!document.querySelector('.page-conflict-modal[role=dialog]')", 'tab B conflict dialog');
    assert(apiState.saveCount === 4, 'tab B conflict must not count as persisted save');
    assert(apiState.currentPage.blocks.find((block) => block.id === 'editor-hero')?.s?.title === tabASuccessTitle, 'stale tab B must not overwrite A');
    assert(await evaluate(secondClient, "(document.querySelector('.phone-frame')?.innerText || '').includes(" + JSON.stringify(tabBLocalTitle) + ")"), 'tab B local unsaved work must survive conflict');
    await capture(secondClient, 'editor-two-tab-conflict');

    // A real 409 must preserve an isolated browser draft, not merely leave
    // the unsaved text visible in the current React state.
    const conflictDraftBeforeReload = await evaluate(secondClient, `(() => {
      const raw = Object.keys(localStorage).filter((key) => key.includes(':page-conflict-draft:'));
      return raw.some((key) => (localStorage.getItem(key) || '').includes('ED-R11 B탭 미발행 변경'));
    })()`);
    assert(conflictDraftBeforeReload, 'B conflict snapshot must survive in browser localStorage');

    // ED-R11-2: Reload the stale editor and explicitly recover the orphaned
    // per-tab draft. The other tab's latest server revision must stay intact.
    await secondClient.send('Page.reload');
    await waitForBrowser(secondClient, `!!document.querySelector('.builder-shell:not(.mobile-operations-shell)')`, 'tab B reload after conflict');
    await waitForBrowser(secondClient, `!!document.querySelector('.confirm-modal[role="dialog"]') && (document.querySelector('.confirm-modal')?.innerText || '').includes('임시 편집본')`, 'B recovery dialog after reload');
    await clickSelector(secondClient, '.confirm-modal .confirm-primary');
    await waitForBrowser(secondClient, `(document.querySelector('.phone-frame')?.innerText || '').includes(${JSON.stringify(tabBLocalTitle)})`, 'B local work recovered after reload');
    assert(apiState.saveCount === 4, 'restoring a conflict draft must not auto-publish');
    const recoveredDraftUnsavedGuard = await evaluate(secondClient, `(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    })()`);
    assert(recoveredDraftUnsavedGuard, 'recovered draft must remain protected until explicitly published');

    // A publishes again after B's recovery, so B's restored work is stale.
    const tabASecondTitle = 'ED-R11 A탭 다시 발행한 최신본';
    await setInputValue(client, twoTabHeroInput, tabASecondTitle);
    await waitForBrowser(client, `(document.querySelector('.phone-frame')?.innerText || '').includes(${JSON.stringify(tabASecondTitle)})`, 'tab A second edit');
    await clickSelector(client, '.panel-actions .primary-btn');
    await waitForState(() => apiState.saveCount === 5, 'tab A second publish');

    if (!await evaluate(secondClient, `!!document.querySelector(${JSON.stringify(twoTabHeroInput)})`)) {
      await clickSelector(secondClient, '#editor-block-editor-hero .screen-order-v2-head');
    }
    await clickSelector(secondClient, '.panel-actions .primary-btn');
    await waitForState(() => apiState.revisionConflictCount === 2, 'recovered B draft is stale again');
    await waitForBrowser(secondClient, `!!document.querySelector('.page-conflict-modal[role="dialog"]')`, 'B second conflict');
    await clickButtonByText(secondClient, '.page-conflict-actions', '최신본 불러오기');
    await waitForBrowser(secondClient, `(document.querySelector('.phone-frame')?.innerText || '').includes(${JSON.stringify(tabASecondTitle)})`, 'B explicitly adopts A latest');
    assert(apiState.saveCount === 5, 'adopting latest server version must not publish');
    const latestLoadGuard = await evaluate(secondClient, `(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    })()`);
    assert(!latestLoadGuard, 'choosing server latest must clear unsaved navigation guard');
    const archivedConflictSnapshot = await evaluate(secondClient, `Object.keys(localStorage).some((key) =>
      key.includes(':page-conflict-draft:') &&
      (localStorage.getItem(key) || '').includes('ED-R11 B탭 미발행 변경')
    )`);
    assert(archivedConflictSnapshot, 'explicit latest choice must not delete recoverable conflict snapshot');

    // ED-R11-3: user explicitly selects "my work" after another conflicting
    // save. The local page must be rebased to the newest server revision before
    // overwrite, and successful resolution must leave a clean page.
    const tabBFinalTitle = 'ED-R11 B탭 충돌 해결 재발행';
    const tabAThirdTitle = 'ED-R11 A탭 세 번째 최신본';
    await setInputValue(secondClient, twoTabHeroInput, tabBFinalTitle);
    await waitForBrowser(secondClient, `(document.querySelector('.phone-frame')?.innerText || '').includes(${JSON.stringify(tabBFinalTitle)})`, 'B final work before conflict');
    await setInputValue(client, twoTabHeroInput, tabAThirdTitle);
    await waitForBrowser(client, `(document.querySelector('.phone-frame')?.innerText || '').includes(${JSON.stringify(tabAThirdTitle)})`, 'A third work before publish');
    await clickSelector(client, '.panel-actions .primary-btn');
    await waitForState(() => apiState.saveCount === 6, 'A third publish');
    await clickSelector(secondClient, '.panel-actions .primary-btn');
    await waitForState(() => apiState.revisionConflictCount === 3, 'B third stale write rejected');
    await waitForBrowser(secondClient, `!!document.querySelector('.page-conflict-modal[role="dialog"]')`, 'B third conflict dialog');
    await clickButtonByText(secondClient, '.page-conflict-actions', '내 작업으로 저장');
    await waitForState(() => apiState.saveCount === 7, 'B user-approved overwrite publishes');
    await waitForBrowser(secondClient, `!document.querySelector('.page-conflict-modal[role="dialog"]')`, 'B conflict dialog closes after verified save');
    assert(apiState.currentPage.blocks.find((block) => block.id === 'editor-hero')?.s?.title === tabBFinalTitle, 'B approved overwrite must become authoritative');
    await waitForBrowser(secondClient, `(document.querySelector('.phone-frame')?.innerText || '').includes(${JSON.stringify(tabBFinalTitle)})`, 'B editor reads its approved publication');
    const overwriteGuard = await evaluate(secondClient, `(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    })()`);
    assert(!overwriteGuard, 'verified overwrite must clear unsaved navigation guard');
    await capture(secondClient, 'editor-two-tab-conflict-recovered-and-published');




    // Separate 36-block fixture; its private mock never changes the main
    // regression's published snapshots or live user data.
    const longTarget = await client.send('Target.createTarget', { url: 'about:blank' });
    const longTargets = await fetchJson('http://127.0.0.1:' + debugPort + '/json/list');
    const longEndpoint = longTargets.find((item) => item.id === longTarget.targetId && item.webSocketDebuggerUrl);
    assert(longEndpoint, 'long-page Chrome target must be available');
    longPageClient = createCdp(longEndpoint.webSocketDebuggerUrl);
    longPageClient.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      browserErrors.push(exceptionDetails?.exception?.description || exceptionDetails?.text || 'Long-page browser exception');
    });
    await longPageClient.send('Page.enable');
    longPageClient.on('Page.javascriptDialogOpening', (dialog) => {
      if (dialog.type === 'beforeunload') longPageClient.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
    });
    await longPageClient.send('Runtime.enable');
    await longPageClient.send('Network.enable');
    await longPageClient.send('Fetch.enable', { patterns: [{ urlPattern: '*://*/*', requestStage: 'Request' }] });
    const longState = createApiMock(longPageClient);
    const longPage = createQaPage();
    longPage.id = 'editor-longpage-e2e';
    longPage.slug = 'editor-long-e2e';
    const svg = (color) => 'data:image/svg+xml,' + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><rect width="240" height="160" fill="' + color + '"/></svg>');
    const longBlocks = Array.from({ length: 26 }, (_, index) => ({
      id: 'editor-long-' + index, type: 'text', visible: true,
      s: { title: '긴 페이지 섹션 ' + (index + 1), body: '상세 안내 ' + index,
        layout: 'card', align: 'left', size: 'medium' },
    }));
    const galleryBlock = { id: 'editor-gallery', type: 'image', visible: true,
      s: { mode: 'gallery', galleryLayout: 'grid', galleryGridCount: 4,
        gallery: [svg('#2563eb'), '', svg('#0f766e')], rounded: false } };
    const linksBlock = { id: 'editor-links', type: 'links', visible: true,
      s: { title: '연락 방법', layout: 'list', items: [
        { id: 'editor-link-a', label: '공식 안내', target: 'url', url: 'https://example.com/info' },
        { id: 'editor-link-b', label: '전화 문의', target: 'phone', url: 'tel:01000000000' },
      ] } };
    longPage.blocks.splice(longPage.blocks.length - 2, 0, ...longBlocks, galleryBlock, linksBlock);
    longState.currentPage = longPage;

    await setViewport(longPageClient, 1672, 941, false);
    await longPageClient.send('Page.navigate', { url: origin + '/app' });
    await waitForBrowser(longPageClient,
      "document.querySelectorAll('.screen-order-v2-list .screen-order-v2-item').length >= 32 && !!document.querySelector('.phone-frame #block-editor-gallery')",
      'Chrome renders 30+ mixed blocks in editable phone and composition');
    await clickSelector(longPageClient, '.phone-frame #block-editor-gallery [data-preview-gallery-index="2"] img');
    const galleryRow = '#editor-block-settings-editor-gallery .image-editor-flow .editor-list-v2-items > .editor-list-item-v2:nth-child(3)';
    await waitForBrowser(longPageClient,
      'document.activeElement === document.querySelector(' + JSON.stringify(galleryRow + ' .image-input-upload-action') + ')',
      'third raw gallery slot focuses correct uploader despite blank second slot');
    const galleryFileStubbed = await evaluate(longPageClient, '(() => { const input = document.querySelector('
      + JSON.stringify(galleryRow + ' input[type="file"]')
      + '); if (!input) return false; window.__galleryPickerCount = 0; input.click = () => { window.__galleryPickerCount++; }; return true; })()');
    assert(galleryFileStubbed, 'gallery slot must reuse existing file input');
    await clickSelector(longPageClient, '.phone-frame #block-editor-gallery [data-preview-gallery-index="2"] button.editor-preview-image-replace');
    assert(await evaluate(longPageClient, 'window.__galleryPickerCount === 1'),
      'selected gallery image directly opens its own uploader');
    assert(longState.saveCount === 0, 'gallery selection must not publish');

    await evaluate(longPageClient,
      'window.__longExternalOpens = 0; window.__oldLongOpen = window.open; window.open = () => { window.__longExternalOpens++; };');
    await clickSelector(longPageClient, '.phone-frame #block-editor-links button[data-preview-link-index="1"]');
    const linkLabel = '#editor-block-settings-editor-links input[data-link-item-label-index="1"]';
    await waitForBrowser(longPageClient,
      'document.activeElement === document.querySelector(' + JSON.stringify(linkLabel) + ')',
      'second link preview focuses its own Inspector input');
    assert(await evaluate(longPageClient, 'window.__longExternalOpens === 0'), 'editor link must not navigate or dial');
    await setInputValue(longPageClient, linkLabel, '전화 문의 바로가기');
    await waitForBrowser(longPageClient,
      'document.querySelector(' + JSON.stringify('.phone-frame #block-editor-links button[data-preview-link-index="1"] b')
      + ')?.textContent === "전화 문의 바로가기"', 'link label change appears in 390px preview');
    const linkTarget = '#editor-block-settings-editor-links .link-editor-panel-v3 .target-control-v3';
    await waitForBrowser(longPageClient, '!!document.querySelector(' + JSON.stringify(linkTarget) + ')',
      'link target options open with label');
    assert(await evaluate(longPageClient,
      'document.querySelector(' + JSON.stringify(linkTarget + ' .target-mode-tabs button:nth-child(3)')
      + ')?.getAttribute("aria-pressed") === "true"'), 'phone mode stays selected');
    await clickSelector(longPageClient, linkTarget + ' .target-mode-tabs button:nth-child(2)');
    await waitForBrowser(longPageClient,
      'document.querySelector(' + JSON.stringify(linkTarget + ' .target-mode-tabs button:nth-child(2)')
      + ')?.getAttribute("aria-pressed") === "true"', 'link switches to URL mode');
    await clickSelector(longPageClient, linkTarget + ' .target-mode-tabs button:nth-child(3)');
    await setInputValue(longPageClient, linkLabel, '전화 문의');
    await waitForBrowser(longPageClient,
      'document.querySelector(' + JSON.stringify('.phone-frame #block-editor-links button[data-preview-link-index="1"] b')
      + ')?.textContent === "전화 문의"', 'link label restores original');
    assert(longState.saveCount === 0 && await evaluate(longPageClient, 'window.__longExternalOpens === 0'),
      'preview links never publish or navigate');
    await evaluate(longPageClient, 'window.open = window.__oldLongOpen; delete window.__oldLongOpen;');

    await clickSelector(longPageClient, '#editor-block-editor-long-25 .screen-order-v2-head');
    await waitForBrowser(longPageClient,
      "!!document.querySelector('#editor-block-settings-editor-long-25')",
      'deep selected text Inspector remains editable');
    const longMetrics = await evaluate(longPageClient, '(() => {'
      + ' const frame = document.querySelector(".phone-frame");'
      + ' const selected = frame?.querySelector("#block-editor-long-25");'
      + ' const preview = frame?.querySelector(".landing-page");'
      + ' return { count: document.querySelectorAll(".screen-order-v2-list .screen-order-v2-item").length,'
      + ' previewCount: frame?.querySelectorAll(".landing-content > [id^=block-]").length,'
      + ' selected: !!selected?.classList.contains("preview-selected-block"),'
      + ' scrollTop: preview?.scrollTop || 0, width: preview?.clientWidth || 0,'
      + ' overflow: document.documentElement.scrollWidth - innerWidth }; })()');
    assert(longMetrics.count >= 32 && longMetrics.previewCount >= 30 && longMetrics.selected
      && longMetrics.scrollTop > 0 && Math.abs(longMetrics.width - 390) <= 1 && longMetrics.overflow <= 3,
      'deep selection stays visible in one 390px phone without page horizontal overflow: ' + JSON.stringify(longMetrics));
    // On a 36-block real page, editing a deep block keeps list and settings
    // as independent scroll regions and never moves the live phone.
    const longScroll = await evaluate(longPageClient, `(() => {
      const list = document.querySelector('.editor-composition-content');
      const properties = document.querySelector('.editor-properties-content');
      const composition = document.querySelector('.editor-composition-panel');
      const settings = document.querySelector('#editor-block-settings-editor-long-25 .block-editor-v2');
      const outer = document.querySelector('.work-panel');
      if (!list || !properties || !composition || !settings || !outer) return null;
      const oldHeight = settings.style.minHeight;
      const oldList = list.scrollTop;
      const oldProperties = properties.scrollTop;
      let metrics;
      try {
        settings.style.minHeight = '1200px';
        list.scrollTop = Math.max(oldList, 240);
        const beforeProperties = list.scrollTop;
        properties.scrollTop = 250;
        const footer = composition.querySelector('.editor-composition-footer');
        metrics = {
          navigatorOverflowY: getComputedStyle(list).overflowY,
          inspectorOverflowY: getComputedStyle(properties).overflowY,
          blockSettingsOverflowY: getComputedStyle(settings).overflowY,
          workOverflowY: getComputedStyle(outer).overflowY,
          navigatorScrollTop: list.scrollTop,
          inspectorScrollTop: properties.scrollTop,
          independent: list.scrollTop === beforeProperties,
          insideInspector: properties.contains(settings),
          duplicateCount: document.querySelectorAll('#editor-block-settings-editor-long-25').length,
          outerTop: outer.scrollTop,
          footerVisible: Math.abs(footer.getBoundingClientRect().bottom - composition.getBoundingClientRect().bottom) <= 2,
        };
      } finally {
        settings.style.minHeight = oldHeight;
        list.scrollTop = oldList;
        properties.scrollTop = oldProperties;
      }
      return metrics;
    })()`);
    assert(longScroll?.navigatorOverflowY === 'auto'
      && longScroll.inspectorOverflowY === 'auto'
      && longScroll.blockSettingsOverflowY === 'visible'
      && longScroll.workOverflowY === 'hidden'
      && longScroll.navigatorScrollTop >= 240 && longScroll.inspectorScrollTop > 0
      && longScroll.independent && longScroll.insideInspector && longScroll.duplicateCount === 1
      && longScroll.footerVisible && longScroll.outerTop === 0,
      '36-block page must keep a scrollable navigator and independent selected editor: '
        + JSON.stringify(longScroll));
    await capture(longPageClient, 'editor-vnext-36-blocks-1672');
    await setViewport(longPageClient, 900, 780, false);
    await showBlockList(longPageClient);
    await waitForBrowser(longPageClient,
      "!!document.querySelector('.phone-frame #block-editor-long-25')",
      'narrow desktop retains 36-block mobile preview');
    const narrow = await evaluate(longPageClient, '(() => {'
      + ' const frame = document.querySelector(".phone-frame .landing-page");'
      + ' return { width: frame?.clientWidth, overflow: document.documentElement.scrollWidth - innerWidth,'
      + ' selected: !!document.querySelector("#editor-block-editor-long-25[data-selected=true]") }; })()');
    assert(Math.abs(narrow.width - 390) <= 1 && narrow.overflow <= 3 && narrow.selected,
      '900px long page preserves 390px preview and selected block identity: ' + JSON.stringify(narrow));
    const narrowScroll = await evaluate(longPageClient, `(() => {
      const list = document.querySelector('.editor-composition-content');
      const inspector = document.querySelector('.editor-properties-content');
      const footer = document.querySelector('.editor-composition-footer');
      const panel = document.querySelector('.editor-composition-panel');
      return {
        listHeight: list?.clientHeight,
        listScrollHeight: list?.scrollHeight,
        listOverflowY: list ? getComputedStyle(list).overflowY : '',
        inspectorOverflowY: inspector ? getComputedStyle(inspector).overflowY : '',
        footerPinned: !!footer && !!panel
          && Math.abs(footer.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom) <= 2,
      };
    })()`);
    assert(narrowScroll.listHeight > 150 && narrowScroll.listScrollHeight > narrowScroll.listHeight
      && narrowScroll.listOverflowY === 'auto'
      && narrowScroll.inspectorOverflowY === 'auto' && narrowScroll.footerPinned,
      '900px long page keeps block navigator and inspector independently reachable: ' + JSON.stringify(narrowScroll));
    await capture(longPageClient, 'editor-vnext-36-blocks-900');
    // Shared SPA bootstrap requests AdSense and Pretendard even before a
    // block is edited; the CDP mock blocks both remote resources. This test
    // must reject *new* outbound destinations, not confuse existing shell
    // assets with link-click navigation caused by this editor patch.
    const unrelatedShellAssets = longState.externalRequests.filter((url) =>
      url.startsWith('https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=')
      || url === 'https://cdn.jsdelivr.net/gh/orioncactus/pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css'
    );
    const unexpectedExternal = longState.externalRequests.filter((url) => !unrelatedShellAssets.includes(url));
    assert(longState.saveCount === 0 && longState.unexpectedApis.length === 0
      && unexpectedExternal.length === 0 && !longState.interceptError,
      'long-page flow must not save or navigate outside known bootstrap assets: '
      + JSON.stringify({ saves: longState.saveCount, unexpected: longState.unexpectedApis,
        unexpectedExternal, shellAssetsBlocked: unrelatedShellAssets.length,
        interceptError: longState.interceptError?.message }));

    assert(!apiState.interceptError, `API interception failed: ${apiState.interceptError?.message || apiState.interceptError}`);
    assert(apiState.unexpectedApis.length === 0, `Unexpected API requests: ${apiState.unexpectedApis.join(', ')}`);
    if (browserErrors.length) {
      // Diagnostic only on regression failure: map the first minified stack
      // frame back to its surrounding public frontend bundle source.
      const firstFrame = browserErrors[0].match(/(https?:\/\/[^\s)]+\.js):(\d+):(\d+)/);
      if (firstFrame) {
        const [,, lineText, columnText] = firstFrame;
        const bundleExcerpt = await evaluate(client, `(async () => {
          const raw = await fetch(${JSON.stringify(firstFrame[1])}).then((response) => response.text());
          const scriptLine = raw.split(String.fromCharCode(10))[${Number(lineText) - 1}] || '';
          return scriptLine.slice(Math.max(0, ${Number(columnText)} - 320), ${Number(columnText)} + 400);
        })()`);
        console.error('ED-R11 browser exception bundle excerpt:', bundleExcerpt);
      }
    }
    assert(browserErrors.length === 0, `Browser exceptions: ${browserErrors.join('\n')}`);

    console.log(JSON.stringify({
      ok: true,
      scope: 'authenticated-editor-browser-regression',
      stageOneBlockList: stageOneList,
      stageTwoSettings,
      stageThreePageSettings,
      customCodePreview: ['html-css-visible', 'javascript-click', 'dynamic-height', 'parent-session-isolated', 'api-write-blocked'],
      loginCount: apiState.loginCount,
      sessionCount: apiState.sessionCount,
      projectListCount: apiState.projectListCount,
      pageLoadCount: apiState.pageLoadCount,
      saveCount: apiState.saveCount,
      saveRaceProtected: apiState.saveSnapshots[1]?.blocks?.find((block) => block.id === 'editor-hero')?.s?.title === continuedHeroTitle,
      portableFileDownloadAndRestore: true,
      wrongPageBackupBlocked: true,
      restoredUnsavedGuard,
      realTwoTabConflictProtected: apiState.revisionConflictCount === 3 && apiState.saveCount === 7,
      conflictDraftReloadRecovered: recoveredDraftUnsavedGuard && conflictDraftBeforeReload,
      latestVersionChosenCleanly: !latestLoadGuard && archivedConflictSnapshot,
      approvedConflictOverwritePublished: !overwriteGuard && apiState.currentPage.blocks.find((block) => block.id === 'editor-hero')?.s?.title === tabBFinalTitle,
      normalReloadServerReadback: apiState.pageLoadCount > pageLoadsBeforeReload,
      cleanAfterReload: reloadGuardPrevented === false,
      revisionListCount: apiState.revisionListCount,
      revisionRestoreUndoRedo: apiState.currentPage.blocks.find((block) => block.id === 'editor-hero')?.s?.title === finalHeroTitle,
      publicVerifyCount: apiState.publicVerifyCount,
      desktopWidths: desktopMatrix.map((item) => item.width),
      mobileWidths: mobileViewports.map((item) => item.width),
      mobileKeyboardWidths: mobileKeyboardViewports.map((item) => item.width),
      mobileKeyboardHeight: 360,
      responsiveMatrixScreenshots: desktopMatrix.length + zoom200Matrix.length + mobileViewports.length + mobileKeyboardViewports.length + 2,
      responsiveGeometryLocked: true,
      zoom200P93: ['desktop-builder-preserved', 'no-page-horizontal-scroll', 'add-dock-no-fixed-overlap', 'settings-single-column-reflow'],
      conversionCockpit: false,
      publishChecklist: true,
      keyboardOnlyP91: ['Enter', 'Space', 'Tab', 'Shift+Tab', 'Escape'],
      focusManagementP92: ['modal-trap', 'modal-return', 'workspace-transition-recovery'],
      mobileKeyboardP96: ['360', '390', '430', 'focused-input-visible', 'modal-actions-visible', 'no-fixed-overlap'],
      realUseFlows: ['focus-recovery-workspace-transition', 'modal-focus-trap-return', 'keyboard-row-activation', 'keyboard-dropdown', 'add-block', 'undo-redo', 'visibility', 'menu-reorder', 'pointer-drag-reorder', 'style-apply', 'preview-continue', 'publish-race', 'revision-restore-undo-redo', 'post-restore-publish-readback', 'narrow-desktop'],
    }, null, 2));
  } catch (error) {
    if (client) await capture(client, 'failure-last-editor-state').catch(() => {});
    throw error;
  } finally {
    console.log('[editor-qa] cleanup at:', activeQaStep);
    await longPageClient?.close().catch(() => {});
    await draftTabClient?.close().catch(() => {});
    await secondClient?.close().catch(() => {});
    await client?.close().catch(() => {});
    if (child && !child.killed) child.kill('SIGTERM');
    await rm(profileDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

await run();
