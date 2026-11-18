import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { setDisplayFormats } from '../lib/format.js';
import { setExpiryWindows } from '../lib/stockRules.js';
import { edition } from '../edition/edition.js';
import { DEFAULT_SETTINGS, receiptProfile, restoreSettings, VALIDATORS, type FieldErrors, type ReceiptProfile, type Settings, type SettingsSection } from './settings.js';

/**
 * The one shared settings record. Pages read it from here instead of keeping their own copies.
 *
 * Settings are kept on this computer (local storage) until the database exists; nothing else is stored
 * there. Settings that steer shared rules (expiry windows, date and time formats) are applied to those
 * rules immediately, so every module follows them.
 */

/** One key per edition (medstock.settings.v1 for the Drug Store), so previews of both editions on one computer stay apart. */
const STORAGE_KEY = `${edition.storagePrefix}.settings.v1`;
/** Before Settings existed, the receipt paper width was remembered on its own; it is carried over once. */
const LEGACY_PAPER_KEY = `${edition.storagePrefix}.pos.paperWidth`;

function load(): Settings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) return restoreSettings(JSON.parse(raw));
    const legacyPaper = window.localStorage.getItem(LEGACY_PAPER_KEY);
    const settings = restoreSettings(null);
    if (legacyPaper === '58mm' || legacyPaper === '80mm') settings.receipt.paperWidth = legacyPaper;
    return settings;
  } catch {
    return restoreSettings(null);
  }
}

/** Points the shared rules at these settings. */
function apply(settings: Settings): void {
  setExpiryWindows(settings.inventory.expiryWarningDays);
  setDisplayFormats({ dateFormat: settings.business.dateFormat, timeFormat: settings.business.timeFormat });
}

export type SaveResult = { ok: true } | { ok: false; errors: FieldErrors; message: string };

interface SettingsValue {
  settings: Settings;
  /** What receipts print, from business and receipt settings. */
  receipt: ReceiptProfile;
  /** Validates and saves one section. Other sections are left exactly as they are. */
  saveSection: <S extends SettingsSection>(section: S, values: Settings[S]) => SaveResult;
}

const SettingsContext = createContext<SettingsValue | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(() => {
    const initial = load();
    apply(initial);
    return initial;
  });

  const saveSection = useCallback(<S extends SettingsSection>(section: S, values: Settings[S]): SaveResult => {
    const errors = (VALIDATORS[section] as (input: Settings[S]) => FieldErrors)(values);
    if (Object.keys(errors).length > 0) return { ok: false, errors, message: 'Some fields need attention. Nothing was saved.' };
    // Only this section changes; the rest is carried over exactly as it is.
    const saved: Settings = { ...settings, [section]: values };
    // The shared rules change before the re-render, so every page renders with the new values.
    apply(saved);
    setSettings(saved);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    } catch {
      return { ok: false, errors: {}, message: 'The settings apply now, but could not be kept on this computer. They will reset when the app restarts.' };
    }
    return { ok: true };
  }, [settings]);

  const value = useMemo<SettingsValue>(() => ({ settings, receipt: receiptProfile(settings), saveSection }), [settings, saveSection]);
  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsValue {
  const value = useContext(SettingsContext);
  if (!value) throw new Error('useSettings must be used inside SettingsProvider.');
  return value;
}

export { DEFAULT_SETTINGS };
