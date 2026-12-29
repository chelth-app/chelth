"use client";

import { useState } from "react";

import { Button } from "./button";

/**
 * Copies a value the page already shows (a public link or an application
 * reference). The visible label changes to "Copied" and a polite status
 * message announces it; if the browser refuses clipboard access, the button
 * says so instead of claiming success.
 */
export function CopyButton({
  value,
  label,
  copiedLabel = "Copied",
  size = "sm",
  variant = "outline",
}: {
  value: string;
  label: string;
  copiedLabel?: string;
  size?: "sm" | "md";
  variant?: "outline" | "primary";
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      <Button type="button" variant={variant} size={size} onClick={() => void copy()}>
        {state === "copied" ? copiedLabel : label}
      </Button>
      <span role="status" className="text-[13px] text-slate-600">
        {state === "copied" ? <span className="sr-only">Copied to the clipboard.</span> : null}
        {state === "failed" ? "Copying is not available here. Select the text to copy it." : null}
      </span>
    </span>
  );
}
