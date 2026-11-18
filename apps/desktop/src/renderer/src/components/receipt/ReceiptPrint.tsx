import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X } from 'lucide-react';
import { useSettings } from '../../settings/SettingsStore.js';
import type { SaleRecord } from '../../inventory/types.js';
import { Receipt, type PaperWidth } from './Receipt.js';
import './receipt.css';

/**
 * Receipt printing shared by the point of sale and Sales History.
 *
 * The page renders <PrintableReceipt> once. It portals a copy of the receipt outside the app root;
 * on screen that copy is hidden, and when printing the app root is hidden instead, so only the receipt
 * reaches the printer, at its own paper width, with no trailing blank pages. printReceipt() opens the
 * system print dialog, where the receipt printer is chosen. Printing never records or changes a sale.
 */

/**
 * The receipt paper width, from Settings (Receipt settings). Choosing a width beside a receipt saves it there,
 * so the POS, Sales history and Settings always use the same paper.
 */
export function usePaperWidth(): [PaperWidth, (value: PaperWidth) => void] {
  const { settings, saveSection } = useSettings();
  const choose = (value: PaperWidth) => {
    saveSection('receipt', { ...settings.receipt, paperWidth: value });
  };
  return [settings.receipt.paperWidth, choose];
}

export function PrintableReceipt({ sale, paper }: { sale: SaleRecord; paper: PaperWidth }) {
  const { receipt } = useSettings();
  return createPortal(
    <div className="receipt-print-root" aria-hidden="true">
      <Receipt sale={sale} profile={receipt} paper={paper} />
    </div>,
    document.body,
  );
}

export function printReceipt(): void {
  window.print();
}

export function PaperPicker({ paper, onChange }: { paper: PaperWidth; onChange: (value: PaperWidth) => void }) {
  return (
    <fieldset className="paper-picker">
      <legend>Receipt paper</legend>
      <div className="segmented">
        {(['80mm', '58mm'] as const).map((value) => (
          <label key={value} className={`segment${paper === value ? ' is-selected' : ''}`}>
            <input type="radio" name="receipt-paper" value={value} checked={paper === value} onChange={() => onChange(value)} />
            {value}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** An on-screen look at a receipt, with print. Opening it never changes the sale. */
export function ReceiptDialog({ sale, open, paper, onPaperChange, onClose }: {
  sale: SaleRecord;
  open: boolean;
  paper: PaperWidth;
  onPaperChange: (value: PaperWidth) => void;
  onClose: () => void;
}) {
  const { receipt } = useSettings();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="receipt-dialog"
      aria-labelledby="receipt-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === ref.current) onClose();
      }}
    >
      <header className="receipt-dialog-head">
        <h2 id="receipt-dialog-title">Receipt <span className="num">{sale.receiptNumber}</span></h2>
        <button className="icon-button" type="button" onClick={onClose} aria-label="Close receipt">
          <X size={18} />
        </button>
      </header>
      <div className="receipt-dialog-body">
        <Receipt sale={sale} profile={receipt} paper={paper} />
      </div>
      <footer className="receipt-dialog-foot">
        <PaperPicker paper={paper} onChange={onPaperChange} />
        <button className="button button-primary" type="button" onClick={printReceipt}>
          <Printer size={16} strokeWidth={1.75} aria-hidden="true" />
          Print receipt
        </button>
      </footer>
    </dialog>
  );
}
