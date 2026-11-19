import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { setDisplayFormats } from '../lib/format.js';
import { setExpiryWindows } from '../lib/stockRules.js';
import { edition } from '../edition/edition.js';
import { DEFAULT_SETTINGS, receiptProfile, restoreSettings, SETTINGS_REVISION, VALIDATORS, type FieldErrors, type ReceiptProfile, type Settings, type SettingsSection } from './settings.js';
import { fromServer, toServer } from './settingsSync.js';

/**
 * The one shared settings record. Pages read it from here instead of keeping their own copies.
 *
 * The record is kept in the database (business_settings), so it is part of every backup and survives a
 * reinstall or a new computer. This computer keeps a copy (local storage) only so the right values show at
 * once while the database answers; nothing else is stored there. Settings that steer shared rules (expiry
 * windows, date and time formats) are applied to those rules immediately, so every module follows them.
 */

/** One key per edition (medstock.settings.v1 for the Drug Store), so previews of both editions on one computer stay apart. */
const STORAGE_KEY = `${edition.storagePrefix}.settings.v1`;
/** Before Settings existed, the receipt paper width was remembered on its own; it is carried over once. */
const LEGACY_PAPER_KEY = `${edition.storagePrefix}.pos.paperWidth`;

function load(): { settings: Settings; savedHere: boolean } {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) return { settings: restoreSettings(JSON.parse(raw)), savedHere: true };
    const legacyPaper = window.localStorage.getItem(LEGACY_PAPER_KEY);
    const settings = restoreSettings(null);
    if (legacyPaper === '58mm' || legacyPaper === '80mm') settings.receipt.paperWidth = legacyPaper;
    return { settings, savedHere: false };
  } catch {
    return { settings: restoreSettings(null), savedHere: false };
  }
}

function keepCopy(settings: Settings): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...settings, revision: SETTINGS_REVISION }));
    return true;
  } catch {
    return false;
  }
}

/** Points the shared rules at these settings. */
function apply(settings: Settings): void {
  setExpiryWindows(settings.inventory.expiryWarningDays);
  setDisplayFormats({ dateFormat: settings.business.dateFormat, timeFormat: settings.business.timeFormat });
}

const bridge = () => (typeof window !== 'undefined' ? window.pos?.settings : undefined);

export type SaveResult = { ok: true } | { ok: false; errors: FieldErrors; message: string };

interface SettingsValue {
  settings: Settings;
  /** What receipts print, from business and receipt settings. */
  receipt: ReceiptProfile;
  /** Validates and saves one section (to the database). Other sections are left exactly as they are. */
  saveSection: <S extends SettingsSection>(section: S, values: Settings[S]) => Promise<SaveResult>;
}

const SettingsContext = createContext<SettingsValue | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [initial] = useState(load);
  const [settings, setSettings] = useState<Settings>(() => {
    apply(initial.settings);
    return initial.settings;
  });
  const latest = useRef(settings);

  const adopt = useCallback((next: Settings) => {
    // The shared rules change before the re-render, so every page renders with the new values.
    apply(next);
    latest.current = next;
    setSettings(next);
    keepCopy(next);
  }, []);

  // The database's record replaces this computer's copy. Settings saved only on this computer by an earlier
  // version are moved into the database once.
  useEffect(() => {
    const settingsBridge = bridge();
    if (!settingsBridge) return undefined;
    let cancelled = false;
    void settingsBridge.get().then(async (result) => {
      if (cancelled || !result.success) return;
      if (result.data.app === null && initial.savedHere) {
        const moved = await settingsBridge.save(toServer(latest.current));
        if (!cancelled && moved.success) adopt(fromServer(moved.data, latest.current));
        return;
      }
      adopt(fromServer(result.data, latest.current));
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [adopt, initial.savedHere]);

  const saveSection = useCallback(async <S extends SettingsSection>(section: S, values: Settings[S]): Promise<SaveResult> => {
    const errors = (VALIDATORS[section] as (input: Settings[S]) => FieldErrors)(values);
    if (Object.keys(errors).length > 0) return { ok: false, errors, message: 'Some fields need attention. Nothing was saved.' };
    // Only this section changes; the rest is carried over exactly as it is.
    const next: Settings = { ...latest.current, [section]: values };
    const settingsBridge = bridge();
    if (settingsBridge) {
      const result = await settingsBridge.save(toServer(next)).catch(() => null);
      if (!result || !result.success) return { ok: false, errors: {}, message: `The settings could not be saved. ${result && !result.success ? result.message : 'The local service did not answer.'}` };
      adopt(fromServer(result.data, next));
      return { ok: true };
    }
    // Without the desktop bridge (a browser preview), this computer's copy is the only record.
    apply(next);
    latest.current = next;
    setSettings(next);
    if (!keepCopy(next)) return { ok: false, errors: {}, message: 'The settings apply now, but could not be kept on this computer. They will reset when the app restarts.' };
    return { ok: true };
  }, [adopt]);

  const value = useMemo<SettingsValue>(() => ({ settings, receipt: receiptProfile(settings), saveSection }), [settings, saveSection]);
  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsValue {
  const value = useContext(SettingsContext);
  if (!value) throw new Error('useSettings must be used inside SettingsProvider.');
  return value;
}

export { DEFAULT_SETTINGS };
