import { useEffect, useRef, type ReactNode } from 'react';

/** A question that has to be answered before anything is lost. */
export function ConfirmDialog({ title, children, confirm, cancel = 'Cancel', busy, onConfirm, onCancel }: {
  title: string; children: ReactNode; confirm: string; cancel?: string; busy?: boolean;
  onConfirm: () => void; onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // The browser's own modal: it holds the focus, dims the page and closes on Escape.
  useEffect(() => { ref.current?.showModal?.(); }, []);
  return (
    <dialog
      ref={ref} aria-labelledby="confirm-title" onCancel={e => { e.preventDefault(); onCancel(); }}
      className="w-full max-w-md rounded-xl border p-6 backdrop:bg-slate-950/55"
      style={{ borderColor: 'var(--rule)', background: 'var(--sheet)', color: 'var(--ink)' }}
    >
      <h2 id="confirm-title" className="font-display text-lg font-semibold">{title}</h2>
      <p className="mt-2 text-sm leading-relaxed text-[var(--muted)]">{children}</p>
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" onClick={onCancel} disabled={busy} className="btn-ghost" autoFocus>{cancel}</button>
        <button type="button" onClick={onConfirm} disabled={busy} className="btn-danger">{confirm}</button>
      </div>
    </dialog>
  );
}
