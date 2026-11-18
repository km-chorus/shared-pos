import { useRef, useState } from 'react';
import { ImageUp, Trash2 } from 'lucide-react';
import { Field, SelectInput, TextArea, TextInput } from '../../../components/ui/form/FormControls.js';
import { DATE_FORMATS, TIME_FORMATS, type DateFormat, type TimeFormat } from '../../../lib/format.js';
import { LOCALE, LOGO_TYPES, MAX_LOGO_BYTES } from '../../../settings/settings.js';
import { SectionFrame, SettingsCard } from '../components/SectionFrame.js';
import { useSectionDraft } from '../useSectionDraft.js';
import { edition } from '../../../edition/edition.js';

/** Business details used on receipts and reports, and the date and time styles used everywhere. */
export function BusinessSection({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const { draft, update, errors, dirty, save, cancel, feedback, setFeedback } = useSectionDraft('business', 'Business information', onDirtyChange);
  const [logoError, setLogoError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const field = (name: keyof typeof draft) => ({ id: `setting-${name}`, invalid: Boolean(errors[name]) });

  const chooseLogo = (file: File | undefined) => {
    setLogoError(null);
    if (!file) return;
    if (!LOGO_TYPES.includes(file.type)) { setLogoError('Choose a PNG, JPEG or WebP image.'); return; }
    if (file.size > MAX_LOGO_BYTES) { setLogoError(`Choose an image under ${Math.round(MAX_LOGO_BYTES / 1024)} KB.`); return; }
    const reader = new FileReader();
    reader.onload = () => update({ logoDataUrl: String(reader.result) });
    reader.onerror = () => setLogoError('The image could not be read. Try another file.');
    reader.readAsDataURL(file);
  };

  return (
    <SectionFrame
      title="Business information"
      description="Your shop’s details. Receipts use them unless Receipt settings give different ones, and the date and time styles apply across the app."
      feedback={feedback}
      onDismissFeedback={() => setFeedback(null)}
      actions={{ dirty, onSave: save, onCancel: cancel }}
    >
      <SettingsCard title="Business details">
        <div className="settings-grid">
          <Field id="setting-name" label="Business name" required error={errors.name}>
            <TextInput {...field('name')} maxLength={80} value={draft.name} onChange={(event) => update({ name: event.target.value })} />
          </Field>
          <Field id="setting-phone" label="Phone number" required error={errors.phone}>
            <TextInput {...field('phone')} type="tel" maxLength={20} value={draft.phone} placeholder="024 123 4567" onChange={(event) => update({ phone: event.target.value })} />
          </Field>
          <Field id="setting-address" label="Business address" required error={errors.address} className="span-all">
            <TextArea {...field('address')} rows={2} maxLength={160} value={draft.address} placeholder="Street, area and town" onChange={(event) => update({ address: event.target.value })} />
          </Field>
          <Field id="setting-email" label="Email address" aside="Optional" error={errors.email}>
            <TextInput {...field('email')} type="email" maxLength={120} value={draft.email} onChange={(event) => update({ email: event.target.value })} />
          </Field>
          <Field id="setting-gpsAddress" label="Ghana Post GPS address" aside="Optional" error={errors.gpsAddress}>
            <TextInput {...field('gpsAddress')} className="is-upper" maxLength={12} value={draft.gpsAddress} placeholder="GA-123-4567" onChange={(event) => update({ gpsAddress: event.target.value.toUpperCase() })} />
          </Field>
        </div>
      </SettingsCard>

      <SettingsCard title="Logo">
        <div className="logo-row">
          <div className="logo-preview" aria-live="polite">
            {draft.logoDataUrl ? <img src={draft.logoDataUrl} alt="Business logo preview" /> : <span>No logo</span>}
          </div>
          <div className="logo-copy">
            <p className="field-hint">PNG, JPEG or WebP, under {Math.round(MAX_LOGO_BYTES / 1024)} KB. Shown on receipts when switched on in Receipt settings, printed in black and white.</p>
            {logoError && <p className="field-error" role="alert">{logoError}</p>}
            <div className="logo-actions">
              <input ref={fileRef} id="setting-logo" className="visually-hidden" type="file" accept={LOGO_TYPES.join(',')} onChange={(event) => { chooseLogo(event.target.files?.[0]); event.target.value = ''; }} />
              <button className="button button-small" type="button" onClick={() => fileRef.current?.click()}>
                <ImageUp size={15} strokeWidth={1.75} aria-hidden="true" />
                {draft.logoDataUrl ? 'Replace logo' : 'Upload logo'}
              </button>
              {draft.logoDataUrl && (
                <button className="button button-small button-quiet" type="button" onClick={() => update({ logoDataUrl: null })}>
                  <Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
                  Remove
                </button>
              )}
            </div>
          </div>
        </div>
      </SettingsCard>

      <SettingsCard title="Region and formats">
        <div className="settings-grid">
          <div className="field">
            <span className="field-label">Currency</span>
            <p className="settings-fixed">{LOCALE.currency} · {LOCALE.currencyCode}</p>
          </div>
          <div className="field">
            <span className="field-label">Country and time zone</span>
            <p className="settings-fixed">{LOCALE.country} · {LOCALE.timeZone}</p>
          </div>
          <Field id="setting-dateFormat" label="Date format" error={errors.dateFormat}>
            <SelectInput {...field('dateFormat')} value={draft.dateFormat} onChange={(event) => update({ dateFormat: event.target.value as DateFormat })}>
              {Object.entries(DATE_FORMATS).map(([value, example]) => <option key={value} value={value}>{example}</option>)}
            </SelectInput>
          </Field>
          <Field id="setting-timeFormat" label="Time format" error={errors.timeFormat}>
            <SelectInput {...field('timeFormat')} value={draft.timeFormat} onChange={(event) => update({ timeFormat: event.target.value as TimeFormat })}>
              {Object.entries(TIME_FORMATS).map(([value, example]) => <option key={value} value={value}>{example}</option>)}
            </SelectInput>
          </Field>
        </div>
        <p className="field-hint">The {edition.editionLabel} edition works in Ghana cedis only. Dates in exports stay as YYYY-MM-DD so spreadsheets sort them correctly.</p>
      </SettingsCard>
    </SectionFrame>
  );
}
