import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';

/**
 * Form controls with one labelling model: a visible label above the control, an optional hint,
 * and an error or warning tied to the control with aria-describedby.
 */

interface FieldProps {
  id: string;
  label: string;
  required?: boolean;
  hint?: string | undefined;
  error?: string | undefined;
  warning?: string | undefined;
  /** Text shown after the label, such as "Optional". */
  aside?: string;
  className?: string;
  children: ReactNode;
}

export function describedBy(id: string, hint?: string, error?: string, warning?: string): string | undefined {
  const ids = [hint ? `${id}-hint` : null, error ? `${id}-error` : null, !error && warning ? `${id}-warning` : null].filter(Boolean);
  return ids.length > 0 ? ids.join(' ') : undefined;
}

export function Field({ id, label, required = false, hint, error, warning, aside, className, children }: FieldProps) {
  return (
    <div className={`field${error ? ' has-error' : warning ? ' has-warning' : ''}${className ? ` ${className}` : ''}`}>
      <label className="field-label" htmlFor={id}>
        {label}
        {required && <span className="field-required" aria-hidden="true">*</span>}
        {required && <span className="visually-hidden"> (required)</span>}
        {aside && !required && <span className="field-aside">{aside}</span>}
      </label>
      {children}
      {hint && <p className="field-hint" id={`${id}-hint`}>{hint}</p>}
      {error && <p className="field-error" id={`${id}-error`}>{error}</p>}
      {!error && warning && <p className="field-warning" id={`${id}-warning`}>{warning}</p>}
    </div>
  );
}

type ControlState = { invalid?: boolean | undefined; describedById?: string | undefined };

export function TextInput({ invalid, describedById, className, ...props }: InputHTMLAttributes<HTMLInputElement> & ControlState) {
  return <input className={`input${className ? ` ${className}` : ''}`} aria-invalid={invalid || undefined} aria-describedby={describedById} {...props} />;
}

/** A cedi amount with the currency shown as a fixed prefix inside the control. */
export function MoneyInput({ invalid, describedById, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & ControlState) {
  return (
    <div className={`input-affix${invalid ? ' is-invalid' : ''}`}>
      <span className="input-prefix" aria-hidden="true">GH₵</span>
      <input className="input num" type="text" inputMode="decimal" autoComplete="off" aria-invalid={invalid || undefined} aria-describedby={describedById} {...props} />
    </div>
  );
}

export function SelectInput({ invalid, describedById, className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement> & ControlState) {
  return (
    <select className={`input select${className ? ` ${className}` : ''}`} aria-invalid={invalid || undefined} aria-describedby={describedById} {...props}>
      {children}
    </select>
  );
}

export function TextArea({ invalid, describedById, className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & ControlState) {
  return <textarea className={`input textarea${className ? ` ${className}` : ''}`} aria-invalid={invalid || undefined} aria-describedby={describedById} {...props} />;
}

interface SwitchProps {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  error?: string | undefined;
  onChange: (checked: boolean) => void;
}

/** An on/off setting: the title and description on the left, the switch on the right. */
export function Switch({ id, label, description, checked, disabled = false, error, onChange }: SwitchProps) {
  return (
    <div className={`switch-row${error ? ' has-error' : ''}`}>
      <div className="switch-copy">
        <label className="switch-label" htmlFor={id}>{label}</label>
        <p className="field-hint" id={`${id}-hint`}>{description}</p>
        {error && <p className="field-error" id={`${id}-error`}>{error}</p>}
      </div>
      <input
        id={id}
        className="switch"
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        aria-describedby={error ? `${id}-hint ${id}-error` : `${id}-hint`}
        onChange={(event) => onChange(event.target.checked)}
      />
    </div>
  );
}
