"use client";

import { type ReactNode, useEffect, useRef } from "react";

/**
 * Bottom "More" sheet (P0-E9-4A.3-UX1). The same native <dialog> treatment
 * as the worker shell's More sheet: a modal sheet anchored to the bottom of
 * the viewport, a visible title, a 44 px close button, focus trapped by the
 * browser, Escape and backdrop clicks close it, and focus returns to the
 * trigger. The caller owns the open state and renders the rows.
 */
export function MoreSheet({
  id,
  title,
  open,
  onClose,
  children,
}: {
  id: string;
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = `${id}-title`;

  useEffect(() => {
    const sheet = ref.current;
    if (!sheet) return;
    if (open && !sheet.open) sheet.showModal();
    if (!open && sheet.open) sheet.close();
  }, [open]);

  useEffect(() => {
    const sheet = ref.current;
    if (!sheet) return;
    function onBackdropClick(event: MouseEvent) {
      if (event.target === sheet) onClose();
    }
    sheet.addEventListener("click", onBackdropClick);
    return () => sheet.removeEventListener("click", onBackdropClick);
  }, [onClose]);

  return (
    <dialog
      ref={ref}
      id={id}
      aria-labelledby={titleId}
      onClose={onClose}
      className="m-0 mx-auto mt-auto w-full max-w-xl rounded-t-xl border-0 bg-surface p-0 text-foreground shadow-elevated backdrop:bg-chelth-ink/40"
    >
      <div className="flex flex-col gap-2 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="font-display text-lg font-semibold text-chelth-navy">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex size-11 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-muted"
          >
            <svg
              viewBox="0 0 24 24"
              aria-hidden="true"
              focusable="false"
              className="size-5"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
            >
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
            <span className="sr-only">Close menu</span>
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

/** A row in a More sheet: 44 px minimum target; the current row is marked in text and colour. */
export const MORE_SHEET_ROW =
  "flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-base text-foreground hover:bg-surface-muted aria-[current]:bg-chelth-mint-mist aria-[current]:font-semibold aria-[current]:text-chelth-teal-dark aria-[selected=true]:bg-chelth-mint-mist aria-[selected=true]:font-semibold aria-[selected=true]:text-chelth-teal-dark";

/** "More" trigger glyph: a down chevron (the label carries the meaning). */
export function ChevronDown() {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      className="size-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m4 6 4 4 4-4" />
    </svg>
  );
}
