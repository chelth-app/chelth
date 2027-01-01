"use client";

import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  createContext,
  type ReactNode,
  useActionState,
  useContext,
  useMemo,
  useState,
} from "react";

import { FormAlert, fieldErrorsFor } from "@/components/forms/form-alert";
import { SubmitButton } from "@/components/forms/submit-button";
import { Button, buttonSizes, buttonVariants } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import type { PublishBlocker } from "@/lib/domain/recruitment";
import { cn } from "@/lib/utils/cn";

import { setJobStatusAction, setPublishedAction } from "../../actions";

/* -----------------------------------------------------------------------------
 * Unsaved opening details (P0-REC-UX2). The opening form reports edits that
 * are not saved yet, so publishing never silently publishes the previous
 * version and a setup link never silently discards typed details.
 * -------------------------------------------------------------------------- */
type OpeningEditor = { dirty: boolean; setDirty: (dirty: boolean) => void };

const OpeningEditorContext = createContext<OpeningEditor | null>(null);

export function OpeningEditorProvider({ children }: { children: ReactNode }) {
  const [dirty, setDirty] = useState(false);
  const value = useMemo(() => ({ dirty, setDirty }), [dirty]);
  return <OpeningEditorContext.Provider value={value}>{children}</OpeningEditorContext.Provider>;
}

export function useOpeningEditor(): OpeningEditor | null {
  return useContext(OpeningEditorContext);
}

const UNSAVED_NOTE =
  "You have changes to this opening that are not saved. Save the opening first, or they will be lost.";

function UnsavedNote() {
  return (
    <p
      role="status"
      className="rounded-md bg-warning-soft p-3 text-sm text-warning-soft-foreground"
    >
      {UNSAVED_NOTE}
    </p>
  );
}

const linkClass = cn(
  "inline-flex items-center rounded-md font-medium",
  buttonVariants.outline,
  buttonSizes.sm,
);

/* -----------------------------------------------------------------------------
 * Publish an opening: a readiness dialog when something is missing, otherwise
 * an explicit confirmation showing the link applicants will use.
 * -------------------------------------------------------------------------- */
export function PublishOpeningControl({
  organisationId,
  jobId,
  jobTitle,
  label,
  publicUrl,
  blockers,
  canManagePage,
  pageSetupHref,
  formHref,
}: {
  organisationId: string;
  jobId: string;
  jobTitle: string;
  label: string;
  publicUrl: string | null;
  blockers: readonly PublishBlocker[];
  /** Holds recruitment.publish (and is verified): can finish the page themselves. */
  canManagePage: boolean;
  pageSetupHref: Route;
  formHref: Route;
}) {
  const [open, setOpen] = useState(false);
  const editor = useOpeningEditor();
  const dirty = editor?.dirty ?? false;
  const [state, formAction] = useActionState(
    async (previous: Parameters<typeof setJobStatusAction>[0], formData: FormData) => {
      const result = await setJobStatusAction(previous, formData);
      if (result?.ok) setOpen(false);
      return result;
    },
    null,
  );

  const blocked = blockers.length > 0;
  const needsPage =
    blockers.includes("page_not_configured") || blockers.includes("page_not_published");

  return (
    <>
      <Button variant="primary" size="sm" onClick={() => setOpen(true)}>
        {label}
      </Button>
      {blocked ? (
        <Dialog
          open={open}
          onOpenChange={setOpen}
          title="Finish setup before publishing"
          description={`Applicants cannot open the link for “${jobTitle}” yet. The opening stays as it is until you publish it.`}
          footer={
            <Button variant="outline" size="sm" onClick={() => setOpen(false)}>
              Keep as draft
            </Button>
          }
        >
          <div className="flex flex-col gap-3 text-sm text-slate-700">
            {dirty ? <UnsavedNote /> : null}
            <ul className="flex flex-col gap-3" aria-label="Still to do">
              {needsPage ? (
                <li className="flex flex-col gap-2 rounded-md border border-[rgba(18,107,103,0.14)] bg-white p-3">
                  <span>
                    {blockers.includes("page_not_configured")
                      ? "Your application page needs an applicant privacy notice, and then it needs to be published."
                      : "Your application page is not published. Applicants cannot open any opening until it is."}
                  </span>
                  {canManagePage ? (
                    <Link href={pageSetupHref} className={cn(linkClass, "self-start")}>
                      Go to application page setup
                    </Link>
                  ) : (
                    <span className="text-slate-600">
                      Ask an agency administrator to publish the application page.
                    </span>
                  )}
                </li>
              ) : null}
              {blockers.includes("form_not_ready") ? (
                <li className="flex flex-col gap-2 rounded-md border border-[rgba(18,107,103,0.14)] bg-white p-3">
                  <span>Your application form is not ready. Save the application form first.</span>
                  <Link href={formHref} className={cn(linkClass, "self-start")}>
                    Go to application form
                  </Link>
                </li>
              ) : null}
              {blockers.includes("closing_date_passed") ? (
                <li className="rounded-md border border-[rgba(18,107,103,0.14)] bg-white p-3">
                  The closing date has passed. Change it in Opening details and save the opening.
                </li>
              ) : null}
            </ul>
            {needsPage && canManagePage ? (
              <p className="text-slate-600">
                After publishing the page, you can come straight back to this opening.
              </p>
            ) : null}
          </div>
        </Dialog>
      ) : (
        <Dialog
          open={open}
          onOpenChange={setOpen}
          title="Publish this opening?"
          description="Applicants can apply as soon as it is published, using this link:"
          footer={
            <>
              <Button variant="outline" size="sm" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <form action={formAction}>
                <input type="hidden" name="organisationId" value={organisationId} />
                <input type="hidden" name="jobId" value={jobId} />
                <input type="hidden" name="status" value="published" />
                <input type="hidden" name="confirmPublish" value="true" />
                <SubmitButton variant="primary" size="sm" disabled={dirty}>
                  Publish opening
                </SubmitButton>
              </form>
            </>
          }
        >
          <div className="flex flex-col gap-3 text-sm">
            {publicUrl ? (
              <p className="rounded-md border border-[rgba(18,107,103,0.14)] bg-white px-3 py-2 font-medium break-all text-chelth-navy">
                {publicUrl}
              </p>
            ) : null}
            {dirty ? <UnsavedNote /> : null}
            <FormAlert state={state} className="p-2 text-xs" />
          </div>
        </Dialog>
      )}
    </>
  );
}

/* -----------------------------------------------------------------------------
 * Unpublish the application page: says how many openings stop accepting
 * applications, and sends that number so the server can refuse a stale one.
 * -------------------------------------------------------------------------- */
export function UnpublishPageControl({
  organisationId,
  affected,
}: {
  organisationId: string;
  affected: number;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [state, formAction] = useActionState(
    async (previous: Parameters<typeof setPublishedAction>[0], formData: FormData) => {
      const result = await setPublishedAction(previous, formData);
      if (result?.ok) setOpen(false);
      // The openings changed since the dialog opened: fetch the new number.
      else if (fieldErrorsFor(result, "confirmAffected")) router.refresh();
      return result;
    },
    null,
  );
  const stale = fieldErrorsFor(state, "confirmAffected");

  return (
    <>
      <Button variant="outline" size="sm" className="self-start" onClick={() => setOpen(true)}>
        Unpublish page
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Unpublish your application page?"
        description={
          affected > 0
            ? `Applicants will no longer be able to open your page or apply. ${affected} ${affected === 1 ? "opening that is" : "openings that are"} accepting applications will be paused.`
            : "Applicants will no longer be able to open your page or send a general application."
        }
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <form action={formAction}>
              <input type="hidden" name="organisationId" value={organisationId} />
              <input type="hidden" name="published" value="false" />
              <input type="hidden" name="confirmAffected" value={String(affected)} />
              <SubmitButton variant="danger" size="sm">
                {affected > 0
                  ? `Unpublish and pause ${affected} ${affected === 1 ? "opening" : "openings"}`
                  : "Unpublish page"}
              </SubmitButton>
            </form>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-sm text-slate-700">
          <p>
            Openings, their links and existing applications are kept. Openings start accepting
            applications again when you republish the page, unless they have closed.
          </p>
          {stale ? (
            <p
              role="alert"
              className="rounded-md bg-warning-soft p-3 text-sm text-warning-soft-foreground"
            >
              {stale[0]}
            </p>
          ) : (
            <FormAlert state={state} className="p-2 text-xs" />
          )}
        </div>
      </Dialog>
    </>
  );
}
