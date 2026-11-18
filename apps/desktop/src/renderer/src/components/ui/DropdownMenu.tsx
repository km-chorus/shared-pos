import type { ReactNode } from 'react';

interface DropdownMenuProps {
  label: string;
  trigger: ReactNode;
  children: ReactNode;
}

export function DropdownMenu({ label, trigger, children }: DropdownMenuProps) {
  return (
    <details className="dropdown-menu">
      <summary aria-label={label}>{trigger}</summary>
      <div className="dropdown-panel">{children}</div>
    </details>
  );
}