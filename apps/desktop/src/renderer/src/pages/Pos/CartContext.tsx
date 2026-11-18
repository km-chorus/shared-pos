import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { CartLine } from '../../inventory/sales.js';

/**
 * The cart lives above the routes, so a half-built sale survives a look at another page.
 * It is cleared only by an explicit "Clear cart" or after a sale completes.
 */
interface CartValue {
  lines: CartLine[];
  setLines: (update: (lines: CartLine[]) => CartLine[]) => void;
}

const CartContext = createContext<CartValue | null>(null);

export function CartProvider({ children }: { children: ReactNode }) {
  const [lines, setState] = useState<CartLine[]>([]);
  const value = useMemo<CartValue>(() => ({ lines, setLines: (update) => setState(update) }), [lines]);
  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartValue {
  const value = useContext(CartContext);
  if (!value) throw new Error('useCart must be used inside CartProvider.');
  return value;
}
