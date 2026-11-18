import { ConfirmationDialog } from '../../../components/ui/ConfirmationDialog.js';
import type { Product } from '../../../inventory/types.js';

interface ProductStatusDialogProps {
  product: Product | null;
  onConfirm: (product: Product) => void;
  onCancel: () => void;
}

/** Confirms activating or deactivating; the record and its history are always kept. */
export function ProductStatusDialog({ product, onConfirm, onCancel }: ProductStatusDialogProps) {
  const deactivating = product?.status === 'active';
  return (
    <ConfirmationDialog
      open={product !== null}
      title={deactivating ? 'Deactivate this product?' : 'Activate this product?'}
      confirmLabel={deactivating ? 'Deactivate' : 'Activate'}
      tone={deactivating ? 'danger' : 'primary'}
      onConfirm={() => product && onConfirm(product)}
      onCancel={onCancel}
    >
      <p>{deactivating ? 'It won’t be available for new sales. Its records are kept.' : 'It will be available for new sales again.'}</p>
    </ConfirmationDialog>
  );
}
