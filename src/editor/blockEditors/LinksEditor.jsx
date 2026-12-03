import { WidgetEditorFlow } from '../ui/WidgetEditorFlow.jsx';
import { EditorField, EditorList } from '../ui/index.js';
import QuickDesignChoices from './QuickDesignChoices.jsx';
import { getLinkBadge, getLinkIcon } from './LinkItemDisplay.jsx';
import LinkItemFields from './LinkItemFields.jsx';
import useLinksItems from './useLinksItems.js';
import { LinksStylePanel } from './WidgetStylePanels.jsx';
import './LinksEditor.css';

// Names, targets and ordering are one task; a hidden second "links" tab
// made the most frequent action needlessly difficult to discover.
export default function LinksEditor({ s, set, page, blockId, TargetControl }) {
  const { items, updateItem, removeItem, addItem } = useLinksItems({ s, set });
  return (
    <WidgetEditorFlow className="links-editor-v3 editor-task-flow" data-editor-task="links"
      tabScope={blockId ? `${page?.id || 'draft'}:${blockId}:links-tabs` : ''}
      tabs={[
        { id: 'content', label: '내용', content: <>
<section className="editor-task-section" aria-label="링크 블록 제목">
        <EditorField label="제목">
          <input value={s.title || ''} onChange={(event) => set({ title: event.target.value })} />
        </EditorField>
      </section>
      <section className="editor-task-section links-items-task" aria-label="링크 추가와 수정">
        <div className="editor-task-heading"><h3>버튼</h3></div>
        <EditorList
          items={items}
          defaultOpenFirst={items.length === 1}
          getTitle={(item, index) => item.label || `링크 ${index + 1}`}
          getIcon={(item) => getLinkIcon(item)}
          getBadge={(item) => getLinkBadge(item)}
          renderItem={(item, index) => <LinkItemFields item={item} index={index} page={page} TargetControl={TargetControl} onUpdate={(patch) => updateItem(item.id, patch)} />}
          onRemove={(item) => removeItem(item.id)}
          onAdd={addItem}
          addLabel="링크 추가"
          emptyText="링크가 없습니다."
        />
      </section>
        </> },
        { id: 'design', label: '디자인', content:
          <section className="links-editor-design" aria-label="디자인 설정">
<QuickDesignChoices
        kind="links"
        selected={s.layout || 'list'}
        choices={[{ value: 'list', label: '심플 목록' }, { value: 'card', label: '카드 버튼' }, { value: 'carousel', label: '슬라이드' }]}
        onSelect={(layout) => set({ layout })}
      />
          <LinksStylePanel s={s} set={set} />
                  </section> },
      ]}
    />
  );
}
