import { WidgetEditorFlow } from '../ui/WidgetEditorFlow.jsx';
import MapDisplaySection from './MapDisplaySection.jsx';
import MapPlaceSection from './MapPlaceSection.jsx';
import MapTransitSection from './MapTransitSection.jsx';
import { MapStylePanel } from './WidgetStylePanels.jsx';

export default function MapEditor({ s, set, page, blockId }) {
  return (
    <WidgetEditorFlow
      scope={blockId ? `${page?.id || 'draft'}:${blockId}` : ''}
      sections={[
        { id: 'content', primary: true, label: '장소', content: <MapPlaceSection s={s} set={set} /> },
        { id: 'transit', label: '교통', content: <MapTransitSection s={s} set={set} /> },
        { id: 'display', label: '표시', content: <MapDisplaySection s={s} set={set} /> },
        { id: 'style', label: '스타일', content: <MapStylePanel s={s} set={set} /> },
      ]}
    />
  );
}
