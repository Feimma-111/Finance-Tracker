import { useEffect, useRef, useState } from "react";
import { FAST } from "../motion";

/* A message along the bottom of the screen for a few seconds, with an
   optional action: "Deleted “Boba” · Undo". Any component can show one with
   showToast(); <Toasts> (in App) draws it and reloads the screens after its
   action runs. */

const TOAST_EVENT = "finance-tracker:toast";
const SHOW_MS = 7000;

export interface Toast {
  text: string;
  action?: { label: string; run: () => Promise<unknown> };
}

export function showToast(toast: Toast) {
  window.dispatchEvent(new CustomEvent<Toast>(TOAST_EVENT, { detail: toast }));
}

export function Toasts({ onChanged }: { onChanged: () => void }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const timer = useRef<number | undefined>(undefined); // hides it, then takes it away

  function hide() {
    window.clearTimeout(timer.current);
    setLeaving(true); // fades out first
    timer.current = window.setTimeout(() => setToast(null), FAST);
  }

  useEffect(() => {
    const show = (event: Event) => {
      window.clearTimeout(timer.current);
      setToast((event as CustomEvent<Toast>).detail);
      setBusy(false);
      setLeaving(false);
      timer.current = window.setTimeout(hide, SHOW_MS);
    };
    window.addEventListener(TOAST_EVENT, show);
    return () => {
      window.removeEventListener(TOAST_EVENT, show);
      window.clearTimeout(timer.current);
    };
  }, []);

  if (!toast) return null;

  async function act() {
    if (!toast?.action) return;
    setBusy(true);
    window.clearTimeout(timer.current);
    try {
      await toast.action.run();
      hide();
      onChanged();
    } catch (e) {
      setToast({ text: (e as Error).message });
      timer.current = window.setTimeout(hide, SHOW_MS);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`toast ${leaving ? "leaving" : ""}`} role="status">
      <span>{toast.text}</span>
      {toast.action && (
        <button className="btn-link toast-action" type="button" onClick={act} disabled={busy}>
          {busy ? "…" : toast.action.label}
        </button>
      )}
      <button className="toast-close" type="button" aria-label="Dismiss" onClick={hide}>×</button>
    </div>
  );
}
