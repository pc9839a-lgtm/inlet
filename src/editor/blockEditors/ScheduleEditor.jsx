import { WidgetEditorFlow } from '../ui/WidgetEditorFlow.jsx';
import ScheduleBasicSection from './ScheduleBasicSection.jsx';
import { ScheduleStylePanel } from './WidgetStylePanels.jsx';

export default function ScheduleEditor({ s, set, page, blockId }) {
  return (
    <WidgetEditorFlow
      scope={blockId ? `${page?.id || 'draft'}:${blockId}` : ''}
      sections={[{
        id: 'content', primary: true,
        label: '내용',
        content: <ScheduleBasicSection s={s} set={set} />,
      },
        {
          id: 'style',
          label: '스타일',
          content: <ScheduleStylePanel s={s} set={set} />,
        }
      ]}
    />
  );
}