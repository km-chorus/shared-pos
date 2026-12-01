import { useState } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import { productsApi } from '../../../../api/productsApi.js';
import { ProductPhoto } from '../../../../components/ui/ProductPhoto.js';
import type { SectionProps } from './formTypes.js';

/**
 * The product photo on the form (Supermarket edition). "Choose photo" opens the computer's own file picker
 * (through Electron main); the picture is prepared there and shown here at once, and it is saved with the
 * product when the owner saves. Nothing is uploaded anywhere: photos stay on this computer.
 */
export function PhotoField({ values, onPatch }: Pick<SectionProps, 'values' | 'onPatch'>) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const choose = async () => {
    setBusy(true);
    setProblem(null);
    const result = await productsApi.chooseImage();
    setBusy(false);
    if (result.ok) onPatch({ imageUrl: result.data.url, imageToken: result.data.token });
    else if (result.failure.code !== 'CANCELLED') setProblem(result.failure.message);
  };

  const has = values.imageUrl !== null;
  return (
    <fieldset className="form-group photo-field">
      <legend>Photo</legend>
      <div className="photo-field-row">
        <span className="photo-field-preview">
          <ProductPhoto product={{ name: values.name || 'New product', imageUrl: values.imageUrl, thumbUrl: null }} size="full" />
        </span>
        <div className="photo-field-actions">
          <p className="field-hint">A clear photo on a plain background helps cashiers find products at the till. JPG or PNG, up to 10 MB.</p>
          <div className="photo-field-buttons">
            <button className="button" type="button" onClick={() => void choose()} disabled={busy}>
              <ImagePlus size={16} strokeWidth={1.75} aria-hidden="true" />
              {busy ? 'Preparing photo…' : has ? 'Change photo' : 'Choose photo'}
            </button>
            {has && (
              <button className="button button-quiet" type="button" onClick={() => onPatch({ imageUrl: null, imageToken: null })} disabled={busy}>
                <Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
                Remove
              </button>
            )}
          </div>
          {values.imageToken && <p className="field-hint">The new photo is saved when you save the product.</p>}
          {problem && <p className="field-error" role="alert">{problem}</p>}
        </div>
      </div>
    </fieldset>
  );
}
