"use client";

import Link from "next/link";
import { useCallback, useId, useState } from "react";

import { cn } from "@/lib/utils/cn";

import { ChevronDown, MORE_SHEET_ROW, MoreSheet } from "./more-sheet";
import { type SectionTab, SectionTabs } from "./section-tabs";

/**
 * Section tabs that stay fully visible on phones (P0-E9-4A.3-UX1).
 *
 * From `md` up this is the approved SectionTabs row, unchanged. Below `md`
 * the first `primaryCount` tabs stay in the row and the rest move into a
 * "More" bottom sheet, so no destination is hidden behind horizontal
 * scrolling. When the current page is one of the sheet's destinations, the
 * More trigger shows that page's name with the active underline, so the
 * current location is always visible. Every destination is still a URL:
 * deep links and browser back behave exactly as before.
 */
export function ResponsiveSectionTabs({
  label,
  tabs,
  primaryCount = 2,
}: {
  label: string;
  tabs: readonly SectionTab[];
  primaryCount?: number;
}) {
  const [open, setOpen] = useState(false);
  const sheetId = useId();
  const close = useCallback(() => setOpen(false), []);
  const primary = tabs.slice(0, primaryCount);
  const secondary = tabs.slice(primaryCount);
  const currentSecondary = secondary.find((tab) => tab.current);

  return (
    <>
      <SectionTabs label={label} tabs={tabs} className="max-md:hidden" />
      <nav aria-label={label} className="border-b border-[rgba(18,107,103,0.14)] md:hidden">
        <ul className="grid auto-cols-fr grid-flow-col">
          {primary.map((tab) => (
            <li key={tab.href} className="min-w-0">
              <Link
                href={tab.href}
                aria-current={tab.current ? "page" : undefined}
                className={cn(
                  "-mb-px flex min-h-11 items-center justify-center border-b-[3px] px-2 text-center text-[14.5px] focus-visible:outline-offset-[-3px]",
                  tab.current
                    ? "border-primary font-semibold text-chelth-navy"
                    : "border-transparent font-medium text-slate-500 hover:text-chelth-navy",
                )}
              >
                <span className="truncate">{tab.label}</span>
              </Link>
            </li>
          ))}
          {secondary.length > 0 ? (
            <li className="min-w-0">
              <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={open}
                aria-controls={sheetId}
                onClick={() => setOpen(true)}
                // One clean name when a sheet destination is current (UX1A):
                // separate spans produced "Page and sharing , current page".
                aria-label={
                  currentSecondary
                    ? `${currentSecondary.label}, current page. More sections`
                    : undefined
                }
                className={cn(
                  "-mb-px flex min-h-11 w-full items-center justify-center gap-1 border-b-[3px] px-2 text-[14.5px] focus-visible:outline-offset-[-3px]",
                  currentSecondary
                    ? "border-primary font-semibold text-chelth-navy"
                    : "border-transparent font-medium text-slate-500 hover:text-chelth-navy",
                )}
              >
                <span className="truncate">
                  {currentSecondary ? currentSecondary.label : "More"}
                </span>
                <ChevronDown />
              </button>
            </li>
          ) : null}
        </ul>
      </nav>
      {secondary.length > 0 ? (
        <MoreSheet id={sheetId} title={`More in ${label}`} open={open} onClose={close}>
          <ul className="flex flex-col">
            {secondary.map((tab) => (
              <li key={tab.href}>
                <Link
                  href={tab.href}
                  aria-current={tab.current ? "page" : undefined}
                  className={MORE_SHEET_ROW}
                  onClick={close}
                >
                  <span className="flex-1">{tab.label}</span>
                  {tab.current ? (
                    <span className="text-[12.5px] font-medium text-chelth-teal-dark">Current</span>
                  ) : null}
                </Link>
              </li>
            ))}
          </ul>
        </MoreSheet>
      ) : null}
    </>
  );
}
