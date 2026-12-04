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
  // Only appearance sections belong in design; booking rules, contact info
  // and other behavior remain reachable with the content.
  const appearanceIds = new Set(['style', 'design']);
  const design = optional.filter(section => appearanceIds.has(section.id));
  const extra = optional.filter(section => !appearanceIds.has(section.id));
  const renderPrimary = () => (
    <div className="widget-editor-main">
      {primary.map(section => (
        <section className="widget-editor-primary" key={section.id} aria-label={section.label}>
          {section.heading && <h3>{section.label}</h3>}
          {section.content}
        </section>
      ))}
    </div>
  );
  const renderOptions = (options) => options.length > 0 && (
    <div className="widget-editor-options" aria-label="추가 설정">
      {options.map(section => (
        <InspectorDisclosure key={section.id}
          label={section.label}
          className={`widget-editor-option widget-editor-option-${section.id}`}
          persistKey={scope ? `${scope}:widget-option:${section.id}` : ''}>
          {section.content}
        </InspectorDisclosure>
      ))}
    </div>
  );
  if (design.length > 0) {
    const key = scope ? `${scope}:section-tabs` : '';
    const sectionTabs = [
      { id: 'content', label: '내용', content: <>{renderPrimary()}{renderOptions(extra)}</> },
      { id: 'design', label: '디자인', content: <div className="widget-editor-options">
        {design.map(section => <section className={`widget-editor-option widget-editor-option-${section.id}`} key={section.id} aria-label="디자인 설정">{section.content}</section>)}
      </div> },
    ];
    return <div {...surfaceProps} className={classes} data-widget-editor="tabbed">
      <EditorTabs key={key} tabs={sectionTabs} defaultTab="content" keepMounted persistKey={key} />
    </div>;
  }
  return (
    <div {...surfaceProps} className={classes} data-widget-editor="content-first">
      {renderPrimary()}
      {renderOptions(optional)}
    </div>
  );
}
