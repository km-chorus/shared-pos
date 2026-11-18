import { edition } from '../../edition/edition.js';

/**
 * The edition's mark on its accent colour: the pharmacy green cross every drug store in the street already
 * carries, or a sprout for the Agro-Chemicals edition.
 */
export function BrandMark({ className = 'brand-mark' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 28 28" aria-hidden="true">
      <rect width="28" height="28" rx="8" fill="var(--accent)" />
      {edition.id === 'agro-chemicals' ? (
        <g fill="#ffffff">
          <path d="M13 22.5V14h2v8.5z" />
          <path d="M14 15.5c-4.6 0-6.9-3.2-6.5-7.2 3.9-.1 6.5 2.6 6.5 7.2z" />
          <path d="M14 13.5c0-4.4 2.7-7.1 6.6-7 .3 4.1-2.2 7-6.6 7z" />
        </g>
      ) : (
        <path d="M11.5 6.5h5v5h5v5h-5v5h-5v-5h-5v-5h5z" fill="#ffffff" />
      )}
    </svg>
  );
}
