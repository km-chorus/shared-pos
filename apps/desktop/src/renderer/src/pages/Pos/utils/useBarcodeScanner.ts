import { useEffect, useRef } from 'react';
import { createScanDetector, isEditableTarget } from './barcode.js';

/**
 * Listens for scanner bursts while the POS screen is open and nothing else has focus.
 * Keys typed into any input, select or text area are ignored here (those fields handle their own
 * Enter), and the listener is removed when the POS screen closes, so other pages are unaffected.
 */
export function useBarcodeScanner(onScan: (code: string) => void, enabled: boolean): void {
  const handler = useRef(onScan);
  handler.current = onScan;

  useEffect(() => {
    if (!enabled) return undefined;
    const detector = createScanDetector();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.altKey || event.metaKey || isEditableTarget(event.target)) {
        detector.reset();
        return;
      }
      const code = detector.push(event.key, event.timeStamp);
      if (code) {
        event.preventDefault();
        handler.current(code);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled]);
}
