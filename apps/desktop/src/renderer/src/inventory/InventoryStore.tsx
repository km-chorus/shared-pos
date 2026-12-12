import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { edition } from '../edition/edition.js';
import { useIsOwner } from '../auth/AuthProvider.js';
import { formToBody, loadCatalogue, productFromDto, productsApi, type ApiResult } from '../api/productsApi.js';
import { batchFromDto, inventoryApi, loadStock, movementFromDto, receiptsFromMovements } from '../api/inventoryApi.js';
import { loadSales, saleFromDto, salesApi } from '../api/salesApi.js';
import { checkPayment, findByCode, priceCart, SaleError, type CartLine, type PaymentInput } from './sales.js';
import type { AdjustmentInput, ReceiptInput } from './stock.js';
import type { Product, ProductActivity, ProductBatch, ProductStatus, SaleRecord, StockMovement, StockReceipt } from './types.js';
import { describeChanges, type ProductFormValues } from '../pages/Products/utils/productValidation.js';

/**
 * Inventory state for the screens.
 *
 * Products come from this installation's database through the product API (Task 14): the catalogue is
 * loaded in bounded pages, and creating, editing and (de)activating a product are API calls; the store is
 * updated only after the service has saved the change.
 *
 * Stock (Task 15) also comes from the database: stock records (batches) and recent movements are loaded in
 * bounded pages, receipts are the received movements grouped by GRN, and receiving and adjusting are API
 * calls whose results (the changed records and their movements) are merged in. The service is the only
 * place a stock figure is decided.
 *
 * Sales are still session-only until the point-of-sale milestone (Task 17), and start empty.
 */

export interface Notice {
  id: number;
  /** The page the notice belongs to; it clears once the user moves to another page. */
  path: string;
  tone: 'success' | 'info' | 'error';
  message: string;
}

export interface InventoryState {
  status: 'loading' | 'ready' | 'error';
  /** Why the catalogue could not be loaded, when status is 'error'. */
  loadError: string | null;
  /** More products exist than the in-memory catalogue holds (CATALOGUE_LIMIT). */
  catalogueTruncated: boolean;
  /** More stock records or movements exist than were loaded (STOCK_RECORD_LIMIT, RECENT_MOVEMENT_LIMIT). */
  stockTruncated: boolean;
  products: Product[];
  batches: ProductBatch[];
  activity: ProductActivity[];
  receipts: StockReceipt[];
  /** Append-only stock ledger. */
  movements: StockMovement[];
  /** Completed sales: the demonstration history, then sales made at the point of sale. */
  sales: SaleRecord[];
  notice: Notice | null;
}

export type InventoryAction =
  | { type: 'loading' }
  | { type: 'load-failed'; message: string }
  | { type: 'stock-merge'; batches: ProductBatch[]; movements: StockMovement[]; receipts: StockReceipt[] }
  | { type: 'loaded'; products: Product[]; truncated: boolean; stockTruncated: boolean; batches: ProductBatch[]; activity: ProductActivity[]; receipts: StockReceipt[]; movements: StockMovement[]; sales: SaleRecord[] }
  | { type: 'merge'; products: Product[] }
  | { type: 'stock'; batches: ProductBatch[]; movements: StockMovement[]; receipt?: StockReceipt }
  | { type: 'sale'; batches: ProductBatch[]; movements: StockMovement[]; sale: SaleRecord }
  | { type: 'sale-recorded'; batches: ProductBatch[]; movements: StockMovement[]; sale: SaleRecord }
  | { type: 'stock-replace'; batches: ProductBatch[]; movements: StockMovement[]; receipts: StockReceipt[] }
  | { type: 'upsert'; product: Product; activity?: ProductActivity }
  | { type: 'notice'; notice: Notice | null };

export function inventoryReducer(state: InventoryState, action: InventoryAction): InventoryState {
  switch (action.type) {
    case 'loading':
      return { ...state, status: 'loading', loadError: null };
    case 'load-failed':
      return { ...state, status: 'error', loadError: action.message };
    case 'loaded':
      return { ...state, status: 'ready', loadError: null, catalogueTruncated: action.truncated, stockTruncated: action.stockTruncated, products: action.products, batches: action.batches, activity: action.activity, receipts: action.receipts, movements: action.movements, sales: action.sales };
    case 'stock-merge': {
      // The service's copies of the changed stock records replace ours; its movements are appended once.
      const fresh = new Map(action.batches.map((batch) => [batch.id, batch]));
      const known = new Set(state.batches.map((batch) => batch.id));
      const seen = new Set(state.movements.map((movement) => movement.id));
      const receiptRefs = new Set(action.receipts.map((receipt) => receipt.reference));
      return {
        ...state,
        batches: [...state.batches.map((batch) => fresh.get(batch.id) ?? batch), ...action.batches.filter((batch) => !known.has(batch.id))],
        movements: [...state.movements, ...action.movements.filter((movement) => !seen.has(movement.id))],
        receipts: [...state.receipts.filter((receipt) => !receiptRefs.has(receipt.reference)), ...action.receipts],
      };
    }
    case 'merge': {
      // Fresh copies from a list page replace the catalogue's copies; new ones are added.
      const fresh = new Map(action.products.map((product) => [product.id, product]));
      const known = new Set(state.products.map((product) => product.id));
      return {
        ...state,
        products: [...state.products.map((product) => fresh.get(product.id) ?? product), ...action.products.filter((product) => !known.has(product.id))],
      };
    }
    case 'sale-recorded': {
      // A sale the service recorded: its copies of the batches replace ours, its movements and the sale are added once.
      if (state.sales.some((sale) => sale.id === action.sale.id)) return state;
      const fresh = new Map(action.batches.map((batch) => [batch.id, batch]));
      const seen = new Set(state.movements.map((movement) => movement.id));
      return {
        ...state,
        batches: state.batches.map((batch) => fresh.get(batch.id) ?? batch),
        movements: [...state.movements, ...action.movements.filter((movement) => !seen.has(movement.id))],
        sales: [...state.sales, action.sale],
      };
    }
    case 'stock-replace':
      return { ...state, batches: action.batches, movements: action.movements, receipts: action.receipts };
    case 'sale':
      // Batches, ledger and sale change together in one update; a repeated sale id is ignored.
      if (state.sales.some((sale) => sale.id === action.sale.id)) return state;
      return { ...state, batches: action.batches, movements: [...state.movements, ...action.movements], sales: [...state.sales, action.sale] };
    case 'stock':
      return {
        ...state,
        batches: action.batches,
        movements: [...state.movements, ...action.movements],
        receipts: action.receipt ? [...state.receipts, action.receipt] : state.receipts,
      };
    case 'upsert': {
      const exists = state.products.some((product) => product.id === action.product.id);
      return {
        ...state,
        products: exists
          ? state.products.map((product) => (product.id === action.product.id ? action.product : product))
          : [...state.products, action.product],
        activity: action.activity ? [...state.activity, action.activity] : state.activity,
      };
    }
    case 'notice':
      return { ...state, notice: action.notice };
  }
}

interface InventoryValue extends InventoryState {
  now: Date;
  getProduct: (id: string) => Product | undefined;
  /** Loads the catalogue again after a failure. */
  reload: () => void;
  /** Saves a new product through the API. The store changes only when the service accepted it. */
  createProduct: (values: ProductFormValues) => Promise<ApiResult<Product>>;
  /** Saves changes. expectedUpdatedAt is the version the form was loaded from; a newer save elsewhere is refused. */
  updateProduct: (id: string, values: ProductFormValues, expectedUpdatedAt: string) => Promise<ApiResult<Product>>;
  /**
   * After a save: attaches the photo chosen on the form, or removes the saved one if the owner removed it.
   * Null when the photo did not change.
   */
  saveProductPhoto: (id: string, values: ProductFormValues, before: Product | null) => Promise<ApiResult<Product> | null>;
  setProductStatus: (id: string, status: ProductStatus) => Promise<ApiResult<Product>>;
  /** Fetches one product from the database and refreshes the store's copy. */
  refreshProduct: (id: string) => Promise<ApiResult<Product>>;
  /** Puts fresh copies (from a list page) into the catalogue. */
  mergeProducts: (products: Product[]) => void;
  /**
   * Finds a product by its exact barcode or SKU in the database, for codes the in-memory catalogue does not hold
   * (a catalogue larger than CATALOGUE_LIMIT). Adds the product and its batches to the store and returns them.
   */
  lookupByCode: (code: string) => Promise<{ product: Product; batches: ProductBatch[] } | null>;
  /** Records a delivery through the service; returns the receipt it recorded, or why it refused. */
  receiveStock: (input: ReceiptInput) => Promise<ApiResult<StockReceipt>>;
  /** Records one adjustment through the service; returns its movement, or why it refused (for example, not enough stock). */
  adjustStock: (input: AdjustmentInput) => Promise<ApiResult<StockMovement>>;
  /**
   * Completes a sale in one step: validates the cart, FEFO batches and payment, then deducts the batches,
   * writes one Sale movement per batch and records the sale. Throws SaleError and changes nothing on failure.
   * `saleId` is chosen once per checkout; repeating it is refused, so a double click cannot sell twice.
   */
  /** Records the sale through the service (one transaction). Rejects with SaleError and changes nothing on failure. */
  completeSale: (cart: CartLine[], payment: PaymentInput, saleId: string) => Promise<SaleRecord>;
  /** Shows feedback on the current page, or on `path` when the action is about to navigate there. */
  showNotice: (tone: Notice['tone'], message: string, path?: string) => void;
  dismissNotice: () => void;
}

const InventoryContext = createContext<InventoryValue | null>(null);

const ACTOR = 'Store owner';
let noticeCounter = 0;
let idCounter = 0;

export function InventoryProvider({ children }: { children: ReactNode }) {
  const now = useMemo(() => new Date(), []);
  const [state, dispatch] = useReducer(inventoryReducer, { status: 'loading', loadError: null, catalogueTruncated: false, stockTruncated: false, products: [], batches: [], activity: [], receipts: [], movements: [], sales: [], notice: null });
  // Sale ids already submitted this session, checked synchronously before React has re-rendered.
  const submittedSales = useRef(new Set<string>());

  const [attempt, setAttempt] = useState(0);
  // An attendant's screens load no stock movement history (it is the owner's).
  const isOwner = useIsOwner();
  useEffect(() => {
    let cancelled = false;
    dispatch({ type: 'loading' });
    void loadCatalogue().then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        dispatch({ type: 'load-failed', message: result.failure.message });
        return;
      }
      // Each installation's database holds only its own edition's products and stock.
      void loadStock({ includeMovements: isOwner }).then((stock) => {
        if (cancelled) return;
        if (!stock.ok) {
          dispatch({ type: 'load-failed', message: stock.failure.message });
          return;
        }
        // Recorded sales (newest first, bounded) feed Sales History, the Dashboard and Reports.
        void loadSales().then((sales) => {
          if (cancelled) return;
          if (!sales.ok) {
            dispatch({ type: 'load-failed', message: sales.failure.message });
            return;
          }
          dispatch({
            type: 'loaded', products: result.data.products, truncated: result.data.truncated, stockTruncated: stock.data.truncated || sales.data.truncated,
            batches: stock.data.batches, activity: [], receipts: stock.data.receipts, movements: stock.data.movements, sales: sales.data.sales,
          });
        });
      });
    });
    return () => { cancelled = true; };
  }, [attempt, isOwner]);
  const reload = useCallback(() => setAttempt((value) => value + 1), []);

  const location = useLocation();
  const showNotice = useCallback((tone: Notice['tone'], message: string, path?: string) => {
    noticeCounter += 1;
    dispatch({ type: 'notice', notice: { id: noticeCounter, tone, message, path: path ?? window.location.hash.slice(1).split('?')[0]! } });
  }, []);

  // Feedback belongs to the page it was raised for, so it never follows the user somewhere else.
  useEffect(() => {
    if (state.notice && state.notice.path !== location.pathname) dispatch({ type: 'notice', notice: null });
  }, [location.pathname]); // Only on navigation, not when a new notice arrives.


  const dismissNotice = useCallback(() => dispatch({ type: 'notice', notice: null }), []);

  const getProduct = useCallback((id: string) => state.products.find((product) => product.id === id), [state.products]);

  const createProduct = useCallback(async (values: ProductFormValues): Promise<ApiResult<Product>> => {
    const result = await productsApi.create(formToBody(values, edition, { status: true }));
    if (!result.ok) return result;
    const product = productFromDto(result.data);
    dispatch({ type: 'upsert', product, activity: { id: `act-${product.id}-created`, productId: product.id, type: 'created', at: product.createdAt, actor: ACTOR, summary: 'Product registered' } });
    return { ok: true, data: product };
  }, []);

  const updateProduct = useCallback(async (id: string, values: ProductFormValues, expectedUpdatedAt: string): Promise<ApiResult<Product>> => {
    const before = state.products.find((product) => product.id === id);
    const result = await productsApi.update(id, { ...formToBody(values, edition, { status: false }), expectedUpdatedAt });
    if (!result.ok) return result;
    const product = productFromDto(result.data);
    dispatch({ type: 'upsert', product, activity: { id: `act-${id}-${product.updatedAt}`, productId: id, type: 'updated', at: product.updatedAt, actor: ACTOR, summary: before ? describeChanges(before, product) : 'Updated' } });
    return { ok: true, data: product };
  }, [state.products]);

  const saveProductPhoto = useCallback(async (id: string, values: ProductFormValues, before: Product | null): Promise<ApiResult<Product> | null> => {
    const result = values.imageToken
      ? await productsApi.setImage(id, values.imageToken)
      : values.imageUrl === null && before?.imageUrl
        ? await productsApi.removeImage(id)
        : null;
    if (!result) return null;
    if (!result.ok) return result;
    const product = productFromDto(result.data);
    dispatch({ type: 'upsert', product, activity: { id: `act-${id}-photo-${product.updatedAt}`, productId: id, type: 'updated', at: product.updatedAt, actor: ACTOR, summary: product.imageUrl ? 'Photo saved' : 'Photo removed' } });
    return { ok: true, data: product };
  }, []);

  const setProductStatus = useCallback(async (id: string, status: ProductStatus): Promise<ApiResult<Product>> => {
    const result = await productsApi.setStatus(id, status);
    if (!result.ok) return result;
    const product = productFromDto(result.data);
    dispatch({
      type: 'upsert',
      product,
      activity: { id: `act-${id}-${status}-${product.updatedAt}`, productId: id, type: status === 'active' ? 'activated' : 'deactivated', at: product.updatedAt, actor: ACTOR, summary: status === 'active' ? 'Activated: available for new sales' : 'Deactivated: hidden from new sales' },
    });
    return { ok: true, data: product };
  }, []);

  const refreshProduct = useCallback(async (id: string): Promise<ApiResult<Product>> => {
    const result = await productsApi.get(id);
    if (!result.ok) return result;
    const product = productFromDto(result.data);
    dispatch({ type: 'upsert', product });
    return { ok: true, data: product };
  }, []);

  const mergeProducts = useCallback((products: Product[]) => dispatch({ type: 'merge', products }), []);

  const lookupByCode = useCallback(async (code: string): Promise<{ product: Product; batches: ProductBatch[] } | null> => {
    const term = code.trim();
    if (!term) return null;
    const found = await productsApi.list({ page: 1, pageSize: 25, search: term, status: 'all', sort: 'name', direction: 'asc' });
    if (!found.ok) return null;
    const product = findByCode(found.data.items.map(productFromDto), term);
    if (!product) return null;
    const stock = await inventoryApi.product(product.id);
    const batches = stock.ok ? stock.data.batches.map(batchFromDto) : [];
    dispatch({ type: 'merge', products: [product] });
    if (batches.length > 0) dispatch({ type: 'stock-merge', batches, movements: [], receipts: [] });
    return { product, batches };
  }, []);

  const newId = (prefix: string) => {
    idCounter += 1;
    return `${prefix}-session-${Date.now()}-${idCounter}`;
  };

  const receiveStock = useCallback(async (input: ReceiptInput): Promise<ApiResult<StockReceipt>> => {
    const result = await inventoryApi.receive(input);
    if (!result.ok) return result;
    const receipts = receiptsFromMovements(result.data.movements);
    dispatch({ type: 'stock-merge', batches: result.data.batches.map(batchFromDto), movements: result.data.movements.map(movementFromDto), receipts });
    return { ok: true, data: receipts[0]! };
  }, []);

  const adjustStock = useCallback(async (input: AdjustmentInput): Promise<ApiResult<StockMovement>> => {
    const result = await inventoryApi.adjust(input);
    if (!result.ok) return result;
    const movement = movementFromDto(result.data.movement);
    dispatch({ type: 'stock-merge', batches: [batchFromDto(result.data.batch)], movements: [movement], receipts: [] });
    return { ok: true, data: movement };
  }, []);

  const completeSale = useCallback(async (cart: CartLine[], payment: PaymentInput, saleId: string): Promise<SaleRecord> => {
    // The same rules first, for a quick clear message; the service checks everything again in its transaction.
    const priced = priceCart(cart, state.products, state.batches, new Date());
    if (!priced.canCheckout) throw new SaleError(priced.issues);
    const paid = checkPayment(priced.total, payment);
    if (!paid.valid) throw new SaleError(Object.values(paid.errors));
    if (submittedSales.current.has(saleId)) throw new SaleError(['This sale is already being recorded.']);
    submittedSales.current.add(saleId);
    try {
      const result = await salesApi.complete(cart, payment, saleId, priced.total);
      if (!result.ok) {
        // Stock or prices changed since the cart was built: bring this window up to date, then say why.
        if (result.failure.code === 'INSUFFICIENT_STOCK' || result.failure.code === 'PRICE_CHANGED' || result.failure.code === 'STOCK_CHANGED') {
          const stock = await loadStock();
          if (stock.ok) dispatch({ type: 'stock-replace', batches: stock.data.batches, movements: stock.data.movements, receipts: stock.data.receipts });
        }
        throw new SaleError([result.failure.message]);
      }
      const sale = saleFromDto(result.data.sale);
      dispatch({ type: 'sale-recorded', batches: result.data.batches.map(batchFromDto), movements: result.data.movements.map(movementFromDto), sale });
      return sale;
    } finally {
      submittedSales.current.delete(saleId);
    }
  }, [state.products, state.batches]);

  const value = useMemo<InventoryValue>(() => ({
    ...state, now, getProduct, reload, createProduct, updateProduct, saveProductPhoto, setProductStatus, refreshProduct, mergeProducts, lookupByCode, receiveStock, adjustStock, completeSale,
    showNotice, dismissNotice,
  }), [state, now, getProduct, reload, createProduct, updateProduct, saveProductPhoto, setProductStatus, refreshProduct, mergeProducts, lookupByCode, receiveStock, adjustStock, completeSale,
    showNotice, dismissNotice]);

  return <InventoryContext.Provider value={value}>{children}</InventoryContext.Provider>;
}

export function useInventory(): InventoryValue {
  const value = useContext(InventoryContext);
  if (!value) throw new Error('useInventory must be used inside InventoryProvider.');
  return value;
}
