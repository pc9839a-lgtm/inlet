export function SegmentedControl({ label, value, options = [], onChange, iconOnly = false }) {
  const singleRow = options.length > 0 && options.length <= 3;
  return (
    <div className="editor-segmented-v2" data-single-row={singleRow} role="group" aria-label={label}>
      <span className="editor-control-v2-copy">
        <strong>{label}</strong>
      </span>
      <div className="editor-segmented-v2-options" data-single-row={singleRow}>
        {options.map(({ value: optionValue, label: optionLabel, icon: Icon }) => (
          <button
            key={optionValue}
            type="button"
            aria-label={iconOnly && Icon ? optionLabel : undefined}
            title={iconOnly && Icon ? optionLabel : undefined}
            aria-pressed={String(value) === String(optionValue)}
            onClick={(event) => {
              const button = event.currentTarget;
              const wasFocused = document.activeElement === button;
              const scope = button.closest('[data-block-settings-id]');
              const blockId = scope?.id;
              onChange(optionValue);
              // Preserve keyboard focus if the controlled editor remounts.
              if (wasFocused && blockId) requestAnimationFrame(() => {
                if (document.activeElement !== document.body && document.activeElement !== button) return;
                const nextScope = document.getElementById(blockId);
                const group = [...(nextScope?.querySelectorAll('.editor-segmented-v2') || [])].find(node => node.getAttribute('aria-label') === label);
                const next = group?.querySelector('button[aria-pressed="true"]');
                if (next?.getClientRects().length) next.focus({ preventScroll: true });
              });
            }}
          >
            {Icon && <Icon size={16} aria-hidden="true" />}
            {(!iconOnly || !Icon) && <span>{optionLabel}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}
