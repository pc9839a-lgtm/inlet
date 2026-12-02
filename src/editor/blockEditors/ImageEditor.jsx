import { WidgetEditorFlow } from '../ui/WidgetEditorFlow.jsx';
import { InspectorDisclosure } from '../ui/InspectorDisclosure.jsx';
import { ToggleRow } from '../ui/index.js';
import ImageBasicSection from './ImageBasicSection.jsx';
import QuickDesignChoices from './QuickDesignChoices.jsx';
import ImageCaptionSection from './ImageCaptionSection.jsx';
import ImageDisplayControls from './ImageDisplayControls.jsx';
import ImageGalleryDisplaySection from './ImageGalleryDisplaySection.jsx';
import useImageEditorState from './useImageEditorState.js';
import { WidgetSpacingControls } from './WidgetSpacingControls.jsx';
import './ImageEditor.css';

export default function ImageEditor({ s, set, block, page, blockId }) {
  const imageState = useImageEditorState({ s, set });
  const gridGallery = s.mode === 'gallery' && s.galleryLayout === 'grid';

  return (
    <WidgetEditorFlow className="image-editor-flow editor-task-flow" data-editor-task="image">
      <section className="editor-task-section image-primary-task" aria-label="사진과 설명">

      <ImageBasicSection
        s={s}
        set={set}
        gallery={imageState.gallery}
        storageSummary={imageState.storageSummary}
        updateGallery={imageState.updateGallery}
        removeGallery={imageState.removeGallery}
        updateSingleImage={imageState.updateSingleImage}
      />
      <ImageCaptionSection s={s} set={set} />


      </section>
      <section className="editor-task-section editor-task-secondary" aria-label="사진 디자인">
      <InspectorDisclosure label="사진 꾸미기" className="image-editor-more" bodyClassName="image-editor-more-controls" persistKey={(blockId || block?.id) ? `${page?.id || 'draft'}:${blockId || block.id}:image-design` : ''}>
{!gridGallery && <QuickDesignChoices
        kind="image"
        selected={imageState.display}
        choices={[{ value: 'original', label: '전체 사진' }, { value: 'fill', label: '꽉 채우기' }]}
        onSelect={imageState.changeDisplay}
        title="사진 배치"
      />}
        {!gridGallery && <ImageDisplayControls
          display={imageState.display}
          s={s}
          set={set}
          editSrc={imageState.editSrc}
          blockId={block?.id}
          cropOpen={imageState.cropOpen}
          setCropOpen={imageState.setCropOpen}
          changeDisplay={imageState.changeDisplay}
        />}
        <ToggleRow label="모서리 둥글게" checked={Boolean(s.rounded)} onChange={(value) => set({ rounded: value })} />
        <ImageGalleryDisplaySection s={s} set={set} />
        <WidgetSpacingControls s={s} set={set} padding={false} defaultMargin={12} />
      </InspectorDisclosure>
      </section>
    </WidgetEditorFlow>
  );
}
