"use client";

import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";

import { RefPanel } from "@/components/reference/locked-reference";
import { ChevronDown } from "@/components/ui/more-sheet";
import { cn } from "@/lib/utils/cn";

/**
 * Phone-only collapsible sections (P0-E9-4A.3-UX1A).
 *
 * Below `md` a disclosure button (`aria-expanded` / `aria-controls`) shows or
 * hides the section; from `md` the button is not rendered visibly and the
 * content is always shown, so desktop layouts are unchanged. Collapsing only
 * hides the content with CSS: inputs stay mounted, so unsaved values are kept
 * and are still submitted with their form. A section opens itself whenever a
 * field inside it is marked invalid or an error alert appears in it.
 */
function useRevealOnError(open: boolean, reveal: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node || open) return;
    const check = () => {
      if (node.querySelector('[aria-invalid="true"], [role="alert"]')) reveal();
    };
    check();
    const observer = new MutationObserver(check);
    observer.observe(node, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-invalid", "role"],
    });
    return () => observer.disconnect();
  }, [open, reveal]);
  return ref;
}

const TOGGLE =
  "inline-flex min-h-11 items-center gap-1.5 rounded-md text-[14px] font-semibold text-chelth-navy hover:text-primary md:hidden";

function Chevron({ open }: { open: boolean }) {
  return (
    <span className={cn("inline-flex transition-transform", open && "rotate-180")}>
      <ChevronDown />
    </span>
  );
}

/** A collapsible group inside a form (or any panel body). */
export function MobileDisclosure({
  label,
  summary,
  defaultOpen = false,
  children,
}: {
  label: string;
  /** One short line shown under the button while collapsed. */
  summary?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const contentId = useId();
  const reveal = useCallback(() => setOpen(true), []);
  const ref = useRevealOnError(open, reveal);
  return (
    <div className="flex flex-col">
      <h3 className="border-b border-[rgba(18,107,103,0.10)] md:hidden">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={contentId}
          onClick={() => setOpen((value) => !value)}
          className={cn(TOGGLE, "w-full justify-between font-display text-[15px]")}
        >
          {label}
          <Chevron open={open} />
        </button>
      </h3>
      {!open && summary ? (
        <p className="pt-2 text-[13px] break-words text-slate-600 md:hidden">{summary}</p>
      ) : null}
      <div id={contentId} ref={ref} className={cn(!open && "max-md:hidden", "max-md:pt-4")}>
        {children}
      </div>
    </div>
  );
}

/** The locked RefPanel with a phone-only Show / Hide control in its action slot. */
export function CollapsiblePanel({
  title,
  titleId,
  summary,
  defaultOpen = false,
  className,
  children,
}: {
  title: string;
  titleId: string;
  summary?: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const contentId = useId();
  const reveal = useCallback(() => setOpen(true), []);
  const ref = useRevealOnError(open, reveal);
  return (
    <RefPanel
      title={title}
      titleId={titleId}
      className={className}
      action={
        <button
          type="button"
          aria-expanded={open}
          aria-controls={contentId}
          // The visible word starts the name (WCAG 2.5.3 Label in Name).
          aria-label={`${open ? "Hide" : "Show"} ${title}`}
          onClick={() => setOpen((value) => !value)}
          className={cn(TOGGLE, "px-2 text-[13.5px] font-medium text-primary")}
        >
          {open ? "Hide" : "Show"}
          <Chevron open={open} />
        </button>
      }
    >
      {!open && summary ? (
        <p className="px-[5px] pb-1 text-[13px] break-words text-slate-600 md:hidden">{summary}</p>
      ) : null}
      <div id={contentId} ref={ref} className={cn(!open && "max-md:hidden")}>
        {children}
      </div>
    </RefPanel>
  );
}
