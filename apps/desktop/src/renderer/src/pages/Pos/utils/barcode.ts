/**
 * Recognises a USB barcode scanner. Most scanners act as a keyboard: they type the code very quickly
 * and finish with Enter. No particular scanner model is assumed; only that speed.
 *
 * A burst counts as a scan when it has at least `minLength` characters, every key arrived within
 * `maxGapMs` of the previous one, and it ends with Enter. Slower typing resets the buffer, so a person
 * typing on the keyboard is never mistaken for a scanner.
 */
export interface ScanDetectorOptions {
  minLength?: number;
  maxGapMs?: number;
}

export interface ScanDetector {
  /** Feed one key; returns the scanned code when this key completes a scan, otherwise null. */
  push: (key: string, timeMs: number) => string | null;
  reset: () => void;
}

export function createScanDetector({ minLength = 4, maxGapMs = 60 }: ScanDetectorOptions = {}): ScanDetector {
  let buffer = '';
  let last = -Infinity;

  return {
    push(key, timeMs) {
      const gap = timeMs - last;
      last = timeMs;
      if (key === 'Enter') {
        const code = buffer;
        buffer = '';
        return code.length >= minLength && gap <= maxGapMs ? code : null;
      }
      if (key.length !== 1) {
        buffer = '';
        return null;
      }
      buffer = gap <= maxGapMs ? buffer + key : key;
      return null;
    },
    reset() {
      buffer = '';
      last = -Infinity;
    },
  };
}

/** True when the keystroke is going into a field, where it must be left alone. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== 'string') return false;
  const element = target as HTMLElement;
  return element.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName);
}
