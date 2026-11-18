import { useRef } from 'react';
import { ChevronDown, Download } from 'lucide-react';
import type { ExportScope } from '../../lib/csv.js';
import './exportMenu.css';

interface ExportMenuProps {
  counts: Record<ExportScope, number>;
  rangeLabel: string;
  disabled: boolean;
  /** Record name in the plural ("sales") and the singular ("sale"). */
  noun: string;
  singular: string;
  /** Label of the every-record option, for example "All sales records". */
  allLabel: string;
  /** Which filters the date-range option ignores, for example "search, payment and status filters". */
  ignoredFilters: string;
  onExport: (scope: ExportScope) => void;
}

/** Export to CSV: the table as filtered, the selected date range, or every record. */
export function ExportMenu({ counts, rangeLabel, disabled, noun, singular, allLabel, ignoredFilters, onExport }: ExportMenuProps) {
  const ref = useRef<HTMLDetailsElement>(null);
  const options: Array<{ scope: ExportScope; label: string; note: string }> = [
    { scope: 'filtered', label: 'Matching current filters', note: 'Exactly the rows in the table' },
    { scope: 'range', label: `All ${noun}: ${rangeLabel.toLowerCase()}`, note: `Ignores ${ignoredFilters}` },
    { scope: 'all', label: allLabel, note: `Every ${singular}, any date` },
  ];
  const choose = (scope: ExportScope) => {
    if (ref.current) ref.current.open = false;
    onExport(scope);
  };
  return (
    <details ref={ref} className={`dropdown-menu export-menu${disabled ? ' is-disabled' : ''}`}>
      <summary className="button" aria-disabled={disabled} onClick={(event) => { if (disabled) event.preventDefault(); }}>
        <Download size={16} strokeWidth={1.75} aria-hidden="true" />
        Export {noun}
        <ChevronDown size={15} aria-hidden="true" />
      </summary>
      <div className="dropdown-panel export-panel" role="menu">
        <strong>Export to CSV</strong>
        {options.map((option) => (
          <button key={option.scope} type="button" role="menuitem" className="export-option" disabled={counts[option.scope] === 0} onClick={() => choose(option.scope)}>
            <span className="export-option-label">{option.label}</span>
            <span className="export-option-note">{option.note}</span>
            <span className="export-option-count num">{counts[option.scope]}</span>
          </button>
        ))}
      </div>
    </details>
  );
}
