import { EditorList } from '../ui/index.js';
import { WidgetEditorFlow } from '../ui/WidgetEditorFlow.jsx';
import DownloadFileUploadRow from './DownloadFileUploadRow.jsx';
import DownloadItemFields from './DownloadItemFields.jsx';
import { useDownloadItems } from './useDownloadItems.js';
import { DownloadStylePanel } from './WidgetStylePanels.jsx';

export default function DownloadEditor({ s, set, page, authUser, blockId }) {
  const { items, updateItem, removeItem, addItem } = useDownloadItems(s, set);

  return (
    <WidgetEditorFlow
      scope={blockId ? `${page?.id || 'draft'}:${blockId}` : ''}
      sections={[
        {
          id: 'items', primary: true,
          label: '파일',
          content: (
            <EditorList
              items={items}
              defaultOpenFirst={items.length === 1}
              getTitle={(item, index) => item.title || item.fileName || `파일 ${index + 1}`}
              getIcon={(_, index) => index + 1}
              renderItem={(item) => (
                <>
                  <DownloadItemFields item={item} onChange={(patch) => updateItem(item.id, patch)} />
                  <DownloadFileUploadRow item={item} page={page} authUser={authUser} onChange={(patch) => updateItem(item.id, patch)} />
                </>
              )}
              onRemove={(item) => removeItem(item.id)}
              canRemove={() => items.length > 1}
              onAdd={addItem}
              addLabel="파일 추가"
              emptyText="파일이 없습니다."
            />
          ),
        },
        {
          id: 'style',
          label: '스타일',
          content: <DownloadStylePanel s={s} set={set} />,
        },
      ]}
    />
  );
}
