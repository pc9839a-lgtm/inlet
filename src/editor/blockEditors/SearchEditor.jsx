import { WidgetEditorFlow } from '../ui/WidgetEditorFlow.jsx';
import SearchBasicSection from './SearchBasicSection.jsx';
import SearchDisplaySection from './SearchDisplaySection.jsx';
import { SearchStylePanel } from './WidgetStylePanels.jsx';

export default function SearchEditor({ s, set, page, blockId }) {
  return (
    <WidgetEditorFlow
      scope={blockId ? `${page?.id || 'draft'}:${blockId}` : ''}
      sections={[
        {
          id: 'content', primary: true,
          label: '내용',
          content: <SearchBasicSection s={s} set={set} />,
        },
        {
          id: 'display',
          label: '표시',
          content: <SearchDisplaySection s={s} set={set} />,
        },
        {
          id: 'style',
          label: '스타일',
          content: <SearchStylePanel s={s} set={set} />,
        },
      ]}
    />
  );
}
