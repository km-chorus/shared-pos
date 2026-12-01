import { edition } from '../../edition/edition.js';
import { ProductPhoto } from './ProductPhoto.js';
import type { Product } from '../../inventory/types.js';

/**
 * A small photo beside a product name in lists (Supermarket edition only). The name, prices and quantities shown
 * next to it always come from the record being displayed (a sale keeps its own copy as sold); the photo is looked up
 * from the product only to show it, and a missing product or file simply shows the placeholder.
 */
export function LineThumb({ product, name }: { product: Product | undefined; name: string }) {
  if (!edition.features.productImages) return null;
  return (
    <span className="line-thumb" aria-hidden="true">
      <ProductPhoto product={product ?? { name, imageUrl: null, thumbUrl: null }} />
    </span>
  );
}
