import type { BusinessEdition } from '@pos/shared-types';
import { AGRO_UNITS_OF_MEASURE, UNITS_OF_MEASURE, type UnitOfMeasure } from '../inventory/types.js';

/**
 * The business edition this renderer runs as, and everything that differs between editions.
 *
 * The edition is owned by the Electron main process: it validates BUSINESS_EDITION at start-up and opens the
 * window with `?edition=<value>` in the page URL. The renderer reads it once, here, before anything renders,
 * so every module sees one fixed edition for the life of the window. There is no switch inside the app:
 * each installation is one business with its own database. A missing or unknown value falls back to the
 * Drug Store edition, which is also what plain browser previews and the tests use.
 */

export const EDITIONS: readonly BusinessEdition[] = ['drug-store', 'agro-chemicals'];

export function resolveEdition(search: string | null | undefined): BusinessEdition {
  const value = new URLSearchParams(search ?? '').get('edition');
  return EDITIONS.includes(value as BusinessEdition) ? (value as BusinessEdition) : 'drug-store';
}

export const EDITION: BusinessEdition = resolveEdition(typeof window === 'undefined' ? null : window.location.search);

export interface EditionProfile {
  id: BusinessEdition;
  /** Product name shown in the sidebar, window title and Application information. */
  appName: string;
  editionLabel: string;
  /** One line for Application information. */
  about: string;
  /** Start of exported file names: medstock-sales-….csv. */
  filePrefix: string;
  /** Prefix for what is kept in local storage, so editions previewed on one computer never share settings. */
  storagePrefix: string;
  defaultBusinessName: string;
  defaultReceiptFooter: string;
  /** Units products can be counted in, and the one new products start with. */
  units: readonly UnitOfMeasure[];
  defaultUnit: UnitOfMeasure;
  /** Modules and product fields this edition has. */
  features: {
    /** Generic name, dosage strength and form, pack size and prescription class. */
    medicineFields: boolean;
    /** Product type, active ingredient, formulation, packaging and application. */
    agroFields: boolean;
  };
  copy: {
    productsDescription: string;
    productNamePlaceholder: string;
    skuPlaceholder: string;
    /** The rule shown in Inventory preferences. */
    expiredRule: string;
    trackBatchesDefault: string;
  };
}

export const EDITION_PROFILES: Record<BusinessEdition, EditionProfile> = {
  'drug-store': {
    id: 'drug-store',
    appName: 'MedStock',
    editionLabel: 'Drug Store',
    about: 'Point of sale and stock control for drug stores in Ghana: products, batches and expiry, sales with Cash and Mobile Money, and reports, working offline on this computer.',
    filePrefix: 'medstock',
    storagePrefix: 'medstock',
    defaultBusinessName: 'MedStock Drug Store',
    defaultReceiptFooter: 'Thank you. Keep this receipt for returns.',
    units: UNITS_OF_MEASURE,
    defaultUnit: 'Pack',
    features: { medicineFields: true, agroFields: false },
    copy: {
      productsDescription: 'Manage the medicine and healthcare products in your store.',
      productNamePlaceholder: 'e.g. Paracetamol 500mg Tablets',
      skuPlaceholder: 'e.g. PCM-500-T',
      expiredRule: 'Expired medicines can never be sold.',
      trackBatchesDefault: 'Recommended for medicines.',
    },
  },
  'agro-chemicals': {
    id: 'agro-chemicals',
    appName: 'AgroStock',
    editionLabel: 'Agro-Chemicals',
    about: 'Point of sale and stock control for agro-chemical and farm-input shops in Ghana: crop-protection products, fertilizers and seeds by package size, batches and expiry, sales with Cash and Mobile Money, and reports, working offline on this computer.',
    filePrefix: 'agrostock',
    storagePrefix: 'agrostock',
    defaultBusinessName: 'AgroStock Farm Inputs',
    defaultReceiptFooter: 'Thank you. Read and follow the label before use.',
    units: AGRO_UNITS_OF_MEASURE,
    defaultUnit: 'Bottle',
    features: { medicineFields: false, agroFields: true },
    copy: {
      productsDescription: 'Manage the crop-protection products, fertilizers, seeds and farm inputs you sell.',
      productNamePlaceholder: 'e.g. Weedkill 480 SL Herbicide',
      skuPlaceholder: 'e.g. WKL-480-1L',
      expiredRule: 'Expired agro-chemicals can never be sold.',
      trackBatchesDefault: 'Recommended for chemicals and seeds; fertilizers and tools often need neither.',
    },
  },
};

/** The profile of the edition this window runs as. */
export const edition: EditionProfile = EDITION_PROFILES[EDITION];
