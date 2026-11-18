import { Search } from 'lucide-react';
import type { InputHTMLAttributes } from 'react';

type SearchInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>;

export function SearchInput(props: SearchInputProps) {
  return (
    <label className="search-input-wrap">
      <Search className="search-input-icon" size={15} strokeWidth={1.8} aria-hidden="true" />
      <input className="search-input" type="search" {...props} />
    </label>
  );
}