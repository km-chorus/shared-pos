import { useEffect, useState } from 'react';
import { useSettings } from '../../settings/SettingsStore.js';
import { VALIDATORS, type FieldErrors, type Settings, type SettingsSection } from '../../settings/settings.js';

export interface SectionFeedback {
  tone: 'success' | 'error' | 'info';
  message: string;
}

/**
 * A working copy of one settings section. Nothing reaches the shared settings until Save; Cancel puts the
 * saved values back. Errors show after the first save attempt and update as the owner types.
 */
export function useSectionDraft<S extends SettingsSection>(section: S, label: string, onDirtyChange: (dirty: boolean) => void) {
  const { settings, saveSection } = useSettings();
  const saved = settings[section];
  const [draft, setDraft] = useState<Settings[S]>(saved);
  const [attempted, setAttempted] = useState(false);
  const [feedback, setFeedback] = useState<SectionFeedback | null>(null);

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  useEffect(() => onDirtyChange(dirty), [dirty]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onDirtyChange(false), []); // eslint-disable-line react-hooks/exhaustive-deps

  const errors: FieldErrors = attempted ? (VALIDATORS[section] as (values: Settings[S]) => FieldErrors)(draft) : {};

  const update = (patch: Partial<Settings[S]>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setFeedback(null);
  };

  const save = () => {
    setAttempted(true);
    const result = saveSection(section, draft);
    if (result.ok) {
      setAttempted(false);
      setFeedback({ tone: 'success', message: `${label} saved.` });
    } else {
      setFeedback({ tone: 'error', message: result.message });
      const first = Object.keys(result.errors)[0];
      if (first) window.requestAnimationFrame(() => document.getElementById(`setting-${first}`)?.focus());
    }
  };

  const cancel = () => {
    setDraft(saved);
    setAttempted(false);
    setFeedback({ tone: 'info', message: 'Changes discarded. The saved settings are unchanged.' });
  };

  return { draft, update, errors, dirty, save, cancel, feedback, setFeedback, saved };
}
