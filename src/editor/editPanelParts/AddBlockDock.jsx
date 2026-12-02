import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { AddBlockDockToggle } from './AddBlockDockToggle.jsx';
import { AddBlockPanel } from './AddBlockPanel.jsx';
import '../../styles/editor-widget-add-dock.css';

export function AddBlockDock({ addOpen, setAddOpen, addBlock, addSectionPattern, afterSelected = false, embedded = false, compact = false, onAdded }) {
  const panelOpen = embedded || addOpen;
  const ref = useRef(null);
  const dialogRef = useRef(null);
  const previousFocusRef = useRef(null);
  const composingRef = useRef(false);

  useEffect(() => {
    if (!compact || !addOpen || typeof document === 'undefined') return undefined;
    previousFocusRef.current = document.activeElement;
    composingRef.current = false;
    const focusFrame = requestAnimationFrame(() => dialogRef.current?.querySelector('input[type="search"]')?.focus());
    const onKeyDown = (event) => {
      // The listener runs in document capture, before input-level handlers.
      // A Korean IME can send Escape without isComposing set while cancelling
      // a syllable. Never close the dialog or trap Tab during composition.
      if (composingRef.current || event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setAddOpen(false);
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const controls = [...dialogRef.current.querySelectorAll('button:not([disabled]), input:not([disabled])')]
        .filter((item) => item.getClientRects().length);
      if (!controls.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      cancelAnimationFrame(focusFrame);
      document.removeEventListener('keydown', onKeyDown, true);
      composingRef.current = false;
      const previous = previousFocusRef.current;
      if (previous?.isConnected) requestAnimationFrame(() => {
        if (previous.getClientRects().length) previous.focus({ preventScroll: true });
      });
    };
  }, [compact, addOpen, setAddOpen]);

  const addFromGallery = (type) => {
    addBlock(type);
    setAddOpen(false);
    onAdded?.();
  };

  const dialog = compact && addOpen && typeof document !== 'undefined'
    ? createPortal(
      <div className="editor-gallery-backdrop" onPointerDown={(event) => {
        if (event.currentTarget === event.target) setAddOpen(false);
      }}>
        <section ref={dialogRef} id="editor-block-gallery-dialog" className="editor-gallery-dialog"
          role="dialog" aria-modal="true" aria-labelledby="editor-block-gallery-title"
          onCompositionStartCapture={() => { composingRef.current = true; }}
          onCompositionEndCapture={() => { composingRef.current = false; }}
          onKeyDown={(event) => {
            // React portal events bubble through the owning navigator even
            // though this dialog lives under document.body. Escape belongs to
            // the gallery/IME, never the enclosing laptop drawer.
            if (event.key === 'Escape') event.stopPropagation();
          }}>
          <header className="editor-gallery-dialog-head">
            <div>
              <span className="editor-gallery-eyebrow">페이지 구성</span>
              <h2 id="editor-block-gallery-title">블록 추가</h2>
              <p>{afterSelected ? '선택한 블록 다음에 추가합니다.' : '페이지 콘텐츠 끝에 추가합니다.'}</p>
            </div>
            <button type="button" className="editor-gallery-close" onClick={() => setAddOpen(false)} aria-label="블록 추가 닫기"><X size={20} /></button>
          </header>
          <div className="editor-gallery-dialog-scroll">
            <AddBlockPanel onAdd={addFromGallery} />
          </div>
        </section>
      </div>, document.body
    ) : null;

  return (
    <section ref={ref} className={`add-dock fixed-add-dock ${panelOpen ? 'open' : ''}${compact ? ' add-dock-compact' : ''}`}>
      {!embedded && <AddBlockDockToggle open={addOpen} compact={compact} onToggle={() => setAddOpen(!addOpen)} />}
      {!compact && panelOpen && (
        <div className="editor-add-block-panel">
          <p className="editor-add-block-location">{afterSelected ? '선택한 블록 아래에 추가' : '마지막 콘텐츠 뒤에 추가'}</p>
          <AddBlockPanel onAdd={addBlock} onAddPattern={addSectionPattern} />
        </div>
      )}
      {dialog}
    </section>
  );
}
