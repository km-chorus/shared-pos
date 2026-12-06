import type { KeyboardEvent, ReactNode } from 'react';
import { describedBy, Field, MoneyInput, SelectInput, Switch, TextArea, TextInput } from '../../../../components/ui/form/FormControls.js';
import { formatGhc, formatPercent } from '../../../../lib/format.js';
import {
  DOSAGE_FORMS,
  PRESCRIPTION_CLASSES,
  TAX_SETTINGS,
  type DosageForm,
  type PrescriptionClass,
  type ProductStatus,
  type TaxSetting,
  type UnitOfMeasure,
} from '../../../../inventory/types.js';
import type { ProductField } from '../../utils/productValidation.js';
import { fieldId, type SectionProps } from './formTypes.js';
import { AgroFields } from './AgroFields.js';
import { PhotoField } from './PhotoField.js';
import { edition } from '../../../../edition/edition.js';

const medicine = edition.features.medicineFields;
const agro = edition.features.agroFields;

/** Fields shown only after opening "More details"; used to open it when one of them has an error. */
export const MORE_DETAIL_FIELDS: ProductField[] = [
  'genericName', 'manufacturer', 'description', 'unitsPerPack', 'prescriptionClass',
  'wholesalePrice', 'minimumSellingPrice', 'taxSetting', 'minimumStockLevel', 'trackBatches', 'status',
];

/**
 * A USB barcode scanner types the code and then presses Enter. In a form, Enter would save it (with "Save and add
 * another", the first save button): half-filled, or before the owner has looked it over. In the barcode field, Enter
 * moves on to the next field instead, as Tab does, so the owner can scan at any point. Saving is with the buttons.
 */
export function moveOnFromBarcode(event: KeyboardEvent<HTMLInputElement>): void {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  const form = event.currentTarget.form;
  if (!form) return;
  const fields = [...form.querySelectorAll<HTMLElement>('input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled])')]
    .filter((field) => field.offsetParent !== null);
  fields[fields.indexOf(event.currentTarget) + 1]?.focus();
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="form-group">
      <legend>{title}</legend>
      <div className="form-grid">{children}</div>
    </fieldset>
  );
}

/** Binds a text control to the form: value, change, blur, and its error or warning. */
function textBinder(props: SectionProps) {
  return (field: ProductField, hint?: string) => {
    const id = fieldId(field);
    return {
      id,
      name: field,
      value: String(props.values[field] ?? ''),
      invalid: Boolean(props.errors[field]),
      describedById: describedBy(id, hint, props.errors[field], props.warnings[field]),
      onChange: (event: { target: { value: string } }) => props.onChange(field, event.target.value as never),
      onBlur: () => props.onBlur(field),
    };
  };
}

/** What every product needs: name, codes, the medicine basics or agricultural details, prices and when to reorder. */
export function EssentialFields(props: SectionProps) {
  const bind = textBinder(props);
  const { errors, warnings, values } = props;
  const cost = Number(values.purchaseCost);
  const price = Number(values.sellingPrice);
  const showMargin = values.purchaseCost.trim() !== '' && values.sellingPrice.trim() !== '' && Number.isFinite(cost) && Number.isFinite(price) && price > 0;

  return (
    <>
      {edition.features.productImages && <PhotoField values={values} onPatch={props.onPatch} />}
      <Group title="Product">
        <Field id={fieldId('name')} label="Name" required error={errors.name} warning={warnings.name} className="span-2">
          <TextInput {...bind('name')} placeholder={edition.copy.productNamePlaceholder} autoComplete="off" maxLength={120} autoFocus />
        </Field>
        <Field id={fieldId('sku')} label="SKU" required error={errors.sku}>
          <TextInput {...bind('sku')} className="num is-upper" placeholder={edition.copy.skuPlaceholder} autoComplete="off" maxLength={24} />
        </Field>
        <Field id={fieldId('barcode')} label="Barcode" error={errors.barcode}>
          <TextInput {...bind('barcode')} className="num" inputMode="numeric" placeholder="Scan or type" autoComplete="off" maxLength={14} onKeyDown={moveOnFromBarcode} />
        </Field>
      </Group>

      {medicine ? (
      <Group title="Medicine">
        <Field id={fieldId('dosageStrength')} label="Strength" error={errors.dosageStrength}>
          <TextInput {...bind('dosageStrength')} placeholder="e.g. 500mg" autoComplete="off" />
        </Field>
        <Field id={fieldId('dosageForm')} label="Form" error={errors.dosageForm}>
          <SelectInput {...bind('dosageForm')} onChange={(event) => props.onChange('dosageForm', event.target.value as DosageForm | '')}>
            <option value="">—</option>
            {DOSAGE_FORMS.map((form) => <option key={form} value={form}>{form}</option>)}
          </SelectInput>
        </Field>
        <Field id={fieldId('packSize')} label="Pack size" error={errors.packSize} className="span-2">
          <TextInput {...bind('packSize')} placeholder="e.g. 10 × 10 tablets" autoComplete="off" />
        </Field>
      </Group>
      ) : agro ? <AgroFields {...props} /> : null}

      <Group title="Price">
        <Field id={fieldId('purchaseCost')} label="Cost" required error={errors.purchaseCost}>
          <MoneyInput {...bind('purchaseCost')} />
        </Field>
        <Field id={fieldId('sellingPrice')} label="Selling price" required error={errors.sellingPrice} warning={warnings.sellingPrice}>
          <MoneyInput {...bind('sellingPrice')} />
        </Field>
        {showMargin && (
          <p className={`margin-line span-2${price < cost ? ' is-loss' : ''}`} aria-live="polite">
            Margin <span className="num">{formatPercent(((price - cost) / price) * 100)} · {formatGhc(price - cost)}</span>
          </p>
        )}
      </Group>

      <Group title="Stock">
        <Field id={fieldId('unit')} label={medicine ? 'Counted in' : 'Sold and counted in'} error={errors.unit} {...(medicine ? {} : { hint: 'One package as sold, for example one bottle or one bag.' })}>
          <SelectInput {...bind('unit')} onChange={(event) => props.onChange('unit', event.target.value as UnitOfMeasure)}>
            {edition.units.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
          </SelectInput>
        </Field>
        <Field id={fieldId('reorderLevel')} label="Reorder at" required error={errors.reorderLevel}>
          <TextInput {...bind('reorderLevel')} className="num" inputMode="numeric" placeholder="e.g. 10" autoComplete="off" />
        </Field>
        <div className="span-2">
          <Switch
            id={fieldId('trackExpiry')}
            label="Track expiry dates"
            description="Expired stock can't be sold."
            checked={values.trackExpiry}
            onChange={(checked) => props.onPatch(checked ? { trackExpiry: true, trackBatches: true } : { trackExpiry: false })}
          />
        </div>
      </Group>
    </>
  );
}

interface MoreDetailsProps extends SectionProps {
  batchTrackingLocked: boolean;
}

/** Optional details most products never need, kept out of the way. */
export function MoreDetailFields(props: MoreDetailsProps) {
  const bind = textBinder(props);
  const { errors, warnings, values } = props;
  return (
    <div className="form-grid">
      {medicine && (
        <Field id={fieldId('genericName')} label="Generic name" error={errors.genericName}>
          <TextInput {...bind('genericName')} autoComplete="off" />
        </Field>
      )}
      <Field id={fieldId('manufacturer')} label={medicine ? 'Brand or manufacturer' : 'Manufacturer'} error={errors.manufacturer}>
        <TextInput {...bind('manufacturer')} autoComplete="off" />
      </Field>
      {medicine && (
        <>
          <Field id={fieldId('unitsPerPack')} label="Units per pack" error={errors.unitsPerPack}>
            <TextInput {...bind('unitsPerPack')} className="num" inputMode="numeric" autoComplete="off" />
          </Field>
          <Field id={fieldId('prescriptionClass')} label="Classification" error={errors.prescriptionClass}>
            <SelectInput {...bind('prescriptionClass')} onChange={(event) => props.onChange('prescriptionClass', event.target.value as PrescriptionClass)}>
              {Object.entries(PRESCRIPTION_CLASSES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </SelectInput>
          </Field>
        </>
      )}
      <Field id={fieldId('wholesalePrice')} label="Wholesale price" error={errors.wholesalePrice} warning={warnings.wholesalePrice}>
        <MoneyInput {...bind('wholesalePrice')} />
      </Field>
      <Field id={fieldId('minimumSellingPrice')} label="Lowest price allowed" error={errors.minimumSellingPrice}>
        <MoneyInput {...bind('minimumSellingPrice')} />
      </Field>
      <Field id={fieldId('taxSetting')} label="Tax" error={errors.taxSetting}>
        <SelectInput {...bind('taxSetting')} onChange={(event) => props.onChange('taxSetting', event.target.value as TaxSetting)}>
          {Object.entries(TAX_SETTINGS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </SelectInput>
      </Field>
      <Field id={fieldId('minimumStockLevel')} label="Minimum stock" error={errors.minimumStockLevel}>
        <TextInput {...bind('minimumStockLevel')} className="num" inputMode="numeric" autoComplete="off" />
      </Field>
      <Field id={fieldId('description')} label="Notes" error={errors.description} className="span-2">
        <TextArea {...bind('description')} rows={2} maxLength={500} />
      </Field>
      <div className="span-2">
        <Switch
          id={fieldId('trackBatches')}
          label="Track batches"
          description={props.batchTrackingLocked ? 'On: this product already has batches.' : values.trackExpiry ? 'On while expiry is tracked.' : 'Record a batch number per delivery.'}
          checked={values.trackBatches}
          disabled={props.batchTrackingLocked || values.trackExpiry}
          error={errors.trackBatches}
          onChange={(checked) => props.onChange('trackBatches', checked)}
        />
        <Switch
          id={fieldId('status')}
          label="Active"
          description="Inactive products can't be sold."
          checked={values.status === 'active'}
          onChange={(checked) => props.onChange('status', (checked ? 'active' : 'inactive') as ProductStatus)}
        />
      </div>
    </div>
  );
}
