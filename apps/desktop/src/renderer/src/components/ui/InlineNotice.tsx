import { useEffect } from 'react';
import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';

interface InlineNoticeProps {
  tone: 'success' | 'info' | 'error' | 'warning';
  message: string;
  /** Success and info notices dismiss themselves after this many milliseconds; errors stay until closed. */
  autoDismissMs?: number;
  onDismiss?: () => void;
}

const icons = { success: CircleCheck, info: Info, error: CircleAlert, warning: CircleAlert };

/** Feedback after an action, shown in the page rather than over it. */
export function InlineNotice({ tone, message, autoDismissMs = 7000, onDismiss }: InlineNoticeProps) {
  const Icon = icons[tone];

  useEffect(() => {
    if (!onDismiss || tone === 'error' || tone === 'warning') return undefined;
    const timer = window.setTimeout(onDismiss, autoDismissMs);
    return () => window.clearTimeout(timer);
  }, [autoDismissMs, message, onDismiss, tone]);

  return (
    <div className={`inline-notice is-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon size={16} strokeWidth={1.9} aria-hidden="true" />
      <p>{message}</p>
      {onDismiss && (
        <button className="icon-button inline-notice-close" type="button" onClick={onDismiss} aria-label="Dismiss message">
          <X size={15} />
        </button>
      )}
    </div>
  );
}
