import React from 'react';
import { ADD_GROUPS } from './editorLabels.js';
import { getAddableBlocksByCategory } from './addBlockCatalog.js';
import { AddBlockGroup } from './AddBlockGroup.jsx';

function normalizeSearch(value) {
  return String(value || '').trim().toLocaleLowerCase().replace(/\s+/g, '');
}

const SEARCH_ALIASES = {
  hero: '대표 화면 첫 화면 제목', image: '사진 갤러리', text: '글 본문',
  links: '버튼 전화 연결', form: '문의 상담 접수', reservation: '방문 예약',
  youtube: '영상 유튜브', download: '자료 파일 다운로드', faq: '자주 묻는 질문',
  cards: '카드 목록', map: '위치 장소 약도', timer: '카운트다운 시간',
  spacer: '간격 여백', divider: '선 구분선', footer: '사업자 정보',
};

function filteredItems(category, label, query) {
  const normalizedQuery = normalizeSearch(query);
  return getAddableBlocksByCategory(category).filter(([type, meta]) => {
    if (!normalizedQuery) return true;
    const haystack = normalizeSearch([type, meta?.label, meta?.badge, label, SEARCH_ALIASES[type]].filter(Boolean).join(' '));
    return haystack.includes(normalizedQuery);
  });
}

export function AddBlockGroupGrid({ onAdd, query = '', category = 'all' }) {
  const groups = ADD_GROUPS
    .filter(([categoryKey]) => category === 'all' || categoryKey === category)
    .map(([categoryKey, label]) => ({
      category: categoryKey,
      label,
      items: filteredItems(categoryKey, label, query),
    }))
    .filter(({ items }) => items.length > 0);

  if (!groups.length) {
    return <div className="widget-add-empty" role="status">위젯 없음</div>;
  }

  return (
    <div className="widget-group-grid">
      {groups.map(({ category: categoryKey, label, items }) => (
        <AddBlockGroup
          key={categoryKey}
          label={label}
          items={items}
          onAdd={onAdd}
        />
      ))}
    </div>
  );
}
