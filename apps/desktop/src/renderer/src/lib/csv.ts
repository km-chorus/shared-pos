/** CSV helpers shared by every export (products, sales, reports). */

/** What an export covers: the rows as filtered, everything in the selected date range, or every record. */
export type ExportScope = 'filtered' | 'range' | 'all';

/** Quotes a value when it holds a comma, quote or line break, and neutralises spreadsheet formulas. */
export function escapeCsvValue(value: string | number | null): string {
  if (value === null) return '';
  let text = String(value);
  if (/^[=+\-@]/.test(text) && typeof value === 'string') text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Rows to CSV text with Windows line endings, the format Excel opens cleanly. */
export function toCsv(headers: string[], rows: Array<Array<string | number | null>>): string {
  return [headers, ...rows].map((row) => row.map(escapeCsvValue).join(',')).join('\r\n');
}

/** Starts a file download in the renderer; a byte-order mark keeps "₵" and accents intact in Excel. */
export function downloadCsv(csv: string, fileName: string): void {
  const blob = new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
