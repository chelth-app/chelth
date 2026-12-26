"use client";

import { useRouter } from "next/navigation";
import { useActionState, useId, useRef, useState } from "react";

import { FormAlert } from "@/components/forms/form-alert";
import { SubmitButton } from "@/components/forms/submit-button";
import { Button } from "@/components/ui/button";

import { removeLogoAction } from "../../actions";

type Outcome = { kind: "success" | "error"; message: string } | null;

const ACCEPT = "image/png,image/jpeg,image/webp";
const MAX_BYTES = 2 * 1024 * 1024;

/**
 * Upload, replace or remove the agency logo (P0-E9-4A.3-R1). The file goes to
 * a same-origin Route Handler that decodes, bounds and re-encodes it; the
 * database verifies the result. Nothing here is trusted: the size and type
 * checks below only save a round trip.
 */
export function BrandingLogoForm({
  organisationId,
  logo,
  agencyName,
}: {
  organisationId: string;
  logo: { version: string; width: number; height: number } | null;
  agencyName: string;
}) {
  const router = useRouter();
  const inputId = useId();
  const hintId = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [removeState, removeAction] = useActionState(removeLogoAction, null);
  const base = `/app/organisations/${organisationId}/recruitment/sharing/logo`;

  async function upload(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) {
      setOutcome({ kind: "error", message: "Choose an image file." });
      return;
    }
    if (file.size > MAX_BYTES) {
      setOutcome({ kind: "error", message: "The logo must be 2 MB or smaller." });
      return;
    }
    setBusy(true);
    setOutcome(null);
    try {
      const body = new FormData();
      body.set("logo", file);
      const response = await fetch(base, { method: "POST", body, credentials: "same-origin" });
      const result = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setOutcome({
          kind: "error",
          message: result.error ?? "The logo could not be saved. Please try again.",
        });
        return;
      }
      if (fileRef.current) fileRef.current.value = "";
      setOutcome({ kind: "success", message: logo ? "Logo replaced." : "Logo uploaded." });
      router.refresh();
    } catch {
      setOutcome({ kind: "error", message: "The logo could not be saved. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex min-h-20 items-center gap-4 rounded-lg border border-border bg-white p-3">
        {logo ? (
          // eslint-disable-next-line @next/next/no-img-element -- authorised same-origin preview
          <img
            src={`${base}?v=${logo.version}`}
            alt={`${agencyName} logo`}
            width={logo.width}
            height={logo.height}
            className="h-14 w-auto max-w-[220px] object-contain"
          />
        ) : (
          <p className="text-sm text-slate-600">
            No logo yet. Your page shows your agency name with your accent colour.
          </p>
        )}
      </div>

      <form onSubmit={upload} className="flex flex-col gap-2" noValidate>
        <label htmlFor={inputId} className="text-sm font-medium text-foreground">
          Logo image file
        </label>
        <input
          ref={fileRef}
          id={inputId}
          name="logo"
          type="file"
          accept={ACCEPT}
          aria-describedby={hintId}
          className="text-sm file:mr-3 file:rounded-md file:border file:border-border file:bg-white file:px-3 file:py-1.5 file:text-sm"
        />
        <p id={hintId} className="text-xs text-slate-600">
          PNG, JPEG or WebP, up to 2 MB. We resize it and remove any hidden information such as
          location data.
        </p>
        <Button type="submit" variant="outline" className="w-fit" loading={busy} disabled={busy}>
          {logo ? "Replace logo" : "Upload logo"}
        </Button>
        {outcome ? (
          <p
            role={outcome.kind === "error" ? "alert" : "status"}
            className={
              outcome.kind === "error"
                ? "rounded-md bg-danger-soft p-3 text-sm text-danger-soft-foreground"
                : "rounded-md bg-success-soft p-3 text-sm text-success-soft-foreground"
            }
          >
            {outcome.message}
          </p>
        ) : null}
      </form>

      {logo ? (
        <form action={removeAction} className="flex flex-col gap-2">
          <input type="hidden" name="organisationId" value={organisationId} />
          <SubmitButton variant="ghost" className="w-fit">
            Remove logo
          </SubmitButton>
          <FormAlert state={removeState} successMessage="Logo removed." />
        </form>
      ) : null}
    </div>
  );
}
