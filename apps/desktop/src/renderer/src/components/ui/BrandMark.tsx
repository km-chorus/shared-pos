import mark from '../../assets/chorvex-mark.png?inline';

/**
 * The Chorvex POS mark (the logo's navy oval with the cart), the same in every edition: in the sidebar, and wherever
 * a small square mark is needed. Made from the official logo by scripts/make-brand.cjs; built into the page as an
 * embedded image (the page's policy allows only embedded and product-photo images).
 */
export function BrandMark({ className = 'brand-mark' }: { className?: string }) {
  return <img className={className} src={mark} alt="" aria-hidden="true" width={128} height={128} draggable={false} />;
}
