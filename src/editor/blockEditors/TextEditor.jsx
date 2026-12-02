import { WidgetEditorFlow } from '../ui/WidgetEditorFlow.jsx';
import RichField from '../RichField.jsx';
import QuickDesignChoices from './QuickDesignChoices.jsx';
import { InspectorDisclosure } from '../ui/InspectorDisclosure.jsx';
import { TextStylePanel } from './WidgetStylePanels.jsx';
import { WidgetSpacingControls } from './WidgetSpacingControls.jsx';
import './TextEditor.css';

export default function TextEditor({ s, set, page, blockId }) {
  return (
    <WidgetEditorFlow className="text-editor-flow editor-task-flow" data-editor-task="text">

      <RichField
        variant="v2"
        label="제목"
        placeholder="제목을 입력하세요"
        value={s.title}
        onChange={(value) => set({ title: value })}
      />
      <RichField
        variant="v2"
        label="본문"
        placeholder="본문 내용을 입력하세요"
        value={s.body}
        onChange={(value) => set({ body: value })}
      />

      <InspectorDisclosure label="디자인" className="text-editor-design" bodyClassName="text-editor-design-controls" persistKey={blockId ? `${page?.id || 'draft'}:${blockId}:text-design` : ''}>
<QuickDesignChoices
        kind="text"
        selected={s.layout || 'plain'}
        choices={[{ value: 'plain', label: '깔끔하게' }, { value: 'card', label: '카드형' }, { value: 'notice', label: '포인트' }]}
        onSelect={(layout) => set({ layout, align: layout === 'notice' ? 'center' : 'left', bgEnabled: false })}
      />
        <TextStylePanel s={s} set={set} theme={page?.theme} />
        <WidgetSpacingControls s={s} set={set} />
      </InspectorDisclosure>
    </WidgetEditorFlow>
  );
}
