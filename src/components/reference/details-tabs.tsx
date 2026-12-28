"use client";

import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { ChevronDown, MORE_SHEET_ROW, MoreSheet } from "@/components/ui/more-sheet";
import { cn } from "@/lib/utils/cn";

export type DetailsTab = { id: string; label: string; content: ReactNode };

/**
 * In-place drawer tabs (locked Workforce "Professional Details"): an ARIA
 * tablist with roving focus and arrow-key navigation. Panels are rendered by
 * the server and passed in; only the selection lives here.
 *
 * `mobilePrimary` (P0-E9-4A.3-UX1, optional): below `md` only those tabs —
 * plus the selected one — stay in the row, and a "More sections" button
 * beside the tablist opens a bottom sheet listing the rest, so no section is
 * hidden behind horizontal scrolling. Without it the component behaves
 * exactly as before.
 *
 * `hashPrefix` (P0-E9-4A.3-UX1A, optional): a same-page link to
 * `#{hashPrefix}{tab id}` — on load or when clicked — selects that tab,
 * scrolls the tab row into view and focuses the tab. The hash replaces the
 * current history entry, so Back still leaves the page. Without it nothing
 * changes.
 */
export function DetailsTabs({
  tabs,
  label,
  mobilePrimary,
  hashPrefix,
}: {
  tabs: readonly DetailsTab[];
  label: string;
  mobilePrimary?: readonly string[];
  hashPrefix?: string;
}) {
  const [selected, setSelected] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);
  const baseId = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const closeMore = useCallback(() => setMoreOpen(false), []);
  const rowRef = useRef<HTMLDivElement>(null);
  const tabIds = tabs.map((tab) => tab.id).join("|");

  useEffect(() => {
    if (!hashPrefix) return;
    const ids = tabIds.split("|");
    const open = (hash: string, smooth: boolean) => {
      if (!hash.startsWith(`#${hashPrefix}`)) return false;
      const index = ids.indexOf(hash.slice(hashPrefix.length + 1));
      if (index === -1) return false;
      setSelected(index);
      setMoreOpen(false);
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
      rowRef.current?.scrollIntoView?.({
        behavior: smooth && !reduce ? "smooth" : "auto",
        block: "start",
      });
      requestAnimationFrame(() => refs.current[index]?.focus({ preventScroll: true }));
      return true;
    };
    open(window.location.hash, false);
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href^='#']");
      const hash = link?.getAttribute("href");
      if (!hash || !open(hash, true)) return;
      event.preventDefault();
      window.history.replaceState(window.history.state, "", hash);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [hashPrefix, tabIds]);

  const compactHidden = (index: number) =>
    mobilePrimary !== undefined &&
    index !== selected &&
    !mobilePrimary.includes(tabs[index]?.id ?? "");
  const secondary = mobilePrimary
    ? tabs
        .map((tab, index) => ({ tab, index }))
        .filter(({ tab }) => !mobilePrimary.includes(tab.id))
    : [];

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    // Only tabs currently rendered take part in roving focus.
    const visible = tabs
      .map((_, i) => i)
      .filter((i) => refs.current[i] !== null && refs.current[i]?.offsetParent !== null);
    const position = visible.indexOf(index);
    if (position === -1 || visible.length === 0) return;
    const last = visible.length - 1;
    const nextPosition =
      event.key === "ArrowRight"
        ? position === last
          ? 0
          : position + 1
        : event.key === "ArrowLeft"
          ? position === 0
            ? last
            : position - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (nextPosition === null) return;
    const next = visible[nextPosition] ?? index;
    event.preventDefault();
    setSelected(next);
    refs.current[next]?.focus();
  }

  function choose(index: number) {
    setSelected(index);
    setMoreOpen(false);
    // Focus the newly selected tab once the sheet has closed.
    requestAnimationFrame(() => refs.current[index]?.focus());
  }

  return (
    <div className="flex flex-col">
      <div
        ref={rowRef}
        className="flex scroll-mt-24 items-stretch gap-3 border-b border-[rgba(18,107,103,0.14)]"
      >
        <div
          role="tablist"
          aria-label={label}
          className="flex h-[44px] min-w-0 flex-1 items-stretch gap-7 max-md:gap-5"
        >
          {tabs.map((tab, index) => (
            <button
              key={tab.id}
              ref={(node) => {
                refs.current[index] = node;
              }}
              type="button"
              role="tab"
              id={`${baseId}-tab-${tab.id}`}
              aria-controls={`${baseId}-panel-${tab.id}`}
              aria-selected={selected === index}
              tabIndex={selected === index ? 0 : -1}
              onClick={() => setSelected(index)}
              onKeyDown={(event) => onKeyDown(event, index)}
              className={cn(
                "relative -mb-px px-0.5 text-[14.5px] whitespace-nowrap transition-colors",
                "after:absolute after:inset-x-0 after:bottom-0 after:h-[3px] after:rounded-full after:content-['']",
                selected === index
                  ? "font-semibold text-[color-mix(in_srgb,var(--chelth-navy)_72%,black)] after:bg-primary"
                  : "font-medium text-slate-500 after:bg-transparent hover:text-chelth-navy",
                compactHidden(index) && "max-md:hidden",
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
        {secondary.length > 0 ? (
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            aria-controls={`${baseId}-more`}
            onClick={() => setMoreOpen(true)}
            // "More" on screen (UX1A): the longer label clipped the last
            // visible tab at 390 px. The name keeps the visible word first.
            aria-label="More sections"
            className="-mb-px inline-flex min-h-11 shrink-0 items-center gap-1 px-1 text-[14.5px] font-medium text-slate-500 hover:text-chelth-navy md:hidden"
          >
            More
            <ChevronDown />
          </button>
        ) : null}
      </div>
      {secondary.length > 0 ? (
        <MoreSheet id={`${baseId}-more`} title={label} open={moreOpen} onClose={closeMore}>
          <ul className="flex flex-col">
            {tabs.map((tab, index) => (
              <li key={tab.id}>
                <button
                  type="button"
                  aria-current={selected === index ? "true" : undefined}
                  className={MORE_SHEET_ROW}
                  onClick={() => choose(index)}
                >
                  <span className="flex-1">{tab.label}</span>
                  {selected === index ? (
                    <span className="text-[12.5px] font-medium text-chelth-teal-dark">Showing</span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        </MoreSheet>
      ) : null}
      {tabs.map((tab, index) => (
        <div
          key={tab.id}
          role="tabpanel"
          id={`${baseId}-panel-${tab.id}`}
          aria-labelledby={`${baseId}-tab-${tab.id}`}
          hidden={selected !== index}
          className="pt-4"
        >
          {tab.content}
        </div>
      ))}
    </div>
  );
}
