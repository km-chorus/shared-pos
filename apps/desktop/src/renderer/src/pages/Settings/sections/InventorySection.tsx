import { ShieldCheck } from 'lucide-react';
import { Field, SelectInput, Switch, TextInput } from '../../../components/ui/form/FormControls.js';
import type { UnitOfMeasure } from '../../../inventory/types.js';
import { SectionFrame, SettingsCard } from '../components/SectionFrame.js';
import { useSectionDraft } from '../useSectionDraft.js';
import { edition } from '../../../edition/edition.js';

/** A whole number typed into a box, kept as a number; anything else becomes NaN and fails validation. */
const toNumber = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : Number.NaN);
const shown = (value: number) => (Number.isNaN(value) ? '' : String(value));

/**
 * Inventory warnings and defaults for new products. Nothing here changes stock quantities, batches or
 * history, and nothing can make expired stock sellable.
 */
export function InventorySection({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const { draft, update, errors, dirty, save, cancel, feedback, setFeedback } = useSectionDraft('inventory', 'Inventory preferences', onDirtyChange);
  const days = draft.expiryWarningDays;
  const setDays = (patch: Partial<typeof days>) => update({ expiryWarningDays: { ...days, ...patch } });

  return (
    <SectionFrame
      title="Inventory preferences"
      description="When stock and expiry warnings appear, and the starting values for new products. Existing stock, batches and history are never changed by these settings."
      feedback={feedback}
      onDismissFeedback={() => setFeedback(null)}
      actions={{ dirty, onSave: () => void save(), onCancel: cancel }}
    >
      <div className="settings-rule">
        <ShieldCheck size={18} aria-hidden="true" />
        <p><strong>{edition.copy.expiredRule}</strong> A batch whose expiry date has passed is blocked at the point of sale whatever these settings say. Warnings only decide how early you are told.</p>
      </div>

      <SettingsCard title="Expiry warnings">
        <p className="field-hint settings-card-intro">Batches are flagged in four steps before they expire. Used by the Dashboard, Batch and expiry, Stock management and the Expiry report.</p>
        <div className="settings-grid">
          <Field id="setting-critical" label="Final warning (days)" error={errors.critical} hint="Sell or remove now.">
            <TextInput id="setting-critical" className="num" inputMode="numeric" invalid={Boolean(errors.critical)} value={shown(days.critical)} onChange={(event) => setDays({ critical: toNumber(event.target.value) })} />
          </Field>
          <Field id="setting-first" label="Urgent warning (days)" error={errors.first} hint="Shown in red. Also the short-expiry warning when receiving stock.">
            <TextInput id="setting-first" className="num" inputMode="numeric" invalid={Boolean(errors.first)} value={shown(days.first)} onChange={(event) => setDays({ first: toNumber(event.target.value) })} />
          </Field>
          <Field id="setting-second" label="Second warning (days)" error={errors.second}>
            <TextInput id="setting-second" className="num" inputMode="numeric" invalid={Boolean(errors.second)} value={shown(days.second)} onChange={(event) => setDays({ second: toNumber(event.target.value) })} />
          </Field>
          <Field id="setting-third" label="First notice (days)" error={errors.third} hint="Beyond this, a batch is simply in date.">
            <TextInput id="setting-third" className="num" inputMode="numeric" invalid={Boolean(errors.third)} value={shown(days.third)} onChange={(event) => setDays({ third: toNumber(event.target.value) })} />
          </Field>
        </div>
      </SettingsCard>

      <SettingsCard title="Low stock">
        <Switch
          id="setting-lowStockAlerts"
          label="Low-stock alerts"
          description={draft.lowStockAlerts
            ? 'On: products at or below their reorder level are listed in the Dashboard’s “Needs attention”.'
            : 'Off: they are left out of “Needs attention”. Stock statuses (Low stock, Out of stock) still show everywhere, and selling is not affected.'}
          checked={draft.lowStockAlerts}
          onChange={(lowStockAlerts) => update({ lowStockAlerts })}
        />
        <div className="settings-grid">
          <Field id="setting-defaultReorderLevel" label="Default reorder level for new products" error={errors.defaultReorderLevel} hint="Each product keeps its own reorder level; this is only where a new product starts.">
            <TextInput id="setting-defaultReorderLevel" className="num" inputMode="numeric" invalid={Boolean(errors.defaultReorderLevel)} value={shown(draft.defaultReorderLevel)} onChange={(event) => update({ defaultReorderLevel: toNumber(event.target.value) })} />
          </Field>
        </div>
      </SettingsCard>

      <SettingsCard title="New products">
        <Switch
          id="setting-defaultTrackBatches"
          label="Track batches and expiry for new products"
          description={`${edition.copy.trackBatchesDefault} Applies to products registered from now on; existing products keep their own setting and every batch record is kept.`}
          checked={draft.defaultTrackBatches}
          onChange={(defaultTrackBatches) => update({ defaultTrackBatches })}
        />
        <div className="settings-grid">
          <Field id="setting-defaultUnit" label="Default unit of measure" error={errors.defaultUnit} hint="The unit a new product starts with; it can be changed per product.">
            <SelectInput id="setting-defaultUnit" value={draft.defaultUnit} onChange={(event) => update({ defaultUnit: event.target.value as UnitOfMeasure })}>
              {edition.units.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
            </SelectInput>
          </Field>
        </div>
      </SettingsCard>
    </SectionFrame>
  );
}
