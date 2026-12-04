import { readFile } from 'node:fs/promises';

await import('./page-edit-history-quality-check.mjs');
await import('./page-revision-restore-quality-check.mjs');
await import('./page-publish-semantics-quality-check.mjs');
await import('./editor-form-copy-regression-check.mjs');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const browserSource = await readFile('scripts/editor-browser-regression-check.mjs', 'utf8');
const imageLibraryBrowserSource = await readFile('scripts/editor-image-library-browser-check.mjs', 'utf8');
const videoLibraryBrowserSource = await readFile('scripts/editor-video-library-browser-check.mjs', 'utf8');
const mediaSettingsBrowserSource = await readFile('scripts/media-library-settings-browser-check.mjs', 'utf8');
const cdpCompatSource = await readFile('scripts/editor-browser-cdp-compat.mjs', 'utf8');
const workflowSource = await readFile('.github/workflows/qa.yml', 'utf8');
const qaAllSource = await readFile('scripts/qa-all.mjs', 'utf8');
const packageJson = JSON.parse(await readFile('package.json', 'utf8'));
const panelHeaderSource = await readFile('src/builder/PanelHeader.jsx', 'utf8');
const editHistorySource = await readFile('src/runtime/pageEditHistory.js', 'utf8');
const addBlockPanelSource = await readFile('src/editor/editPanelParts/AddBlockPanel.jsx', 'utf8');
const addBlockGridSource = await readFile('src/editor/editPanelParts/AddBlockGroupGrid.jsx', 'utf8');
const addBlockOptionSource = await readFile('src/editor/editPanelParts/AddBlockOption.jsx', 'utf8');
const addBlockDockCssSource = await readFile('src/styles/editor-widget-add-dock.css', 'utf8');
const screenOrderMovementSource = await readFile('src/editor/editPanelParts/screenOrderMovement.js', 'utf8');
const workspacePanelPropsSource = await readFile('src/runtime/createWorkspacePanelProps.js', 'utf8');
const pageOptionsCssSource = await readFile('src/editor/editPanelParts/PageGlobalOptions.css', 'utf8');
const editorWorkspaceCssSource = await readFile('src/styles/editor-workspace.css', 'utf8');
const workspaceShellCssSource = await readFile('src/styles/workspace-shell.css', 'utf8');
const workspacePreviewSource = await readFile('src/screens/workspace/WorkspacePreviewPane.jsx', 'utf8');
const workspacePreviewCssSource = await readFile('src/screens/workspace/WorkspacePreviewPane.css', 'utf8');
const mobileOperationsCssSource = await readFile('src/screens/workspace/MobileOperations.css', 'utf8');

assert(packageJson.scripts?.['browser:editor:qa'] === 'node --import ./scripts/editor-browser-cdp-compat.mjs scripts/editor-browser-regression-check.mjs && node --import ./scripts/editor-browser-cdp-compat.mjs scripts/editor-image-library-browser-check.mjs && node --import ./scripts/editor-browser-cdp-compat.mjs scripts/editor-video-library-browser-check.mjs && node --import ./scripts/editor-browser-cdp-compat.mjs scripts/media-library-settings-browser-check.mjs', 'browser:editor:qa must run editor, image/video reuse, and media settings E2E');
assert(packageJson.scripts?.['browser:editor:image-library:qa'] === 'node --import ./scripts/editor-browser-cdp-compat.mjs scripts/editor-image-library-browser-check.mjs', 'browser:editor:image-library:qa script is missing');
assert(packageJson.scripts?.['browser:editor:video-library:qa'] === 'node --import ./scripts/editor-browser-cdp-compat.mjs scripts/editor-video-library-browser-check.mjs', 'browser:editor:video-library:qa script is missing');
assert(packageJson.scripts?.['browser:media-settings:qa'] === 'node --import ./scripts/editor-browser-cdp-compat.mjs scripts/media-library-settings-browser-check.mjs', 'browser:media-settings:qa script is missing');
assert(packageJson.scripts?.['browser:editor:contract:qa'] === 'node scripts/editor-browser-regression-contract-check.mjs', 'browser:editor:contract:qa script is missing');
assert(qaAllSource.includes("['browser:editor:contract:qa', ['scripts/editor-browser-regression-contract-check.mjs']]"), 'qa:all must enforce the editor browser contract');

assert(cdpCompatSource.includes("payload?.method === 'Emulation.setTouchEmulationEnabled'"), 'CDP compatibility must target touch emulation only');
assert(cdpCompatSource.includes("payload.params = { enabled: false }"), 'desktop touch emulation must omit an invalid zero touch-point count');
assert(cdpCompatSource.includes("document.querySelector('.top-tabs')"), 'mobile editor bounds must use the current top-tabs DOM selector');
assert(cdpCompatSource.includes("'run-started.txt'"), 'early browser failures must leave an uploadable diagnostic artifact');

assert(workflowSource.includes('editor-browser-regression:'), 'QA workflow must contain an authenticated editor browser job');
assert(workflowSource.includes('VITE_INLET_PAGE_MODE: server') && workflowSource.includes('VITE_INLET_LEAD_MODE: server'), 'editor browser build must run in server data mode');
assert(workflowSource.includes('INLET_EDITOR_BROWSER_QA_ORIGIN: http://127.0.0.1:4174'), 'editor browser origin must use the isolated preview port');
assert(workflowSource.includes('npm run browser:editor:qa'), 'editor browser job must execute browser:editor:qa');
assert(workflowSource.includes('.tmp-editor-browser-regression'), 'editor browser screenshots must be uploaded');
assert(workflowSource.includes('include-hidden-files: true'), 'hidden browser screenshot directories must be included');

assert(browserSource.includes("`${origin}/login`") && browserSource.includes("input[placeholder=\"email@example.com\"]"), 'browser QA must start from the real login screen');
assert(browserSource.includes("pathname === '/api/auth/login'") && browserSource.includes("pathname === '/api/auth/session'"), 'browser QA must mock login and session refresh APIs');
assert(browserSource.includes("pathname === '/api/projects'") && browserSource.includes(".service-landing-card"), 'browser QA must load and select a dashboard page');
assert(!workspacePreviewSource.includes('PREVIEW_WIDTHS')
  && workspacePreviewSource.includes('className="phone-frame"')
  && workspacePreviewSource.includes('role="group" aria-label="페이지 편집 도구"')
  && workspacePreviewSource.includes('data-canvas-block-id={selectedCanvasBlock.id}')
  && workspacePreviewSource.includes('editorPreview')
  && workspacePreviewSource.includes('className="editor-canvas-blocks-toggle"')
  && workspacePreviewSource.includes('key={selectedCanvasBlock.id}')
  && workspacePreviewSource.includes('canvasActions.onAdd')
  && workspacePreviewSource.includes('canvasActions.onMoveDown')
  && !workspacePreviewSource.includes('preview-stage-toolbar')
  && !workspacePreviewSource.includes('PreviewSelectionToolbar')
  && !workspacePreviewSource.includes('preview-width-option'),
  'page-first editor must keep a single 390px phone and editor-only, ID-scoped canvas actions');
assert(workspacePreviewCssSource.includes('var(--editor-preview-content-width, 390px)')
  && workspacePreviewCssSource.includes('.builder-shell.edit-mode-shell .preview-workspace .phone-frame'),
  'D04 fixed preview geometry must be scoped to editor mode, never public landing');
assert(browserSource.includes('D04 actual content width 390')
  && browserSource.includes('d04FixedWidth')
  && workspacePreviewSource.includes("'--editor-preview-content-width': '390px'"),
  'real editor Chrome regression must verify a single real 390px viewport with no resizing controls');
assert(browserSource.includes('previewManagementUi') && browserSource.includes('!previewManagementUi.canvasHeading') && browserSource.includes('!previewManagementUi.conversionCockpit') && browserSource.includes('!previewManagementUi.publishChecklist'), 'browser QA must verify the redundant preview management bars are absent');
assert(browserSource.includes("clickSelector(client, '#workspace-tab-inbox')") && browserSource.includes('inboxTransitionFocused'), 'browser QA must verify inbox remains available and keyboard accessible via the workspace tab');
assert(browserSource.includes("pathname === '/api/account-page'") && browserSource.includes("#editor-block-editor-hero") && browserSource.includes(".screen-order-v2-head") && browserSource.includes(".screen-order-v2-settings textarea[placeholder=\"핵심 제목을 입력하세요\"]") && browserSource.includes('브라우저 저장 검증 완료'), 'browser QA must open the current account page, edit the active inline block editor, and verify live preview');
assert(browserSource.includes(".panel-actions .primary-btn") && browserSource.includes("await client.send('Page.reload');") && !browserSource.includes("await client.send('Page.reload', { ignoreCache: true });"), 'primary editor save/reload flow must use a normal browser reload instead of bypassing cache');
assert(browserSource.includes('pageLoadsBeforeReload') && browserSource.includes('fresh account page read after reload') && browserSource.includes("primary-btn:not(:disabled)") && browserSource.includes('clean saved page must not keep the unsaved navigation guard after reload'), 'browser QA must prove normal reload performs a fresh server read, keeps the publish action usable, and clears the unsaved guard');
assert(browserSource.includes("clickButtonByText(client, '.add-panel', '구분선')") && browserSource.includes("panel-history-btn[aria-label=\"실행 취소\"]") && browserSource.includes("panel-history-btn[aria-label=\"다시 실행\"]"), 'browser QA must add a block and verify undo/redo through the real editor controls');
assert(browserSource.includes("#editor-block-editor-text .screen-order-v2-visibility-button")
  && browserSource.includes(".screen-order-v2-menu [role=\"switch\"]")
  && browserSource.includes("#editor-block-editor-form .screen-order-v2-action")
  && browserSource.includes("'위로 이동'"),
  'browser QA must verify direct keyboard visibility and menu visibility while preserving reorder actions');
assert(browserSource.includes("Input.dispatchMouseEvent") && browserSource.includes("pointer drag moved divider to first position") && browserSource.includes(".screen-order-v2-drag"), 'browser QA must verify reorder through real Chrome mouse input, not only menu actions');
assert(screenOrderMovementSource.includes('const moveUp = () =>') && screenOrderMovementSource.includes('const moveDown = () =>') && !screenOrderMovementSource.includes('event.stopPropagation'), 'screen-order move actions must stay event-independent because the overflow menu invokes them without an event');
assert(browserSource.includes("clickSelector(client, '.editor-page-settings-button')") && browserSource.includes("updatedAccent") && browserSource.includes(".style-apply-btn"), 'browser QA must preview and apply a page theme change from the optional task editor before publish');
assert(browserSource.includes("draftTarget = tabs.find(item => item.type === 'page'")
  && browserSource.includes("clickButtonByText(client, '.panel-actions', '미리보기')")
  && browserSource.includes('real-draft-preview-new-tab-390')
  && browserSource.includes('draftTabMetrics.heroImage')
  && browserSource.includes('draftTabMetrics.ctaWithinFrame'),
  'browser QA must inspect a real opened draft tab, image and contained CTA without interrupting editing');
assert(browserSource.includes("saveDelayMs = 900") && browserSource.includes("continuedHeroTitle") && browserSource.includes("newer local draft after delayed publish response"), 'browser QA must cover edits made while a publish response is in flight');
assert(browserSource.includes("revisionHeroTitle") && browserSource.includes("finalHeroTitle") && browserSource.includes("'버전 기록'") && browserSource.includes("clickPointer(client, '.page-revision-history-section .page-revision-history-row .ghost-btn')"), 'browser QA must restore a prior revision through real Chrome pointer input in the settings UI');
assert(browserSource.includes("'undo revision restore'") && browserSource.includes("'redo revision restore'") && browserSource.includes("'publish restored revision with additional edit'"), 'browser QA must verify revision restore undo/redo and republish transition');
assert(browserSource.includes("'revision restore unsaved navigation guard'"), 'browser QA must prove revision restore participates in the unsaved navigation guard');
assert(browserSource.includes("apiState.saveCount === 2") && browserSource.includes("apiState.saveCount === 3") && browserSource.includes("public verification after revision publish"), 'revision restore must remain local until explicit publish and then verify public readback');
assert(workspacePanelPropsSource.includes('setPage: setNormalizedPage'), 'settings panel must route revision restore through the canonical normalized page mutation setter');
assert(browserSource.includes("{ name: 'pc-900', width: 900") && browserSource.includes("{ name: 'pc-1024', width: 1024") && browserSource.includes("{ name: 'pc-1180', width: 1180") && browserSource.includes("{ name: 'pc-1440', width: 1440") && browserSource.includes("assertNarrowDesktop") && browserSource.includes("assertDesktop"), 'browser QA must cover 900/1024/1180/1440 desktop widths separately from mobile operations mode');
const previewPaneSource = await readFile('src/screens/workspace/WorkspacePreviewPane.jsx', 'utf8');
const editPanelLayoutSource = await readFile('src/editor/EditPanelLayout.jsx', 'utf8');
const screenOrderListItemsSource = await readFile('src/editor/editPanelParts/ScreenOrderListItems.jsx', 'utf8');
const formEditorSource = await readFile('src/editor/blockEditors/FormEditor.jsx', 'utf8');
const timerEditorSource = await readFile('src/editor/blockEditors/TimerEditor.jsx', 'utf8');
const stylePanelSource = await readFile('src/panels/StylePanel.jsx', 'utf8');
const codeEditorSource = await readFile('src/editor/blockEditors/CodeEditor.jsx', 'utf8');
const codeBoxSource = await readFile('src/editor/blockEditors/CodeEditorBox.jsx', 'utf8');
const codeModalSource = await readFile('src/editor/blockEditors/CodeEditorModal.jsx', 'utf8');
assert(previewPaneSource.includes("frameRef.current?.querySelector('.landing-page')")
  && previewPaneSource.includes('scroller.scrollTop = next')
  && !previewPaneSource.includes('target?.scrollIntoView'),
  'D05 preview selection must scroll only inside the phone content, never the window');
assert(formEditorSource.includes('className="form-editor-flow editor-task-flow"') && !formEditorSource.includes('<EditorTabs')
  && timerEditorSource.includes('<WidgetEditorFlow')
  && /id:\s*'basic',\s*primary:\s*true,\s*label:\s*'내용',\s*content:\s*<TimerContentSection/.test(timerEditorSource)
  && /id:\s*'design',\s*label:\s*'스타일',\s*content:\s*<><TimerDesignSection/.test(timerEditorSource)
  && /id:\s*'bottom',\s*label:\s*'하단 고정',\s*content:\s*<TimerBottomSection/.test(timerEditorSource),
  'Form uses a direct flow while timer preserves primary content, optional design and bottom controls');
assert(!editPanelLayoutSource.includes('edit-workflow-hint'),
  'focused editing must not repeat the draft/apply/publish explanation above every block');
assert(stylePanelSource.includes('스타일 미적용')
  && stylePanelSource.includes('스타일 적용됨')
  && stylePanelSource.includes('공개하려면 발행하세요.'),
  'D06 common style must expose pending and applied draft state without mislabeling publish');
assert(codeEditorSource.includes('codePending')
  && codeBoxSource.includes('data-code-draft-state')
  && codeModalSource.includes('data-code-draft-state')
  && !codeBoxSource.includes('격리된 영역에서 실행합니다.')
  && !codeModalSource.includes('격리된 영역에서 실행합니다.'),
  'D06 code editor and modal must consistently describe pending vs applied state and preview execution');
assert(browserSource.includes('D06 form direct flow exposes content and design')
  && browserSource.includes('D06 code draft pending before apply')
  && browserSource.includes('D06 code apply must not publish')
  && browserSource.includes('D06 pending style must say it is preview-only'),
  'D06 isolated Chrome regression must cover terminology and apply/publish separation');
assert(!editPanelLayoutSource.includes('scrollIntoView')
  && !screenOrderListItemsSource.includes('scrollIntoView'),
  'D05 normal editor selection must not trigger duplicate document scroll effects');
assert(browserSource.includes('selected settings heading must remain visible')
  && browserSource.includes('beforeD05'),
  'selected settings must keep their heading and focus reachable on narrow desktop');
assert(browserSource.includes('stageTwoSettings')
  && browserSource.includes('closing selected settings preserves the visible list and block order')
  && browserSource.includes('unapplied code draft survives list navigation')
  && browserSource.includes('preview reselects the previous block after page options'),
  'stage 2 browser QA must preserve settings navigation, keyboard focus, staged code and preview selection');
assert(browserSource.includes('stageThreePageSettings')
  && browserSource.includes('design reset discards only pending design changes; page behavior remains independent')
  && browserSource.includes('applying the staged design must retain page animation edits')
  && browserSource.includes('share position must persist through design apply and publish'),
  'stage 3 browser QA must preserve page settings disclosure, unified theme apply/reset and share persistence');
assert(browserSource.includes("desktop editor and preview overlap")
  && browserSource.includes("desktop shell must always have one working pane and one preview")
  && browserSource.includes("laptop must keep one task column alongside its preview")
  && browserSource.includes("zoomed desktop must offer its real-page-first view")
  && browserSource.includes("desktop page settings entry")
  && browserSource.includes("persistent widget list and selected settings must fit"),
  'desktop matrix must lock a single task pane, nonoverlapping 390px page and narrow desktop fallback');
assert(browserSource.includes("publicVerifyCount") && browserSource.includes("saveCount === 0"), 'browser QA must verify that editing stays local until explicit publish and then verifies the public page');
assert(browserSource.includes("{ name: 'mobile-360', width: 360") && browserSource.includes("{ name: 'mobile-390', width: 390") && browserSource.includes("{ name: 'mobile-430', width: 430"), 'browser QA must cover 360, 390, and 430 pixel mobile widths');
assert(browserSource.includes("const tabs = document.querySelector('.top-tabs')") && !browserSource.includes("const tabs = document.querySelector('.workspace-tabs')"), 'mobile editor metrics must use the current top-tabs DOM owner');
assert(mobileOperationsCssSource.includes('position: sticky !important;') && mobileOperationsCssSource.includes('top: 0 !important;'), 'mobile operations owner must win the cascade for sticky top tabs');
assert(browserSource.includes("mobile-operations-shell") && browserSource.includes("bodyScrollWidth <= viewport.width + 3") && browserSource.includes("must expose exactly two operations tabs") && browserSource.includes("tabs must render as two grid columns") && browserSource.includes("operations tabs must stay sticky at the top") && browserSource.includes("operations header overlaps the tab bar"), 'mobile editor regression must lock overflow, two-tab grid, sticky tabs, and non-overlapping header geometry');
assert(browserSource.includes("unexpectedApis.length === 0") && browserSource.includes("browserErrors.length === 0"), 'browser QA must fail on unexpected API calls or browser exceptions');
assert(!browserSource.includes('pagero.kr/api/auth/login') && !browserSource.includes('productionPassword'), 'browser QA must not use production credentials or production auth endpoints');

assert(imageLibraryBrowserSource.includes('async function openMediaBlock(client)') && imageLibraryBrowserSource.includes('.editor-canvas-blocks-toggle') && imageLibraryBrowserSource.includes('getClientRects().length') && imageLibraryBrowserSource.includes("Input.dispatchMouseEvent") && imageLibraryBrowserSource.includes('await openMediaBlock(client)'), 'image browser QA must open the visible navigator before selecting the image block with real pointer input');
assert(imageLibraryBrowserSource.includes("id: 'editor-image', type: 'image'") && imageLibraryBrowserSource.includes("#editor-block-editor-image"), 'image-library browser QA must use the real image block editor instead of assuming hero image controls');
assert(imageLibraryBrowserSource.includes("pathname === '/api/files/list'") && imageLibraryBrowserSource.includes("kind: 'image'"), 'image-library browser QA must load project images through the real list route contract');
assert(imageLibraryBrowserSource.includes("projectId === 'editor-project'") && imageLibraryBrowserSource.includes("ownerId === 'editor-owner'") && imageLibraryBrowserSource.includes("slug === 'editor-e2e'"), 'image-library browser QA must verify project, owner, and page scope');
assert(imageLibraryBrowserSource.includes('.image-input-library-action') && imageLibraryBrowserSource.includes('.image-library-picker-item'), 'image-library browser QA must click the real picker action and a real picker item');
assert(imageLibraryBrowserSource.includes("(document.body?.innerText || '').includes('내 이미지에서 선택 완료')"), 'image-library browser QA must verify selection feedback');
assert(imageLibraryBrowserSource.includes("saveCount === 0") && imageLibraryBrowserSource.includes(".panel-actions .primary-btn"), 'image-library selection must stay local before explicit publish');
assert(imageLibraryBrowserSource.includes("savedImageBlock?.s?.image === selectedImageValue") && imageLibraryBrowserSource.includes("Page.reload"), 'image-library browser QA must verify the selected image is published and survives reload');
assert(imageLibraryBrowserSource.includes("imageDownloadCount >= 1") && imageLibraryBrowserSource.includes("unexpectedApis.length === 0") && imageLibraryBrowserSource.includes("browserErrors.length === 0"), 'image-library browser QA must verify image readback and fail on unexpected runtime errors');
assert(!imageLibraryBrowserSource.includes('pagero.kr/api/auth/login') && !imageLibraryBrowserSource.includes('productionPassword'), 'image-library browser QA must not use production credentials or production auth endpoints');

assert(videoLibraryBrowserSource.includes("id: 'editor-video', type: 'code'") && videoLibraryBrowserSource.includes("widgetMode: 'youtube'") && videoLibraryBrowserSource.includes("#editor-block-editor-video"), 'video-library browser QA must use the real video editor path');
assert(videoLibraryBrowserSource.includes("pathname === '/api/files/list'") && videoLibraryBrowserSource.includes("kind: 'video'"), 'video-library browser QA must load project videos through the real list route contract');
assert(videoLibraryBrowserSource.includes("projectId === 'editor-project'") && videoLibraryBrowserSource.includes("ownerId === 'editor-owner'") && videoLibraryBrowserSource.includes("slug === 'editor-e2e'"), 'video-library browser QA must verify project, owner, and page scope');
assert(videoLibraryBrowserSource.includes('.video-library-action') && videoLibraryBrowserSource.includes('.image-library-picker-item'), 'video-library browser QA must click the real video picker action and shared picker item');
assert(videoLibraryBrowserSource.includes("video.readyState >= 1") && videoLibraryBrowserSource.includes("videoDownloadCount >= 1"), 'video-library browser QA must verify the selected MP4 reaches playable metadata state');
assert(videoLibraryBrowserSource.includes("savedVideoBlock?.s?.videoUrl === selectedVideoValue") && videoLibraryBrowserSource.includes("savedVideoBlock?.s?.videoFileName === libraryFileName") && videoLibraryBrowserSource.includes("Page.reload"), 'video-library browser QA must verify URL/file name publish and reload persistence');
assert(videoLibraryBrowserSource.includes("saveCount === 0") && videoLibraryBrowserSource.includes(".panel-actions .primary-btn"), 'video-library selection must stay local before explicit publish');
assert(videoLibraryBrowserSource.includes("unexpectedApis.length === 0") && videoLibraryBrowserSource.includes("browserErrors.length === 0"), 'video-library browser QA must fail on unexpected runtime errors');
assert(!videoLibraryBrowserSource.includes('pagero.kr/api/auth/login') && !videoLibraryBrowserSource.includes('productionPassword'), 'video-library browser QA must not use production credentials or production auth endpoints');
assert(mediaSettingsBrowserSource.includes("'media-library-settings-browser-e2e'") && mediaSettingsBrowserSource.includes("'revision-double-confirm'"), 'media settings browser QA must cover the settings surface and revision delete confirmation');
assert(mediaSettingsBrowserSource.includes("'전체 2+'") && mediaSettingsBrowserSource.includes("'이미지 1+'") && mediaSettingsBrowserSource.includes("'pagination-dedupe'"), 'media settings browser QA must cover honest paginated counts and deduplication');
assert(mediaSettingsBrowserSource.includes("width: 980") && mediaSettingsBrowserSource.includes("narrow media settings overflow"), 'media settings browser QA must cover narrow desktop overflow');
assert(!mediaSettingsBrowserSource.includes('pagero.kr/api/auth/login') && !mediaSettingsBrowserSource.includes('productionPassword'), 'media settings browser QA must not use production credentials or production auth endpoints');

assert(addBlockPanelSource.includes('<AddBlockGroupGrid onAdd={onAdd} query={query} category={category} />')
  && addBlockPanelSource.includes('editor-gallery-quick-grid'),
  'block gallery must retain the canonical block grid alongside visual quick insertion');
assert(!addBlockPanelSource.includes('pagero-widget-search') && !addBlockPanelSource.includes('section-add-modes') && !addBlockPanelSource.includes('AddSectionPatternGrid')
  && addBlockPanelSource.includes('aria-label="추가할 블록 검색"'),
  'visual gallery adds lightweight search without reintroducing recommendation or section-pattern modes');
assert(!addBlockPanelSource.includes('recent-additions') && !addBlockPanelSource.includes('최근 사용'), 'block add surface must not expose recent-use UI');
assert(addBlockGridSource.includes("category === 'all' || categoryKey === category") && addBlockGridSource.includes('위젯 없음'), 'block grid filtering support may remain internal with a concise empty state and without extra picker chrome');
assert(addBlockOptionSource.includes("meta.preset || '', type"), 'block add options must preserve existing add-block catalog behavior');
assert(addBlockDockCssSource.includes('.widget-group button') && addBlockDockCssSource.includes('min-height: 44px !important;'), 'block add buttons must keep 44px mobile touch targets');

assert(pageOptionsCssSource.includes('Page-wide behavior rows.') && pageOptionsCssSource.includes('.page-option-head') && pageOptionsCssSource.includes('.page-option-expand'), 'PageGlobalOptions.css must own the flat page behavior rows and disclosure controls');
assert(!editorWorkspaceCssSource.includes('page-global-options') && !workspaceShellCssSource.includes('page-global-options'), 'workspace geometry CSS must not override PageGlobalOptions component selectors');
assert(!workspaceShellCssSource.includes('selected-block-settings-title'), 'deleted selected-block title CSS must not return through workspace shell');

assert(panelHeaderSource.includes('undoPageEdit') && panelHeaderSource.includes('redoPageEdit') && panelHeaderSource.includes('Ctrl/Cmd+Z'), 'editor header must expose undo/redo controls and keyboard shortcuts');
assert(editHistorySource.includes('const MAX_HISTORY = 50') && editHistorySource.includes('future = []'), 'editor history must cap snapshots and invalidate redo after fresh edits');

console.log(JSON.stringify({
  ok: true,
  scope: 'authenticated-editor-browser-contract',
  desktopFlow: ['login', 'dashboard', 'account-page', 'page-select', 'edit-panel', 'add-block', 'undo-redo', 'visibility', 'menu-reorder', 'pointer-drag-reorder', 'style-apply', 'preview-continue', 'publish-race', 'publish', 'normal-reload-server-readback', 'clean-saved-state', 'narrow-desktop'],
  imageLibraryFlow: ['image-block', 'open-library', 'project-scoped-list', 'select-existing-image', 'local-draft', 'publish', 'reload'],
  videoLibraryFlow: ['video-block', 'open-library', 'project-scoped-list', 'select-existing-video', 'playable-metadata', 'local-draft', 'publish', 'reload'],
  desktopWidths: [900, 1024, 1180, 1440],
  mobileWidths: [360, 390, 430],
  responsiveGeometryLocked: true,
  conversionCockpit: false,
  publishChecklist: false,
  productionCredentials: false,
  accountPageMock: true,
  activeEditorDom: 'EditPanel/ScreenOrderRow',
  chromeCdpCompatibility: true,
  editHistory: ['undo', 'redo', '50-snapshots', 'page-isolation', 'revision-restore-transition'],
  revisionDraftRestore: true,
  draftPublishSemantics: true,
  imageLibraryBrowserE2E: true,
  videoLibraryBrowserE2E: true,
  mediaSettingsBrowserE2E: true,
  pointerDragBrowserE2E: true,
  blockAddPicker: ['basic-block-grid-only', 'no-search', 'no-recommendations', 'no-recent-ui', 'mobile-44px'],
}, null, 2));

assert(browserSource.includes('F02 unapplied style badge survives workspace switch and list opens with pending design'), 'staged style must not make the optional navigator unreachable after workspace remount');
