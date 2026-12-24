import { useEffect, useState } from 'react';
import { subscribeToast } from '../engines/resilienceEngine.js';

/** v1.20 极简轻磨砂 Toast：1.8s 自动淡出，替代浏览器原生 alert。 */
export default function Toast() {
  const [toast, setToast] = useState(null);

  useEffect(() => {
    let timer = null;
    const unsubscribe = subscribeToast((payload) => {
      if (timer) window.clearTimeout(timer);
      setToast(payload);
      timer = window.setTimeout(() => setToast(null), 1800);
    });
    return () => {
      unsubscribe();
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  if (!toast) return null;
  const isAlert = toast.tone === 'alert';
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed bottom-6 left-1/2 z-[90] -translate-x-1/2"
    >
      <div
        className={`flex items-center gap-2 rounded-full border px-4 py-1.5 text-[11px] shadow-[0_10px_30px_rgba(31,29,26,0.12)] backdrop-blur ${
          isAlert
            ? 'border-[rgba(184,59,50,0.30)] bg-[rgba(244,241,234,0.92)] text-[#B83B32]'
            : 'border-[rgba(31,29,26,0.12)] bg-[rgba(244,241,234,0.92)] text-[#1F1D1A]'
        }`}
      >
        <span
          className={`h-1.5 w-1.5 rounded-full ${isAlert ? 'bg-[#B83B32]' : 'bg-[#7A746B]'}`}
        />
        <span className="tabular-nums">{toast.message}</span>
      </div>
    </div>
  );
}
