import type { DateRange } from '../../../lib/dateRange.js';
import type { ReportQuery } from '../utils/reportQuery.js';

/** What every report body receives from the report page. */
export interface ReportBodyProps {
  query: ReportQuery;
  range: DateRange;
  /** "Last 30 days", "1 Oct 2026 – 31 Oct 2026". */
  rangeText: string;
  now: Date;
  /** Range for file names, for example "2026-10-17-to-2026-11-15". */
  slug: string;
  onExported: (message: string) => void;
}
