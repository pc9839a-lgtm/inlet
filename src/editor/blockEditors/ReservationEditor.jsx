import { WidgetEditorFlow } from '../ui/WidgetEditorFlow.jsx';
import ReservationBasicSection from './ReservationBasicSection.jsx';
import ReservationFieldsStep from './ReservationFieldsStep.jsx';
import ReservationTimeSection from './ReservationTimeSection.jsx';
import FormDesignSection from './FormDesignSection.jsx';

export default function ReservationEditor({ s, set, page, blockId }) {
  return (
    <WidgetEditorFlow
      scope={blockId ? `${page?.id || 'draft'}:${blockId}` : ''}
      sections={[
        {
          id: 'content', primary: true,
          label: '내용',
          content: <ReservationBasicSection s={s} set={set} />,
        },
        {
          id: 'schedule', primary: true, heading: true,
          label: '예약 시간',
          content: <ReservationTimeSection s={s} set={set} />,
        },
        {
          id: 'items',
          label: '입력 항목',
          content: <ReservationFieldsStep s={s} set={set} />,
        },
        {
          id: 'style',
          label: '스타일',
          content: <FormDesignSection s={s} set={set} />,
        },
      ]}
    />
  );
}
