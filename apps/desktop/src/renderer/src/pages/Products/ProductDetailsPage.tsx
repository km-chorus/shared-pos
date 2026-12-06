import { useEffect, useMemo, useState } from 'react';
import { useIsOwner } from '../../auth/AuthProvider.js';
import { ChevronLeft, Pencil } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import type { ApiFailure } from '@pos/shared-types';
import { InlineNotice } from '../../components/ui/InlineNotice.js';
import { LoadingState } from '../../components/ui/LoadingState.js';
import { ProductFacts, ProductStock } from './components/ProductDetails.js';
import { ProductStatusDialog } from './components/ProductStatusDialog.js';
import { useInventory } from '../../inventory/InventoryStore.js';
import type { Product } from '../../inventory/types.js';
import { summarizeStock } from '../../inventory/stock.js';
import './products.css';
import { edition } from '../../edition/edition.js';
import { ProductPhoto } from '../../components/ui/ProductPhoto.js';

export function ProductDetailsPage() {
  const { productId = '' } = useParams();
  const store = useInventory();
  const [product, setProduct] = useState<Product | null>(null);
  const [loadFailure, setLoadFailure] = useState<ApiFailure | null>(null);
  const [statusTarget, setStatusTarget] = useState<Product | null>(null);
  const isOwner = useIsOwner();
  const [changing, setChanging] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const batches = useMemo(() => store.batches.filter((batch) => batch.productId === productId), [store.batches, productId]);

  // Always shows the database's current copy, not a copy cached earlier in the session.
  const { refreshProduct } = store;
  useEffect(() => {
    let cancelled = false;
    setProduct(null);
    setLoadFailure(null);
    void refreshProduct(productId).then((result) => {
      if (cancelled) return;
      if (result.ok) setProduct(result.data);
      else setLoadFailure(result.failure);
    });
    return () => { cancelled = true; };
  }, [productId, refreshProduct]);

  if (loadFailure) {
    const notFound = loadFailure.code === 'PRODUCT_NOT_FOUND' || loadFailure.code === 'VALIDATION_ERROR';
    return (
      <div className="products-page">
        <div className="empty-state">
          <h2>{notFound ? 'Product not found' : 'The product could not be loaded'}</h2>
          {!notFound && <p>{loadFailure.message}</p>}
          <Link className="button" to="/products">Back to products</Link>
        </div>
      </div>
    );
  }

  if (!product) return <LoadingState label="Loading product" />;

  const inactive = product.status === 'inactive';
  const confirmStatus = async (target: Product) => {
    const next = target.status === 'active' ? 'inactive' : 'active';
    setChanging(true);
    setFailure(null);
    const result = await store.setProductStatus(target.id, next);
    setChanging(false);
    setStatusTarget(null);
    if (!result.ok) {
      setFailure(`Not changed. ${result.failure.message}`);
      return;
    }
    setProduct(result.data);
    store.showNotice('success', next === 'inactive' ? 'Product deactivated.' : 'Product activated.');
  };

  return (
    <div className="products-page details-page">
      <Link className="back-link" to="/products">
        <ChevronLeft size={16} aria-hidden="true" />
        Products
      </Link>

      <header className="page-head">
        <div>
          <div className="title-line">
            <h1>{product.name}</h1>
            {inactive && <span className="tag">Inactive</span>}
          </div>
          <p className="page-sub num">{product.sku}</p>
        </div>
        {isOwner && (
          <Link className="button" to={`/products/${product.id}/edit`}>
            <Pencil size={15} strokeWidth={1.75} aria-hidden="true" />
            Edit
          </Link>
        )}
      </header>

      {store.notice && <InlineNotice key={store.notice.id} tone={store.notice.tone} message={store.notice.message} onDismiss={store.dismissNotice} />}
      {failure && <InlineNotice tone="error" message={failure} onDismiss={() => setFailure(null)} />}

      <div className="details-grid">
        <section className="card facts-card" aria-label="Details">
          {edition.features.productImages && <div className="details-photo"><ProductPhoto product={product} size="full" /></div>}
          <ProductFacts product={product} />
        </section>
        <ProductStock product={product} stock={summarizeStock(product, batches, store.now)} batches={batches} now={store.now} />
      </div>

      {isOwner && (
        <button className="text-button" type="button" disabled={changing} onClick={() => setStatusTarget(product)}>
          {inactive ? 'Activate product' : 'Deactivate product'}
        </button>
      )}

      <ProductStatusDialog product={statusTarget} onConfirm={(target) => void confirmStatus(target)} onCancel={() => setStatusTarget(null)} />
    </div>
  );
}
