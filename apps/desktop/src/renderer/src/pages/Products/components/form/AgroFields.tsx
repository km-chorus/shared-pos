import { Field, SelectInput, TextInput, describedBy } from '../../../../components/ui/form/FormControls.js';
import { PACKAGING_PRESETS, formatPackagingLong, packagingKey } from '../../../../inventory/packaging.js';
import { unitLabel } from '../../../../inventory/stock.js';
import { AGRO_PRODUCT_TYPES, PACKAGING_UNITS, type AgroProductType, type Formulation, type PackagingUnit } from '../../../../inventory/types.js';
import { agroFieldPlan, agroTypeDefaults, OTHER_PACKAGING, type AgroField } from '../../utils/agroProductFields.js';
import type { ProductField } from '../../utils/productValidation.js';
import { fieldId, type SectionProps } from './formTypes.js';

/** Optional fields say so beside their label. */
const asideFor = (need: string) => (need === 'optional' ? { aside: 'Optional' } : {});

/**
 * Agricultural details for the Agro-Chemicals edition. The product type decides which fields appear and
 * which are required, so a fertilizer is never asked for an active ingredient and a seed never for a
 * formulation. Package size says what one package holds; stock is still counted in whole packages.
 */
export function AgroFields(props: SectionProps) {
  const { values, errors, onChange, onBlur } = props;
  const plan = agroFieldPlan(values.productType);
  const control = (field: AgroField & ProductField, hint?: string) => ({
    id: fieldId(field),
    name: field,
    invalid: Boolean(errors[field]),
    describedById: describedBy(fieldId(field), hint, errors[field], undefined),
    onBlur: () => onBlur(field),
  });
  const textField = (field: 'activeIngredient' | 'concentration' | 'strength' | 'application' | 'brand', label: string, need: 'required' | 'optional', placeholder: string, maxLength: number, className?: string) => (
    <Field id={fieldId(field)} label={label} required={need === 'required'} {...asideFor(need)} error={errors[field]} {...(className ? { className } : {})}>
      <TextInput {...control(field)} value={values[field]} placeholder={placeholder} autoComplete="off" maxLength={maxLength} onChange={(event) => onChange(field, event.target.value)} />
    </Field>
  );

  const chooseType = (type: AgroProductType | '') => {
    if (!type) { onChange('productType', type); return; }
    // Starting values for the new type, applied in one update; the owner can still change each one.
    const defaults = agroTypeDefaults(type);
    const next = agroFieldPlan(type);
    const followsType = !values.productType || values.unit === agroTypeDefaults(values.productType).unit;
    props.onPatch({
      productType: type,
      trackBatches: defaults.trackBatches,
      trackExpiry: defaults.trackExpiry,
      // The usual unit follows the type, unless the owner has already picked a different one.
      ...(followsType ? { unit: defaults.unit } : {}),
      ...(values.formulation && !(next.formulations && values.formulation in next.formulations) ? { formulation: '' as const } : {}),
    });
  };

  const sizeHint = values.packagingPreset && values.packagingPreset !== OTHER_PACKAGING
    ? `One ${unitLabel(1, values.unit)} holds ${formatPackagingLong(PACKAGING_PRESETS.find((size) => packagingKey(size) === values.packagingPreset)!)}. Stock and sales count ${unitLabel(2, values.unit)}.`
    : `Stock and sales count whole ${unitLabel(2, values.unit)}, not litres or kilograms.`;

  return (
    <fieldset className="form-group">
      <legend>Agricultural details</legend>
      <div className="form-grid">
        <Field id={fieldId('productType')} label="Product type" required error={errors.productType}>
          <SelectInput {...control('productType')} value={values.productType} onChange={(event) => chooseType(event.target.value as AgroProductType | '')}>
            <option value="">Choose a type</option>
            {AGRO_PRODUCT_TYPES.map((type) => <option key={type} value={type}>{type === 'Other' ? 'Other agricultural input' : type}</option>)}
          </SelectInput>
        </Field>
        {textField('brand', 'Brand', 'optional', 'e.g. Weedkill', 80)}

        {values.productType === '' && <p className="form-hint-line span-2">Choose the type to see the details it needs.</p>}

        {plan.activeIngredient !== 'hidden' && textField('activeIngredient', 'Active ingredient', plan.activeIngredient, 'e.g. Glyphosate', 80)}
        {plan.concentration !== 'hidden' && textField('concentration', 'Concentration', plan.concentration, 'e.g. 480 g/L', 40)}
        {plan.strength !== 'hidden' && textField('strength', 'Nutrient grade', plan.strength, 'e.g. NPK 15-15-15', 40)}
        {plan.formulation !== 'hidden' && plan.formulations && (
          <Field id={fieldId('formulation')} label="Formulation" required={plan.formulation === 'required'} {...asideFor(plan.formulation)} error={errors.formulation}>
            <SelectInput {...control('formulation')} value={values.formulation} onChange={(event) => onChange('formulation', event.target.value as Formulation | '')}>
              <option value="">{plan.formulation === 'required' ? 'Choose a formulation' : '—'}</option>
              {Object.entries(plan.formulations).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
            </SelectInput>
          </Field>
        )}
        {plan.application !== 'hidden' && textField('application', plan.applicationLabel, plan.application, plan.applicationPlaceholder, 120, 'span-2')}

        {plan.packaging !== 'hidden' && (
          <div className="span-2 packaging-row">
            <Field id={fieldId('packagingPreset')} label="Package size" required={plan.packaging === 'required'} {...asideFor(plan.packaging)} error={errors.packagingPreset} hint={sizeHint}>
              <SelectInput {...control('packagingPreset', sizeHint)} value={values.packagingPreset} onChange={(event) => onChange('packagingPreset', event.target.value)}>
                <option value="">{plan.packaging === 'required' ? 'Choose a size' : 'No package size'}</option>
                {PACKAGING_PRESETS.map((size) => <option key={packagingKey(size)} value={packagingKey(size)}>{formatPackagingLong(size)}</option>)}
                <option value={OTHER_PACKAGING}>Other size…</option>
              </SelectInput>
            </Field>
            {values.packagingPreset === OTHER_PACKAGING && (
              <div className="packaging-custom">
                <Field id={fieldId('packagingAmount')} label="Amount" required error={errors.packagingAmount}>
                  <TextInput {...control('packagingAmount')} className="num" inputMode="decimal" value={values.packagingAmount} placeholder="e.g. 2.5" autoComplete="off" onChange={(event) => onChange('packagingAmount', event.target.value)} />
                </Field>
                <Field id={fieldId('packagingUnit')} label="Unit" required error={errors.packagingUnit}>
                  <SelectInput {...control('packagingUnit')} value={values.packagingUnit} onChange={(event) => onChange('packagingUnit', event.target.value as PackagingUnit)}>
                    {PACKAGING_UNITS.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                  </SelectInput>
                </Field>
              </div>
            )}
          </div>
        )}
      </div>
    </fieldset>
  );
}
