import { useMemo, useRef, useState, type FormEvent } from 'react';
import { ConfirmationDialog } from '../../../components/ui/ConfirmationDialog.js';
import type { Product } from '../../../inventory/types.js';
import {
  FIELD_ORDER,
  hasErrors,
  validateProductForm,
  type FieldMessages,
  type ProductField,
  type ProductFormValues,
} from '../utils/productValidation.js';
import { FIELD_LABELS, fieldId } from './form/formTypes.js';
import { EssentialFields, MORE_DETAIL_FIELDS, MoreDetailFields } from './form/ProductFormSections.js';

export type SaveIntent = 'save' | 'save-and-new';

interface ProductFormProps {
  mode: 'create' | 'edit';
  values: ProductFormValues;
  existingProducts: Product[];
  editingId: string | null;
  batchTrackingLocked: boolean;
  onValuesChange: (values: ProductFormValues) => void;
  /** Resolves true when the product was saved, false when it was not (the page shows why). */
  onSave: (intent: SaveIntent) => Promise<boolean>;
  onCancel: () => void;
  /** Problems the service found that the form could not know about (a SKU taken since, a rule changed). */
  serverErrors?: FieldMessages;
  /** A save is in progress: the buttons wait. */
  saving?: boolean;
}

function pick(messages: FieldMessages, visible: (field: ProductField) => boolean): FieldMessages {
  return Object.fromEntries(Object.entries(messages).filter(([field]) => visible(field as ProductField))) as FieldMessages;
}

/**
 * A short form: the essentials in view, optional details folded away.
 * Errors appear once a field is left or after Save, and clear as soon as they are fixed.
 * A warning (such as a price below cost) asks for confirmation instead of blocking.
 */
export function ProductForm(props: ProductFormProps) {
  const [touched, setTouched] = useState<Set<ProductField>>(() => new Set());
  const [attempted, setAttempted] = useState(false);
  const [pendingIntent, setPendingIntent] = useState<SaveIntent | null>(null);
  const moreRef = useRef<HTMLDetailsElement>(null);

  const validation = useMemo(
    () => validateProductForm(props.values, props.existingProducts, props.editingId),
    [props.values, props.existingProducts, props.editingId],
  );
  const visible = (field: ProductField) => attempted || touched.has(field);
  // The service has the final word: its messages show even when the form's own checks pass.
  const errors = { ...pick(validation.errors, visible), ...(props.serverErrors ?? {}) };
  const warnings = pick(validation.warnings, visible);
  const errorFields = FIELD_ORDER.filter((field) => validation.errors[field]);
  const warningFields = FIELD_ORDER.filter((field) => validation.warnings[field]);

  const onChange = <K extends ProductField>(field: K, value: ProductFormValues[K]) => {
    props.onValuesChange({ ...props.values, [field]: value });
  };
  const onPatch = (patch: Partial<ProductFormValues>) => props.onValuesChange({ ...props.values, ...patch });
  const onBlur = (field: ProductField) => setTouched((current) => (current.has(field) ? current : new Set(current).add(field)));

  const save = async (intent: SaveIntent) => {
    const saved = await props.onSave(intent);
    if (saved && intent === 'save-and-new') {
      setTouched(new Set());
      setAttempted(false);
    }
  };

  const submit = (intent: SaveIntent) => {
    if (props.saving) return;
    setAttempted(true);
    if (hasErrors(validation)) {
      const first = errorFields[0];
      if (first && MORE_DETAIL_FIELDS.includes(first) && moreRef.current) moreRef.current.open = true;
      if (first) window.requestAnimationFrame(() => document.getElementById(fieldId(first))?.focus());
      return;
    }
    if (warningFields.length > 0) {
      setPendingIntent(intent);
      return;
    }
    void save(intent);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    submit(submitter?.value === 'save-and-new' ? 'save-and-new' : 'save');
  };

  const sectionProps = { values: props.values, errors, warnings, onChange, onPatch, onBlur };
  const moreHasProblem = MORE_DETAIL_FIELDS.some((field) => errors[field]);

  return (
    <form className="product-form card" onSubmit={handleSubmit} noValidate aria-label={props.mode === 'create' ? 'Add product' : 'Edit product'}>
      {attempted && errorFields.length === 0 && props.serverErrors && Object.keys(props.serverErrors).length > 0 && (
        <p className="form-error-line" role="alert">Check the highlighted fields.</p>
      )}
      {attempted && errorFields.length > 0 && (
        <p className="form-error-line" role="alert">
          {errorFields.length === 1 ? `Check ${FIELD_LABELS[errorFields[0]!].toLowerCase()}.` : `Fix the ${errorFields.length} highlighted fields.`}
        </p>
      )}

      <EssentialFields {...sectionProps} />

      <details className="more-details" ref={moreRef} open={moreHasProblem || undefined}>
        <summary>More details</summary>
        <MoreDetailFields {...sectionProps} batchTrackingLocked={props.batchTrackingLocked} />
      </details>

      <div className="form-actions">
        <button className="button" type="button" onClick={props.onCancel}>Cancel</button>
        <span className="form-actions-spacer" />
        {props.mode === 'create' && <button className="button" type="submit" value="save-and-new" disabled={props.saving}>Save and add another</button>}
        <button className="button button-primary" type="submit" value="save" disabled={props.saving}>{props.saving ? 'Saving…' : 'Save'}</button>
      </div>

      <ConfirmationDialog
        open={pendingIntent !== null}
        title="Save anyway?"
        confirmLabel="Save"
        cancelLabel="Go back"
        onCancel={() => setPendingIntent(null)}
        onConfirm={() => {
          const intent = pendingIntent ?? 'save';
          setPendingIntent(null);
          void save(intent);
        }}
      >
        {warningFields.map((field) => <p key={field}>{validation.warnings[field]}</p>)}
      </ConfirmationDialog>
    </form>
  );
}
