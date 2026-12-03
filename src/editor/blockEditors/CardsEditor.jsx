import { EditorList } from '../ui/index.js';
import { WidgetEditorFlow } from '../ui/WidgetEditorFlow.jsx';
import CardsBasicSection from './CardsBasicSection.jsx';
import CardsItemFields from './CardsItemFields.jsx';
import useCardsItems from './useCardsItems.js';
import { CardsStylePanel } from './WidgetStylePanels.jsx';

export default function CardsEditor({ s, set, page, blockId }) {
  const { items, changeItem, deleteItem, addItem } = useCardsItems({ s, set });

  return (
    <WidgetEditorFlow
      scope={blockId ? `${page?.id || 'draft'}:${blockId}` : ''}
      sections={[
        {
          id: 'content', primary: true,
          label: '내용',
          content: <CardsBasicSection title={s.title} desc={s.desc} onChange={set} />,
        },
        {
          id: 'items', primary: true,
          label: '카드 목록',
          content: (
            <EditorList
              items={items}
              defaultOpenFirst={items.length === 1}
              getTitle={(item, index) => item.title || `카드 ${index + 1}`}
              getIcon={(_, index) => index + 1}
              renderItem={(item) => <CardsItemFields item={item} onChange={(patch) => changeItem(item.id, patch)} />}
              onRemove={(item) => deleteItem(item.id)}
              onAdd={addItem}
              addLabel="카드 추가"
              emptyText="카드가 없습니다."
            />
          ),
        },
        {
          id: 'style',
          label: '스타일',
          content: <CardsStylePanel s={s} set={set} />,
        },
      ]}
    />
  );
}
