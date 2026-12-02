import { WidgetEditorFlow } from '../ui/WidgetEditorFlow.jsx';
import ActivityBasicSection from './ActivityBasicSection.jsx';
import ActivityDisplaySection from './ActivityDisplaySection.jsx';
import { ActivityStylePanel } from './WidgetStylePanels.jsx';

export default function ActivityEditor({ s, set, page, blockId }) {
  const dataSource = s.dataSource || 'sample';
  const mode = s.mode || 'feed';

  return (
    <WidgetEditorFlow
      scope={blockId ? `${page?.id || 'draft'}:${blockId}` : ''}
      sections={[
        {
          id: 'content', primary: true,
          label: '데이터',
          content: <ActivityBasicSection s={s} set={set} dataSource={dataSource} />,
        },
        {
          id: 'display',
          label: '표시',
          content: <ActivityDisplaySection s={s} set={set} dataSource={dataSource} mode={mode} />,
        },
        {
          id: 'style',
          label: '스타일',
          content: <ActivityStylePanel s={s} set={set} />,
        },
      ]}
    />
  );
}
