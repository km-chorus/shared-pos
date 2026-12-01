import { useEffect, useRef, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { Link, useBlocker, useNavigate, useParams } from 'react-router-dom';
import type { ApiFailure } from '@pos/shared-types';
import { ConfirmationDialog } from '../../components/ui/ConfirmationDialog.js';
import { InlineNotice } from '../../components/ui/InlineNotice.js';
import { LoadingState } from '../../components/ui/LoadingState.js';
import { ProductForm, type SaveIntent } from './components/ProductForm.js';
import { useInventory } from '../../inventory/InventoryStore.js';
import { formErrorsFromFailure } from '../../api/productsApi.js';
import type { Product } from '../../inventory/types.js';
import { EMPTY_PRODUCT_FORM, FIELD_ORDER, productToForm, type FieldMessages, type ProductFormValues } from './utils/productValidation.js';
import { useSettings } from '../../settings/SettingsStore.js';
import './products.css';

/** Keeps the settings that usually repeat when entering a run of similar products. */
function nextBlankForm(previous: ProductFormValues, blank: ProductFormValues): ProductFormValues {
  return {
    ...blank,
    unit: previous.unit,
    prescriptionClass: previous.prescriptionClass,
    trackExpiry: previous.trackExpiry,
    trackBatches: previous.trackBatches,
  };
}

/** A message for a refused save that is not about one field. */
function failureMessage(failure: ApiFailure, hasFieldErrors: boolean): string {
  if (failure.code === 'PRODUCT_CHANGED') return failure.message;
  if (hasFieldErrors) return 'Not saved. Check the highlighted fields.';
  return `Not saved. ${failure.message}`;
}

export function ProductFormPage() {
  const { productId } = useParams();
  const mode = productId ? 'edit' : 'create';
  const store = useInventory();
  const navigate = useNavigate();

  const { settings } = useSettings();
  // A new product starts from the inventory preferences in Settings; the owner can change any of them.
  const blank: ProductFormValues = {
    ...EMPTY_PRODUCT_FORM,
    unit: settings.inventory.defaultUnit,
    reorderLevel: String(settings.inventory.defaultReorderLevel),
    trackBatches: settings.inventory.defaultTrackBatches,
    trackExpiry: settings.inventory.defaultTrackBatches,
  };
  const [initial, setInitial] = useState<ProductFormValues | null>(mode === 'create' ? blank : null);
  const [values, setValues] = useState<ProductFormValues>(blank);
  const [formKey, setFormKey] = useState(0);
  const allowLeave = useRef(false);

  // Edit mode works from the database's current copy, and remembers which version it was.
  const [loaded, setLoaded] = useState<Product | null>(null);
  const [loadFailure, setLoadFailure] = useState<ApiFailure | null>(null);
  const [saving, setSaving] = useState(false);
  const [serverErrors, setServerErrors] = useState<FieldMessages>({});
  const [failure, setFailure] = useState<string | null>(null);

  const { refreshProduct } = store;
  useEffect(() => {
    if (mode !== 'edit' || !productId) return undefined;
    let cancelled = false;
    void refreshProduct(productId).then((result) => {
      if (cancelled) return;
      if (!result.ok) { setLoadFailure(result.failure); return; }
      const form = productToForm(result.data);
      setLoaded(result.data);
      setInitial(form);
      setValues(form);
    });
    return () => { cancelled = true; };
  }, [mode, productId, refreshProduct]);

  const dirty = initial !== null && JSON.stringify(values) !== JSON.stringify(initial);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && !allowLeave.current && currentLocation.pathname !== nextLocation.pathname);

  const leave = (to: string) => {
    allowLeave.current = true;
    navigate(to);
  };

  // A field's server message goes away as soon as the owner changes that field.
  const changeValues = (next: ProductFormValues) => {
    setServerErrors((current) => {
      const changed = FIELD_ORDER.filter((field) => current[field] && next[field] !== values[field]);
      if (changed.length === 0) return current;
      const copy = { ...current };
      for (const field of changed) delete copy[field];
      return copy;
    });
    setValues(next);
  };

  const refused = (result: { failure: ApiFailure }) => {
    const fieldErrors = formErrorsFromFailure(result.failure, FIELD_ORDER);
    setServerErrors(fieldErrors);
    setFailure(failureMessage(result.failure, Object.keys(fieldErrors).length > 0));
    return false;
  };

  const handleSave = async (intent: SaveIntent): Promise<boolean> => {
    setSaving(true);
    setFailure(null);
    try {
      if (mode === 'edit' && loaded) {
        const result = await store.updateProduct(loaded.id, values, loaded.updatedAt);
        if (!result.ok) return refused(result);
        const photo = await store.saveProductPhoto(loaded.id, values, loaded);
        if (photo && !photo.ok) store.showNotice('error', `Saved, but the photo was not: ${photo.failure.message}`, `/products/${loaded.id}`);
        else store.showNotice('success', 'Saved.', `/products/${loaded.id}`);
        leave(`/products/${loaded.id}`);
        return true;
      }
      const result = await store.createProduct(values);
      if (!result.ok) return refused(result);
      setServerErrors({});
      const photo = await store.saveProductPhoto(result.data.id, values, null);
      if (photo && !photo.ok) {
        store.showNotice('error', `${result.data.name} was added, but its photo was not: ${photo.failure.message}`, `/products/${result.data.id}`);
        leave(`/products/${result.data.id}`);
        return true;
      }
      if (intent === 'save-and-new') {
        const next = nextBlankForm(values, blank);
        setValues(next);
        setInitial(next);
        setFormKey((key) => key + 1);
        store.showNotice('success', `${result.data.name} saved. Add the next one.`);
        window.scrollTo({ top: 0 });
        return true;
      }
      store.showNotice('success', 'Product added.', `/products/${result.data.id}`);
      leave(`/products/${result.data.id}`);
      return true;
    } finally {
      setSaving(false);
    }
  };

  const cancelTarget = mode === 'edit' && productId ? `/products/${productId}` : '/products';

  if (mode === 'edit' && loadFailure) {
    return (
      <div className="products-page">
        <div className="empty-state">
          <h2>{loadFailure.code === 'PRODUCT_NOT_FOUND' ? 'Product not found' : 'The product could not be loaded'}</h2>
          <p>{loadFailure.code === 'PRODUCT_NOT_FOUND' ? 'It may have been removed, or the link is wrong.' : loadFailure.message}</p>
          <Link className="button" to="/products">Back to products</Link>
        </div>
      </div>
    );
  }

  if (store.status === 'loading' || (mode === 'edit' && initial === null)) {
    return <LoadingState label="Loading product" />;
  }

  const batchTrackingLocked = mode === 'edit' && loaded !== null
    && store.batches.some((batch) => batch.productId === loaded.id && batch.batchNumber !== null);

  return (
    <div className="products-page">
      <Link className="back-link" to={cancelTarget}>
        <ChevronLeft size={16} aria-hidden="true" />
        {mode === 'edit' ? loaded?.name : 'Products'}
      </Link>
      <header className="page-head">
        <h1>{mode === 'create' ? 'Add product' : 'Edit product'}</h1>
      </header>

      {store.notice && <InlineNotice key={store.notice.id} tone={store.notice.tone} message={store.notice.message} onDismiss={store.dismissNotice} />}
      {failure && <InlineNotice tone="error" message={failure} onDismiss={() => setFailure(null)} />}

      <ProductForm
        key={formKey}
        mode={mode}
        values={values}
        existingProducts={store.products}
        editingId={loaded?.id ?? null}
        batchTrackingLocked={batchTrackingLocked}
        serverErrors={serverErrors}
        saving={saving}
        onValuesChange={changeValues}
        onSave={handleSave}
        onCancel={() => navigate(cancelTarget)}
      />

      <ConfirmationDialog
        open={blocker.state === 'blocked'}
        title="Discard changes?"
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        tone="danger"
        onConfirm={() => blocker.proceed?.()}
        onCancel={() => blocker.reset?.()}
      >
        <p>Your changes will be lost.</p>
      </ConfirmationDialog>
    </div>
  );
}
