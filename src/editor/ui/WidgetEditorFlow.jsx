import { EditorTabs } from './EditorTabs.jsx';
import { InspectorDisclosure } from './InspectorDisclosure.jsx';

// One content surface per widget. Primary fields and list actions never
// compete with style tabs. Optional controls keep native summary semantics
// and their original draft-bound components, with no second settings model.
export function WidgetEditorFlow({ sections, tabs, tabScope = '', scope = '', className = '', children, ...surfaceProps }) {
  const classes = [...new Set(['widget-editor-flow', 'editor-task-flow', ...className.split(/\s+/).filter(Boolean)])].join(' ');
  // Opt-in true tabs retain mounted controls (uploads, crop and local input state).
  if (tabs) return <div {...surfaceProps} className={classes} data-widget-editor="tabbed"><EditorTabs key={tabScope} tabs={tabs} defaultTab="content" keepMounted persistKey={tabScope} /></div>;
  // Existing direct editors use the very same root and spacing owner.
  if (!sections) return <div {...surfaceProps} className={classes} data-widget-editor="content-first">{children}</div>;
  const primary = sections.filter(section => section.primary);
  const optional = sections.filter(section => !section.primary);
  return (
    <div {...surfaceProps} className={classes} data-widget-editor="content-first">
      <div className="widget-editor-main">
        {primary.map(section => (
          <section className="widget-editor-primary" key={section.id} aria-label={section.label}>
            {section.heading && <h3>{section.label}</h3>}
            {section.content}
          </section>
        ))}
      </div>
      {optional.length > 0 && <div className="widget-editor-options" aria-label="추가 설정">
        {optional.map(section => (
          <InspectorDisclosure key={section.id}
            label={['style', 'design'].includes(section.id) ? '디자인' : section.label}
            className={`widget-editor-option widget-editor-option-${section.id}`}
            persistKey={scope ? `${scope}:widget-option:${section.id}` : ''}>
            {section.content}
          </InspectorDisclosure>
        ))}
      </div>}
    </div>
  );
}
