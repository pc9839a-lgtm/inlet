import React, { useEffect, useRef } from 'react';
import { ArrowDown, ArrowUp, Copy, Pencil, Plus, Layers3, MoreHorizontal } from 'lucide-react';
import { META } from '../../config/blockMeta.jsx';
import { createScreenOrderIdentities } from '../../editor/editPanelParts/screenOrderIdentityModel.js';
import './WorkspacePreviewPane.css';
import PreviewRenderer from '../../preview/LandingRenderer.jsx';

// An editor-only workbench surrounding the real 390px page. Actions are
// delegated to the existing guarded draft handlers, never a second page model.
export function WorkspacePreviewPane({
  previewPage,
  leads,
  selectedBlockId,
  onSelectPreviewBlock,
  onEditPreviewText,
  onReplacePreviewImage,
  onEditPreviewLinkItem,
  onEditPreviewBottomButton,
  selectedCanvasBlock,
  canvasActions,
  onToggleBlocks,
}) {
  const previewRef = useRef(null);
  const frameRef = useRef(null);

  useEffect(() => {
    if (!selectedBlockId || typeof window === 'undefined') return undefined;
    const frame = window.requestAnimationFrame(() => {
      const scroller = frameRef.current?.querySelector('.landing-page');
      const target = previewRef.current?.querySelector('[data-preview-selected="true"]')
        || previewRef.current?.querySelector(`#block-${selectedBlockId}`);
      if (!scroller || !target || !scroller.contains(target)) return;

      // Scroll only the 390px phone, never the outer editor or block list.
      const viewport = scroller.getBoundingClientRect();
      const block = target.getBoundingClientRect();
      const offset = (block.top + block.height / 2) - (viewport.top + viewport.height / 2);
      const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const next = Math.max(0, Math.min(maxScroll, scroller.scrollTop + offset));
      if (Math.abs(scroller.scrollTop - next) > 1) scroller.scrollTop = next;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [selectedBlockId]);

  const identity = selectedCanvasBlock ? createScreenOrderIdentities([selectedCanvasBlock])[0] : null;
  const selectedType = selectedCanvasBlock
    ? META[selectedCanvasBlock.s?.widgetMode === 'youtube' ? 'youtube' : selectedCanvasBlock.type]?.label || '블록'
    : '';
  const selectedTitle = identity?.customLabel || identity?.contentTitle || selectedType;
  const showCanvasTools = Boolean(selectedCanvasBlock && canvasActions);

  return (
    <main
      className="preview-workspace"
      ref={previewRef}
      style={{ '--editor-preview-content-width': '390px', '--editor-preview-frame-width': '394px' }}
    >
      <div className="preview-sticky">
        <div className="preview-stage-heading" role="group" aria-label="페이지 편집 도구">
          <strong className="preview-stage-label">미리보기 <span className="editor-preview-size-label">390px</span></strong>
          <div className="editor-page-tools">
            {onToggleBlocks && <button type="button" className="editor-canvas-blocks-toggle" aria-controls="editor-composition-panel" onClick={onToggleBlocks}><Layers3 size={17} aria-hidden="true" />목록</button>}
            {canvasActions && <button type="button" className="editor-canvas-bottom-add" onClick={canvasActions.onAdd}
              aria-label={showCanvasTools ? '선택한 블록 아래에 추가' : '블록 추가'}><Plus size={18} aria-hidden="true" />추가</button>}
            {showCanvasTools && (
              <details key={selectedCanvasBlock.id} className="editor-canvas-tools" data-canvas-block-id={selectedCanvasBlock.id}
                onClick={(event) => { if (event.target.closest('button')) event.currentTarget.open = false; }}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape') return;
                  event.preventDefault();
                  event.currentTarget.open = false;
                  event.currentTarget.querySelector('summary')?.focus();
                }}>
                <summary aria-label="선택한 블록 빠른 작업" title={selectedTitle}><MoreHorizontal size={20} aria-hidden="true" /></summary>
                <div className="editor-canvas-tools-secondary" role="group" aria-label={selectedTitle}>
                  <button type="button" onClick={canvasActions.onEdit} aria-label="선택한 블록 내용 편집"><Pencil size={16} aria-hidden="true" />내용 수정</button>
                  <button type="button" disabled={!canvasActions.canMoveUp} aria-label="선택한 블록 위로 이동" onClick={canvasActions.onMoveUp}><ArrowUp size={16} aria-hidden="true" />위로 이동</button>
                  <button type="button" disabled={!canvasActions.canMoveDown} aria-label="선택한 블록 아래로 이동" onClick={canvasActions.onMoveDown}><ArrowDown size={16} aria-hidden="true" />아래로 이동</button>
                  <button type="button" disabled={!canvasActions.canDuplicate} aria-label="선택한 블록 복제" onClick={canvasActions.onDuplicate}><Copy size={16} aria-hidden="true" />복제</button>
                </div>
              </details>
            )}
          </div>
        </div>
        <div className="editor-preview-frame-wrap">
          <div className="phone-frame" ref={frameRef}>
            <PreviewRenderer
              page={previewPage}
              leads={leads}
              editorPreview
              selectedBlockId={selectedBlockId}
              onSelectBlock={onSelectPreviewBlock}
              onEditPreviewText={onEditPreviewText}
              onReplacePreviewImage={onReplacePreviewImage}
              onEditPreviewLinkItem={onEditPreviewLinkItem}
              onEditPreviewBottomButton={onEditPreviewBottomButton}
            />
          </div>
        </div>
      </div>
    </main>
  );
}
