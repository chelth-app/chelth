"use client";

import { useActionState, useState } from "react";

import { FormAlert, fieldErrorsFor } from "@/components/forms/form-alert";
import { SubmitButton } from "@/components/forms/submit-button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

import {
  confirmDetailsAction,
  copyDocumentAction,
  draftCredentialAction,
} from "../../onboarding-actions";

const FIELDS =
  "grid gap-4 [&_input]:h-12 [&_input]:rounded-[10px] [&_select]:h-12 [&_select]:rounded-[10px]";
const SUBMIT = "h-12 w-full rounded-[8px] text-[15px] sm:w-fit";

/** Choose which name to keep, then confirm. Nothing changes until submitted. */
export function ConfirmDetailsForm({
  organisationId,
  applicationId,
  currentName,
  applicationName,
}: {
  organisationId: string;
  applicationId: string;
  currentName: string | null;
  applicationName: string;
}) {
  const [state, action] = useActionState(confirmDetailsAction, null);
  const same = (currentName ?? "").trim() === applicationName.trim();
  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <input type="hidden" name="organisationId" value={organisationId} />
      <input type="hidden" name="applicationId" value={applicationId} />
      {same ? (
        <input type="hidden" name="name" value="keep" />
      ) : (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-foreground">
            Which name should appear on your profile?
          </legend>
          <label className="flex min-h-11 items-start gap-3 rounded-[10px] border border-border bg-white p-3 text-sm">
            <input type="radio" name="name" value="keep" defaultChecked className="mt-0.5 size-4" />
            <span className="font-medium text-chelth-navy">
              Keep {currentName ? `“${currentName}”` : "my current name"}
              <small className="block text-sm font-normal text-slate-600">
                The name on your Chelth account now.
              </small>
            </span>
          </label>
          <label className="flex min-h-11 items-start gap-3 rounded-[10px] border border-border bg-white p-3 text-sm">
            <input type="radio" name="name" value="application" className="mt-0.5 size-4" />
            <span className="font-medium text-chelth-navy">
              Use “{applicationName}”
              <small className="block text-sm font-normal text-slate-600">
                The name you gave on your application.
              </small>
            </span>
          </label>
        </fieldset>
      )}
      <SubmitButton className={SUBMIT}>Confirm my details</SubmitButton>
      <FormAlert state={state} successMessage="Details confirmed." />
    </form>
  );
}

export type DraftJurisdictionOption = { code: string; name: string; level: string };
export type DraftTypeOption = {
  key: string;
  name: string;
  jurisdictionRule: string;
  requiresNumber: boolean;
  requiresIssueDate: boolean;
  requiresExpiryDate: boolean;
};

/**
 * Adds one declared credential as an unverified DRAFT in the worker's own
 * credentials. A declaration that names no credential type asks the worker
 * which one it is; the fields then follow that type. The normal evidence,
 * submission and agency review steps still apply.
 */
export function DraftCredentialForm({
  organisationId,
  applicationId,
  declaredIndex,
  agencyName,
  fixedTypeKey,
  types,
  jurisdictions,
  declaredExpiry,
  numberLabel,
}: {
  organisationId: string;
  applicationId: string;
  declaredIndex: number;
  agencyName: string;
  /** Set when the declaration already names a type. */
  fixedTypeKey: string | null;
  types: DraftTypeOption[];
  jurisdictions: DraftJurisdictionOption[];
  declaredExpiry: string | null;
  numberLabel: string;
}) {
  const [state, action] = useActionState(draftCredentialAction, null);
  const [typeKey, setTypeKey] = useState(fixedTypeKey ?? "");
  const type = types.find((candidate) => candidate.key === typeKey);
  const errors = (field: string) => fieldErrorsFor(state, field);
  const id = (field: string) => `declared-${declaredIndex}-${field}`;
  const rule = type?.jurisdictionRule ?? "none";
  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <FormAlert state={state} successMessage="Added to your credentials as a draft." />
      <input type="hidden" name="organisationId" value={organisationId} />
      <input type="hidden" name="applicationId" value={applicationId} />
      <input type="hidden" name="declaredIndex" value={declaredIndex} />
      <div className={FIELDS}>
        {fixedTypeKey ? null : (
          <FormField
            id={id("type")}
            label="Which credential is this?"
            required
            errors={errors("credentialTypeKey")}
          >
            <Select
              name="credentialTypeKey"
              value={typeKey}
              onChange={(event) => setTypeKey(event.target.value)}
            >
              <option value="" disabled>
                Choose a credential
              </option>
              {types.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.name}
                </option>
              ))}
            </Select>
          </FormField>
        )}
        {type && rule !== "none" ? (
          <FormField
            id={id("jurisdiction")}
            label={rule === "subdivision" ? "Issuing state / region" : "Issuing country"}
            required
            errors={errors("jurisdictionCode")}
          >
            <Select name="jurisdictionCode" defaultValue="">
              <option value="" disabled>
                Choose
              </option>
              {jurisdictions
                .filter((jurisdiction) => jurisdiction.level === rule)
                .map((jurisdiction) => (
                  <option key={jurisdiction.code} value={jurisdiction.code}>
                    {jurisdiction.name}
                  </option>
                ))}
            </Select>
          </FormField>
        ) : null}
        {type?.requiresNumber ? (
          <FormField
            id={id("number")}
            label={numberLabel}
            description="Visible only to you and agency credential reviewers."
            required
            errors={errors("credentialNumber")}
          >
            <Input name="credentialNumber" autoComplete="off" />
          </FormField>
        ) : null}
        {type ? (
          <>
            <FormField
              id={id("issued")}
              label="Issue date"
              required={type.requiresIssueDate}
              errors={errors("issueDate")}
            >
              <Input name="issueDate" type="date" className="min-w-0" />
            </FormField>
            <FormField
              id={id("expires")}
              label="Expiry date"
              required={type.requiresExpiryDate}
              description={
                declaredExpiry ? "From your application. Check it is still correct." : undefined
              }
              errors={errors("expiryDate")}
            >
              <Input
                name="expiryDate"
                type="date"
                className="min-w-0"
                defaultValue={declaredExpiry ?? undefined}
              />
            </FormField>
          </>
        ) : null}
      </div>
      <label className="flex items-start gap-3 rounded-[12px] border border-[rgba(18,107,103,0.14)] bg-[#f6fbfa] px-3.5 py-3 text-[14px] leading-5 text-slate-700">
        <input
          type="checkbox"
          name="shareWithAgency"
          defaultChecked
          className="mt-0.5 size-5 shrink-0 accent-[#00666c]"
        />
        <span>
          <span className="block font-semibold text-chelth-navy">Share with {agencyName}</span>
          So they can review it once you submit it.
        </span>
      </label>
      <SubmitButton variant="outline" className={SUBMIT} disabled={!type}>
        Add as a draft credential
      </SubmitButton>
    </form>
  );
}

/** Attach one of the worker's own clean application documents as new evidence. */
export function CopyDocumentForm({
  organisationId,
  applicationId,
  versionId,
  documents,
}: {
  organisationId: string;
  applicationId: string;
  versionId: string;
  documents: { id: string; label: string }[];
}) {
  const [state, action] = useActionState(copyDocumentAction, null);
  const fieldId = `copy-${versionId}`;
  return (
    <form action={action} className="flex flex-col gap-3" noValidate>
      <input type="hidden" name="organisationId" value={organisationId} />
      <input type="hidden" name="applicationId" value={applicationId} />
      <input type="hidden" name="versionId" value={versionId} />
      <div className={FIELDS}>
        <FormField
          id={fieldId}
          label="Document from your application"
          required
          errors={fieldErrorsFor(state, "documentId")}
        >
          <Select name="documentId" defaultValue="">
            <option value="" disabled>
              Choose a document
            </option>
            {documents.map((document) => (
              <option key={document.id} value={document.id}>
                {document.label}
              </option>
            ))}
          </Select>
        </FormField>
      </div>
      <SubmitButton variant="outline" className={SUBMIT}>
        Attach as evidence
      </SubmitButton>
      <FormAlert
        state={state}
        successMessage="Attached. It is checked again before you can submit it."
      />
    </form>
  );
}
