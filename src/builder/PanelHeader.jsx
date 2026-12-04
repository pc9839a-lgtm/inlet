import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, Eye, MoreHorizontal, Redo2, Save, Undo2, Upload } from 'lucide-react';
import './PanelHeader.css';
import editorWordmark from './pagero-editor-wordmark.png';
import { visibleEditorDraftState, visibleEditorPublishState } from '../runtime/saveStatusActions.js';
import {
  getPageEditHistoryState,
  redoPageEdit,
  subscribePageEditHistory,
  syncPageEditHistoryScope,
  undoPageEdit,
} from '../runtime/pageEditHistory.js';

export default function PanelHeader({ page, tab, saved, saveStatus, hasUnappliedDrafts = false, onSave, onPreview, onDashboard, previewUrl, backupEnabled = false, onBackup, onImportBackup, navigation }) {
  const [historyState, setHistoryState] = useState(() => getPageEditHistoryState());
  const backupFileInputRef = useRef(null);
  const backupMenuRef = useRef(null);
  const pageMenuRef = useRef(null);
  const [wideNavigation, setWideNavigation] = useState(() => typeof window !== 'undefined' && window.matchMedia('(min-width: 1280px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 1280px)');
    const sync = () => setWideNavigation(media.matches);
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  const closeBackupMenu = () => {
    if (backupMenuRef.current) backupMenuRef.current.open = false;
  };
  const selectBackupFile = () => {
    closeBackupMenu();
    backupFileInputRef.current?.click();
  };
  const importBackupFile = (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file && typeof onImportBackup === 'function') onImportBackup(file);
  };
  const titles = {
    edit: '편집',
    templates: '템플릿',
    style: '스타일',
    inbox: '접수함',
    stats: '통계',
    settings: '설정',
    admin: '관리자',
  };
  const title = titles[tab] || titles.edit;
  const editorHeader = tab === 'edit' || tab === 'style';
  const unpublishedDrafts = hasUnappliedDrafts || saveStatus?.hasUnappliedDrafts;
  const publishState = visibleEditorPublishState({ page, saved, saveStatus, hasUnappliedDrafts: unpublishedDrafts });
  const draftState = visibleEditorDraftState({ page, saveStatus, hasUnappliedDrafts: unpublishedDrafts });
  const publishing = publishState.kind === 'publishing';
  const historyEnabled = tab === 'edit' || tab === 'style' || tab === 'settings';

  useEffect(() => {
    if (!editorHeader) return undefined;
    const closeOutside = (event) => {
      if (!backupMenuRef.current?.contains(event.target)) closeBackupMenu();
      if (!wideNavigation && pageMenuRef.current && !pageMenuRef.current.contains(event.target)) pageMenuRef.current.open = false;
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [editorHeader, wideNavigation]);

  useEffect(() => {
    syncPageEditHistoryScope(page);
  }, [page]);
  // A different unsaved page may have the same slug/project/owner as the
  // previous one; object-scoped identity must be checked on page replacement.

  useEffect(() => subscribePageEditHistory(() => setHistoryState(getPageEditHistoryState())), []);

  useEffect(() => {
    if (!historyEnabled || typeof window === 'undefined') return undefined;
    const onKeyDown = (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = String(event.key || '').toLowerCase();
      if (key === 'z') {
        const handled = event.shiftKey ? redoPageEdit() : undoPageEdit();
        if (handled) event.preventDefault();
        return;
      }
      if (key === 'y' && !event.shiftKey) {
        const handled = redoPageEdit();
        if (handled) event.preventDefault();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [historyEnabled]);

  // Keep state announcements accessible without a visible header status box.
  // The publish action and unsaved-change safeguards still use the same model.
  const statusAnnouncement = `공개: ${publishState.label}. 편집본: ${draftState.label}.`;
  const publishButtonHint = [
    `공개: ${publishState.detail || publishState.label}`,
    `편집본: ${draftState.detail || draftState.label}`,
    '편집 내용은 브라우저에 자동 임시보관됩니다. 발행하면 공개 페이지에 반영됩니다.',
  ].join('\n');

  return (
    <header className={`panel-header product-panel-header${editorHeader ? ' editor-panel-header' : ''}`}>
      <div className="panel-title product-panel-title">
        {editorHeader ? (
          <>
            <button className="panel-dashboard-button" type="button" onClick={onDashboard} aria-label="페이지 목록으로" title="페이지 목록">
              {navigation ? <img className="editor-wordmark" src={editorWordmark} alt="" width="129" height="35" /> : <ArrowLeft size={18} aria-hidden="true" />}
            </button>
            <div className="panel-editor-heading">
              <div className="panel-page-name">
                <h1 title={page.title}>{page.title || '제목 없는 페이지'}</h1>
                {navigation && !wideNavigation && (<details className="workspace-editor-nav" ref={pageMenuRef} onKeyDown={(event) => {
                  if (event.key !== 'Escape') return;
                  event.preventDefault();
                  event.currentTarget.open = false;
                  event.currentTarget.querySelector('summary')?.focus();
                }} onClick={(event) => {
                  if (event.target.closest('[role="tab"]')) event.currentTarget.open = false;
                }}>
                  <summary aria-label="작업 메뉴" title="편집·접수함·통계·설정"><ChevronDown size={17} aria-hidden="true" /></summary>
                  {navigation}
                </details>)}
              </div>
            </div>
          </>
        ) : (
          <>
            <p>{page.title}</p>
            <div className="operations-panel-title-row">
              <h1>{title}</h1>
            </div>
          </>
        )}
      </div>

      {editorHeader && navigation && wideNavigation && <nav className="workspace-editor-nav workspace-editor-nav-inline" aria-label="작업 메뉴">{navigation}</nav>}

      {editorHeader && navigation && <div id="editor-header-task-tools" className="editor-header-task-tools" />}

      <span id="panel-save-announce" className="panel-save-announce" role="status" aria-live="polite" aria-atomic="true">
        {statusAnnouncement}
      </span>

      <div className="panel-actions">
        {historyEnabled && (
          <>
            <button className="ghost-btn panel-history-btn" type="button" onClick={undoPageEdit} disabled={!historyState.canUndo} title="실행 취소 (Ctrl/Cmd+Z)" aria-label="실행 취소">
              <Undo2 size={15} aria-hidden="true" />
            </button>
            <button className="ghost-btn panel-history-btn" type="button" onClick={redoPageEdit} disabled={!historyState.canRedo} title="다시 실행 (Ctrl/Cmd+Shift+Z)" aria-label="다시 실행">
              <Redo2 size={15} aria-hidden="true" />
            </button>
          </>
        )}
        {backupEnabled && historyEnabled && (
          <details className="panel-backup-action" ref={backupMenuRef} style={{ position: 'relative', flex: '0 0 auto' }}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || !event.currentTarget.open) return;
              event.preventDefault();
              closeBackupMenu();
              event.currentTarget.querySelector('summary')?.focus();
            }}
            onBlur={(event) => {
              if (editorHeader && !event.currentTarget.contains(event.relatedTarget)) closeBackupMenu();
            }}
          >
            <summary aria-label={editorHeader ? '편집 메뉴' : '편집본 백업 및 복원'} title={editorHeader ? '백업 및 복원' : undefined} style={{ display: 'flex', alignItems: 'center', minHeight: 36, padding: '0 10px', border: '1px solid var(--product-line)', borderRadius: 'var(--product-radius-control)', background: 'var(--product-panel)', color: '#30353d', fontSize: 12, fontWeight: 900, cursor: 'pointer' }}>{editorHeader ? <MoreHorizontal size={18} aria-hidden="true" /> : '백업'}</summary>
            <div className="panel-backup-dropdown" style={{ position: 'absolute', top: 'calc(100% + 5px)', right: 0, zIndex: 60, display: 'grid', gap: 4, minWidth: 118, padding: 6, border: '1px solid var(--product-line)', borderRadius: 'var(--product-radius-control)', background: 'var(--product-panel)', boxShadow: '0 8px 24px rgba(0,0,0,.14)' }}>
              <button className="ghost-btn" type="button" onClick={() => { closeBackupMenu(); onBackup?.(); }}>파일 저장</button>
              <button className="ghost-btn" type="button" onClick={selectBackupFile}>파일 복원</button>
            </div>
          </details>
        )}
        {backupEnabled && (
          <input
            ref={backupFileInputRef}
            type="file"
            hidden
            accept=".json,application/json"
            aria-label="PageRo 편집본 백업 파일"
            onChange={importBackupFile}
          />
        )}
        {!editorHeader && <button className="ghost-btn" type="button" onClick={onDashboard}>메인</button>}
        <button className="ghost-btn panel-preview-button" type="button" onClick={onPreview} title="새 탭에서 미리보기">{editorHeader && <Eye size={18} aria-hidden="true" />}<span className="editor-command-label">미리보기</span></button>
        <button
          className="primary-btn"
          type="button"
          onClick={onSave}
          title={publishButtonHint}
          aria-describedby="panel-save-announce"
          data-public-state={publishState.kind}
          data-draft-state={draftState.kind}
          aria-busy={publishing}
        >
          {editorHeader ? <Upload size={18} aria-hidden="true" /> : <Save size={14} aria-hidden="true" />}<span className="editor-command-label">{editorHeader ? publishState.actionLabel : publishing ? '발행 중' : publishState.tone === 'ok' && publishState.label === '발행됨' ? '발행됨' : '발행'}</span>
        </button>
      </div>
    </header>
  );
}
