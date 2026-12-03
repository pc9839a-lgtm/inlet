import React from 'react';
import { ArrowLeft, Search } from 'lucide-react';
import { META } from '../../config/blockMeta.jsx';
import { ADD_GROUPS } from './editorLabels.js';
import { AddBlockGroupGrid } from './AddBlockGroupGrid.jsx';

// Start with an immediately scannable set of choices. The full catalogue is
// available on demand, without showing two competing lists at once.
const QUICK_BLOCKS = [
  ['hero', '첫 화면', '대표 제목과 사진'], ['text', '글', '제목과 본문'],
  ['image', '사진', '한 장 또는 갤러리'], ['links', '버튼', '링크와 전화 연결'],
  ['form', '문의 폼', '상담 정보 접수'], ['reservation', '예약', '방문 일정 접수'],
  ['youtube', '동영상', '영상 콘텐츠'], ['spacer', '여백', '위젯 사이 간격'],
];

export function AddBlockPanel({ onAdd }) {
  const [query, setQuery] = React.useState('');
  const [category, setCategory] = React.useState('all');
  const [showAll, setShowAll] = React.useState(false);
  const normalized = query.trim().toLocaleLowerCase();
  const showingCatalog = showAll || Boolean(normalized);

  return (
    <div className="add-panel editor-block-gallery">
      <label className="editor-gallery-search">
        <Search size={18} aria-hidden="true" />
        <input
          type="search"
          autoComplete="off"
          value={query}
          onChange={(event) => { setQuery(event.target.value); if (event.target.value.trim()) setCategory('all'); }}
          aria-label="추가할 블록 검색"
          placeholder="예: 사진, 버튼, 예약"
        />
      </label>

      <div className="editor-block-gallery-featured" hidden={showingCatalog}>
        <div className="editor-gallery-quick-grid">
          {QUICK_BLOCKS.filter(([type]) => META[type]).map(([type, label, description]) => {
            const Icon = META[type].icon;
            return (
              <button key={type} type="button" className="editor-gallery-quick"
                onClick={() => onAdd(type)} aria-label={`${label} 블록 추가`}>
                <span className="editor-gallery-quick-icon"><Icon size={20} aria-hidden="true" /></span>
                <span className="editor-gallery-quick-copy"><strong className="editor-gallery-quick-title">{label}</strong><span className="editor-gallery-quick-description">{description}</span></span>
              </button>
            );
          })}
        </div>
        <button type="button" className="editor-gallery-show-all" onClick={() => setShowAll(true)}>
          다른 블록 더보기
        </button>
      </div>

      <div className="editor-block-gallery-all" hidden={!showingCatalog}>
        <div className="editor-gallery-section-title">
          <button type="button" className="editor-gallery-back" onClick={() => { setShowAll(false); setQuery(''); setCategory('all'); }}>
            <ArrowLeft size={16} aria-hidden="true" /> 자주 쓰는 블록
          </button>
          <span>모든 블록</span>
        </div>
        <div className="editor-gallery-categories" role="group" aria-label="블록 종류">
          {[['all', '전체'], ...ADD_GROUPS].map(([key, label]) => (
            <button key={key} type="button" className={category === key ? 'is-active' : ''}
              aria-pressed={category === key} onClick={() => setCategory(key)}>{label}</button>
          ))}
        </div>
        <AddBlockGroupGrid onAdd={onAdd} query={query} category={category} />
      </div>
    </div>
  );
}
