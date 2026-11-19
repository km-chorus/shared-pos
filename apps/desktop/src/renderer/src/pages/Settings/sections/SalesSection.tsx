import { Info } from 'lucide-react';
import { Switch } from '../../../components/ui/form/FormControls.js';
import { PAYMENT_METHODS } from '../../../inventory/types.js';
import type { PrintPreference } from '../../../settings/settings.js';
import { SectionFrame, SettingsCard } from '../components/SectionFrame.js';
import { useSectionDraft } from '../useSectionDraft.js';

const PRINT_OPTIONS: Array<{ value: PrintPreference; label: string; description: string }> = [
  { value: 'auto', label: 'Open the print dialog after every sale (recommended)', description: 'The Windows print dialog opens by itself; choose the receipt printer there. Cancelling it does not affect the sale.' },
  { value: 'preview', label: 'Show the receipt, print when I choose', description: 'After each sale the receipt appears with a Print button.' },
];

/** How the point of sale behaves. Payment rules themselves (Cash or confirmed MoMo, stock checks) never change. */
export function SalesSection({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const { draft, update, errors, dirty, save, cancel, feedback, setFeedback } = useSectionDraft('sales', 'Sales preferences', onDirtyChange);

  return (
    <SectionFrame
      title="Sales preferences"
      description="How the point of sale behaves. These settings change convenience only: every sale is still checked for stock, expiry and payment."
      feedback={feedback}
      onDismissFeedback={() => setFeedback(null)}
      actions={{ dirty, onSave: save, onCancel: cancel }}
    >
      <SettingsCard title="Payment">
        <fieldset className="field direction-field">
          <legend className="field-label">Default payment method</legend>
          <div className="segmented" role="radiogroup" aria-label="Default payment method">
            {PAYMENT_METHODS.map((method) => (
              <label key={method} className={`segment${draft.defaultPaymentMethod === method ? ' is-selected' : ''}`}>
                <input type="radio" name="setting-defaultPaymentMethod" checked={draft.defaultPaymentMethod === method} onChange={() => update({ defaultPaymentMethod: method })} />
                {method === 'Mobile Money' ? 'Mobile Money (MoMo)' : method}
              </label>
            ))}
          </div>
          {errors.defaultPaymentMethod && <p className="field-error">{errors.defaultPaymentMethod}</p>}
          <p className="field-hint">The payment screen opens on this method; the cashier can switch for any sale. Cash and Mobile Money are the only methods the store accepts.</p>
        </fieldset>
        <Switch
          id="setting-confirmBeforeComplete"
          label="Ask before completing a sale"
          description={draft.confirmBeforeComplete
            ? 'On: after payment is entered, a summary asks “Complete this sale?” before stock is deducted.'
            : 'Off: a sale is completed as soon as a valid payment is entered. Stock, expiry and payment checks still run, and MoMo must still be ticked as received.'}
          checked={draft.confirmBeforeComplete}
          onChange={(confirmBeforeComplete) => update({ confirmBeforeComplete })}
        />
        <div className="settings-unavailable">
          <Info size={16} aria-hidden="true" />
          <p><strong>Discounts</strong> The point of sale does not support discounts yet, so there is nothing to switch on. Prices are charged as set on each product.</p>
        </div>
      </SettingsCard>

      <SettingsCard title="Receipt printing">
        <fieldset className="choice-list" aria-label="After each sale">
          {PRINT_OPTIONS.map((option) => (
            <label key={option.value} className={`choice${draft.printPreference === option.value ? ' is-selected' : ''}`}>
              <input type="radio" name="setting-printPreference" checked={draft.printPreference === option.value} onChange={() => update({ printPreference: option.value })} />
              <span>
                <span className="choice-label">{option.label}</span>
                <span className="choice-description">{option.description}</span>
              </span>
            </label>
          ))}
        </fieldset>
      </SettingsCard>
    </SectionFrame>
  );
}
