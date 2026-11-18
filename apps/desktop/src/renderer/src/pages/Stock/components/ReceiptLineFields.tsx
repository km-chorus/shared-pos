import { Trash2 } from 'lucide-react';
import { describedBy, Field, MoneyInput, SelectInput, TextInput } from '../../../components/ui/form/FormControls.js';
import { formatGhc } from '../../../lib/format.js';
import { unitLabel } from '../../../inventory/stock.js';
import type { Product } from '../../../inventory/types.js';
import type { LineField, LineMessages, ReceiptLineDraft } from '../utils/stockValidation.js';
import { nameWithPackaging } from '../../../inventory/packaging.js';

interface ReceiptLineFieldsProps {
  index: number;
  line: ReceiptLineDraft;
  products: Product[];
  errors: LineMessages;
  warnings: LineMessages;
  canRemove: boolean;
  onChange: (patch: Partial<ReceiptLineDraft>) => void;
  onProductChange: (productId: string) => void;
  onRemove: () => void;
}

/** One product on the receipt. Batch and expiry fields appear only for products that track them. */
export function ReceiptLineFields({ index, line, products, errors, warnings, canRemove, onChange, onProductChange, onRemove }: ReceiptLineFieldsProps) {
  const product = products.find((item) => item.id === line.productId);
  const id = (field: LineField) => `line-${line.key}-${field}`;
  const control = (field: LineField) => ({
    id: id(field),
    invalid: Boolean(errors[field]),
    describedById: describedBy(id(field), undefined, errors[field], warnings[field]),
  });
  const quantity = Number(line.quantity);
  const cost = Number(line.unitCost);
  const lineTotal = Number.isFinite(quantity) && Number.isFinite(cost) && quantity > 0 ? quantity * cost : null;

  return (
    <fieldset className="receipt-line">
      <legend className="receipt-line-head">
        <span>Product {index + 1}</span>
      </legend>
      {canRemove && (
        <button className="icon-button receipt-line-remove" type="button" onClick={onRemove} aria-label={`Remove product ${index + 1}`} title="Remove">
          <Trash2 size={15} strokeWidth={1.75} />
        </button>
      )}
      <div className="receipt-line-grid">
        <Field id={id('productId')} label="Product" required error={errors.productId} className="span-product">
          <SelectInput {...control('productId')} value={line.productId} onChange={(event) => onProductChange(event.target.value)}>
            <option value="">Choose a product</option>
            {products.map((item) => <option key={item.id} value={item.id}>{nameWithPackaging(item)} · {item.sku}</option>)}
          </SelectInput>
        </Field>
        <Field id={id('quantity')} label={product ? `Quantity (${unitLabel(2, product.unit)})` : 'Quantity'} required error={errors.quantity}>
          <TextInput {...control('quantity')} className="num" inputMode="numeric" autoComplete="off" value={line.quantity} onChange={(event) => onChange({ quantity: event.target.value })} />
        </Field>
        <Field id={id('unitCost')} label="Cost per unit" required error={errors.unitCost} warning={warnings.unitCost}>
          <MoneyInput {...control('unitCost')} value={line.unitCost} onChange={(event) => onChange({ unitCost: event.target.value })} />
        </Field>

        {product?.trackBatches ? (
          <>
            <Field id={id('batchNumber')} label="Batch number" required error={errors.batchNumber} warning={warnings.batchNumber}>
              <TextInput {...control('batchNumber')} className="num is-upper" autoComplete="off" maxLength={30} value={line.batchNumber} onChange={(event) => onChange({ batchNumber: event.target.value })} />
            </Field>
            <Field id={id('manufactureDate')} label="Manufactured" aside="Optional" error={errors.manufactureDate}>
              <TextInput {...control('manufactureDate')} type="date" value={line.manufactureDate} onChange={(event) => onChange({ manufactureDate: event.target.value })} />
            </Field>
            <Field id={id('expiryDate')} label="Expiry date" required={product.trackExpiry} error={errors.expiryDate} warning={warnings.expiryDate}>
              <TextInput {...control('expiryDate')} type="date" value={line.expiryDate} onChange={(event) => onChange({ expiryDate: event.target.value })} />
            </Field>
          </>
        ) : product ? (
          <p className="receipt-line-note span-rest">This product does not track batches or expiry. The quantity is added to its stock.</p>
        ) : null}
      </div>
      {lineTotal !== null && <p className="receipt-line-total">Line total <span className="num">{formatGhc(lineTotal)}</span></p>}
    </fieldset>
  );
}
