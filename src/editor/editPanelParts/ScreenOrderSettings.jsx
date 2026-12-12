import React from 'react';
import { createPortal } from 'react-dom';
import { META } from '../../config/blockMeta.jsx';
import { InspectorBlockSwitch } from './InspectorBlockSwitch.jsx';
import { isExplicitlyHidden } from './screenOrderIdentityModel.js';
import '../blockEditors/EditorTaskLayout.css';

// The selected block's original editor is the task surface. Avoid a second
// "content/design" rail that looks like tabs but only scrolls the Inspector.
export function ScreenOrderSettings({ block, identity, renderBlockEditor, actions, navigation, toolbarTarget }) {
  const metaType = block.s?.widgetMode === 'youtube' ? 'youtube' : block.type;
  const meta = META[metaType] || META.text;
  const title = identity?.customLabel || identity?.contentTitle || `${meta.label}${identity?.repeated ? ` ${identity.occurrence}` : ''}`;
  const controls = <div className="editor-selected-block-tools"><InspectorBlockSwitch navigation={navigation} />{actions}</div>;
  const Icon = meta.icon;

  return (
    <div className="screen-order-v2-settings-view">
      <header className="screen-order-v2-settings-header">
        <div className="screen-order-v2-settings-title">
          <span className="editor-inspector-kind-icon" title={meta.label}><Icon size={17} aria-hidden="true" /></span>
          <div className="editor-inspector-selected-copy">
            {title !== meta.label && !identity?.repeated && <span className="editor-inspector-section-label editor-visually-hidden">{meta.label}</span>}
            <h2 tabIndex={-1} title={title}>{title}</h2>
          </div>
          {isExplicitlyHidden(block) && <span className="screen-order-settings-hidden" role="status">숨김</span>}
          {toolbarTarget ? createPortal(controls, toolbarTarget) : controls}
        </div>
      </header>
      <div
        id={`editor-block-settings-${block.id}`}
        className="screen-order-v2-settings"
        data-block-settings-id={block.id}
        data-scroll-region="block-settings"
        role="group"
        aria-label={`${meta.label} 상세 설정`}
      >
        {renderBlockEditor(block)}
      </div>
    </div>
  );
}
