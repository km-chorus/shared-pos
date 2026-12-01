import { useState } from 'react';
import type { Product } from '../../inventory/types.js';

/** The product's initials for a product without a photo: "Coca-Cola 330ml Can" → "CC". */
export function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? '') + (words[1]?.[0] ?? '')).toUpperCase() || '·';
}

/**
 * A product's photo, or a quiet tile with its initials when it has none (or the file can't be shown).
 * Thumbnails for grids and the cart; the full picture on the details page. Never blocks anything: it loads lazily.
 */
export function ProductPhoto({ product, size = 'thumb', className = '' }: { product: Pick<Product, 'name' | 'imageUrl' | 'thumbUrl'>; size?: 'thumb' | 'full'; className?: string }) {
  const url = size === 'full' ? product.imageUrl : product.thumbUrl ?? product.imageUrl;
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (url && failedUrl !== url) {
    return <img className={`product-photo ${className}`} src={url} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailedUrl(url)} />;
  }
  return <span className={`product-photo is-placeholder ${className}`} aria-hidden="true">{initials(product.name)}</span>;
}
