import { Receipt } from '../../../components/receipt/Receipt.js';
import { Field, Switch, TextInput } from '../../../components/ui/form/FormControls.js';
import { useInventory } from '../../../inventory/InventoryStore.js';
import { receiptProfile, type PaperWidth } from '../../../settings/settings.js';
import { useSettings } from '../../../settings/SettingsStore.js';
import { SectionFrame, SettingsCard } from '../components/SectionFrame.js';
import { useSectionDraft } from '../useSectionDraft.js';

/**
 * What printed receipts show. The preview is the POS receipt itself, drawn from the most recent sale with
 * the values being edited, so it changes as the owner types.
 */
export function ReceiptSection({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const { draft, update, errors, dirty, save, cancel, feedback, setFeedback } = useSectionDraft('receipt', 'Receipt settings', onDirtyChange);
  const { settings } = useSettings();
  const store = useInventory();
  const business = settings.business;
  const sample = [...store.sales].sort((left, right) => right.soldAt.localeCompare(left.soldAt))[0];
  const profile = receiptProfile({ business, receipt: draft });
  const field = (name: keyof typeof draft) => ({ id: `setting-${name}`, invalid: Boolean(errors[name]) });

  return (
    <SectionFrame
      title="Receipt settings"
      description="What printed receipts show. Leave the header, address or phone blank to use your business information."
      feedback={feedback}
      onDismissFeedback={() => setFeedback(null)}
      actions={{ dirty, onSave: save, onCancel: cancel }}
    >
      <div className="receipt-settings-layout">
        <div className="receipt-settings-form">
          <SettingsCard title="Header and footer">
            <div className="settings-grid">
              <Field id="setting-header" label="Receipt header (business name)" aside="Optional" error={errors.header} className="span-all">
                <TextInput {...field('header')} maxLength={60} value={draft.header} placeholder={business.name} onChange={(event) => update({ header: event.target.value })} />
              </Field>
              <Field id="setting-address" label="Receipt address" aside="Optional" error={errors.address} className="span-all">
                <TextInput {...field('address')} maxLength={160} value={draft.address} placeholder={business.address || 'Uses the business address'} onChange={(event) => update({ address: event.target.value })} />
              </Field>
              <Field id="setting-phone" label="Receipt phone number" aside="Optional" error={errors.phone} className="span-all">
                <TextInput {...field('phone')} type="tel" maxLength={20} value={draft.phone} placeholder={business.phone || 'Uses the business phone'} onChange={(event) => update({ phone: event.target.value })} />
              </Field>
              <Field id="setting-footer" label="Footer message" aside="Optional" error={errors.footer} className="span-all">
                <TextInput {...field('footer')} maxLength={160} value={draft.footer} onChange={(event) => update({ footer: event.target.value })} />
              </Field>
            </div>
          </SettingsCard>

          <SettingsCard title="Paper">
            <fieldset className="field direction-field">
              <legend className="field-label">Paper width</legend>
              <div className="segmented" role="radiogroup" aria-label="Paper width">
                {(['80mm', '58mm'] as PaperWidth[]).map((width) => (
                  <label key={width} className={`segment${draft.paperWidth === width ? ' is-selected' : ''}`}>
                    <input type="radio" name="setting-paper" checked={draft.paperWidth === width} onChange={() => update({ paperWidth: width })} />
                    {width}
                  </label>
                ))}
              </div>
              <p className="field-hint">Used by the POS and Sales history. Choosing a width beside a receipt there changes this setting too.</p>
            </fieldset>
          </SettingsCard>

          <SettingsCard title="What to show">
            <Switch id="setting-showLogo" label="Business logo" description={business.logoDataUrl ? 'Printed at the top, in black and white.' : 'Upload a logo in Business information first.'} checked={draft.showLogo && Boolean(business.logoDataUrl)} disabled={!business.logoDataUrl} onChange={(showLogo) => update({ showLogo })} />
            <Switch id="setting-showReference" label="Receipt reference" description="The sale number, for example DS-026028. Needed to find a sale later." checked={draft.showReference} onChange={(showReference) => update({ showReference })} />
            <Switch id="setting-showPaymentMethod" label="Payment method" description="Cash or Mobile Money, with the MoMo transaction ID when one was entered." checked={draft.showPaymentMethod} onChange={(showPaymentMethod) => update({ showPaymentMethod })} />
            <Switch id="setting-showAmountReceived" label="Amount received" description="What the customer handed over or sent." checked={draft.showAmountReceived} onChange={(showAmountReceived) => update({ showAmountReceived })} />
            <Switch id="setting-showChange" label="Change due" description="The change given back." checked={draft.showChange} onChange={(showChange) => update({ showChange })} />
            <Switch id="setting-customer" label="Customer information" description="Not available: the POS does not record customer details." checked={false} disabled onChange={() => undefined} />
          </SettingsCard>
        </div>

        <aside className="receipt-settings-preview" aria-label="Receipt preview">
          <p className="receipt-stage-label">Live preview · {draft.paperWidth}{dirty ? ' · not saved yet' : ''}</p>
          <div className="receipt-preview-stage">
            {sample ? <Receipt sale={sample} profile={profile} paper={draft.paperWidth} /> : <p className="field-hint">The preview appears once sales have loaded.</p>}
          </div>
          {sample && <p className="field-hint">Shown with sale {sample.receiptNumber}. Previewing never changes a sale.</p>}
        </aside>
      </div>
    </SectionFrame>
  );
}
