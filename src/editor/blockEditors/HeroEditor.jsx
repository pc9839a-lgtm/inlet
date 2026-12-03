import { WidgetEditorFlow } from '../ui/WidgetEditorFlow.jsx';
import HeroBasicSection from './HeroBasicSection.jsx';
import QuickDesignChoices from './QuickDesignChoices.jsx';
import HeroImageSection from './HeroImageSection.jsx';
import { HeroStylePanel } from './WidgetStylePanels.jsx';
import './HeroImageSection.css';

export default function HeroEditor({ s, set, Range, RichField, page, blockId }) {
  const stateKey = blockId ? `${page?.id || 'draft'}:${blockId}` : '';
  return (
    <WidgetEditorFlow className="hero-editor-flow editor-task-flow" data-editor-task="hero"
      tabScope={stateKey ? `${stateKey}:hero-tabs` : ''}
      tabs={[
        { id: 'content', label: '내용', content: <>
<HeroBasicSection s={s} set={set} RichField={RichField} />

      <section className="editor-task-section" aria-label="대표 화면 이미지">
        <HeroImageSection s={s} set={set} Range={Range} stateKey={stateKey} />
      </section>
        </> },
        { id: 'design', label: '디자인', content:
          <section className="hero-editor-design-controls" aria-label="디자인 설정">
        <QuickDesignChoices
          kind="hero"
          selected={s.imageMode === 'background' ? 'photo' : (s.align === 'center' ? 'center' : 'top')}
          choices={[
            { value: 'top', label: '정돈된 기본' },
            { value: 'center', label: '중앙 강조' },
            ...(s.image ? [{ value: 'photo', label: '사진 배경' }] : []),
          ]}
          onSelect={(look) => set(look === 'photo'
            ? { imageMode: 'background', imageFit: 'cover', align: 'center', overlay: true, overlayOpacity: 42, titleSize: 'large' }
            : { imageMode: 'top', imageFit: 'contain', align: look === 'center' ? 'center' : 'left', titleSize: 'large' })}
      />

        <HeroStylePanel s={s} set={set} theme={page?.theme} />
                </section> },
      ]}
    />
  );
}
