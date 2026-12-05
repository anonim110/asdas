import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';
import { useToast, ToastType } from '../store/toast';

const STYLES: Record<ToastType, { icon: typeof Info; accent: string; icon_: string }> = {
  success: { icon: CheckCircle2, accent: 'bg-emerald-600', icon_: 'text-emerald-600 dark:text-emerald-400' },
  error: { icon: AlertCircle, accent: 'bg-red-600', icon_: 'text-red-600 dark:text-red-400' },
  info: { icon: Info, accent: 'bg-brand', icon_: 'text-brand' },
};

// Fixed toast stack shown above the mobile nav. Each toast slides in, shows a
// countdown line for its remaining lifetime, and fades out when dismissed.
export function Toaster() {
  const { toasts, dismiss } = useToast();

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-20 z-[110] flex flex-col items-center gap-2 px-4 sm:bottom-6"
    >
      {toasts.map((t) => {
        const { icon: Icon, accent, icon_ } = STYLES[t.type];
        return (
          <div
            key={t.id}
            className={`toast-card pointer-events-auto relative flex w-full max-w-sm items-center gap-3 overflow-hidden rounded-md border border-stone-300 bg-[#fbf9f3] py-3 pl-5 pr-3 shadow-[0_14px_30px_-18px_rgba(0,0,0,0.55)] dark:border-white/10 dark:bg-[#1b1b17] ${
              t.leaving ? 'animate-toast-out' : 'animate-toast-in'
            }`}
          >
            <span className={`absolute inset-y-0 left-0 w-1 ${accent}`} aria-hidden="true" />
            <Icon size={20} className={`shrink-0 ${icon_}`} />
            <p className="flex-1 text-sm font-semibold">{t.message}</p>
            <button onClick={() => dismiss(t.id)} className="icon-button min-h-8 min-w-8 p-0" aria-label="Dismiss toast">
              <X size={16} />
            </button>
            {!t.leaving && (
              <span
                className={`absolute inset-x-0 bottom-0 h-0.5 origin-left animate-toast-progress ${accent} opacity-40`}
                aria-hidden="true"
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
