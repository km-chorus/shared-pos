import logo from '../../assets/chorvex-pos.png?inline';

/**
 * The Chorvex POS logo: the maker of every edition (MedStock, AgroStock, MartStock). Built into the page as an
 * embedded image (the page's policy allows only embedded and product-photo images), from the official file via
 * scripts/make-brand.cjs.
 */
export function ChorvexLogo({ className }: { className?: string }) {
  return <img className={className} src={logo} alt="Chorvex POS" width={720} height={240} draggable={false} />;
}
