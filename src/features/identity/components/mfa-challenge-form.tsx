"use client";

import { useActionState } from "react";

import { FormAlert, fieldErrorsFor } from "@/components/forms/form-alert";
import { SubmitButton } from "@/components/forms/submit-button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

import { verifyMfaChallengeAction } from "../actions";

export type ChallengeFactor = { id: string; label: string };

export function MfaChallengeForm({
  next,
  factors = [],
}: {
  next: string;
  /** Newest first. A choice is shown only when there is more than one. */
  factors?: ChallengeFactor[];
}) {
  const [state, formAction] = useActionState(verifyMfaChallengeAction, null);
  return (
    <form action={formAction} className="flex max-w-sm flex-col gap-4" noValidate>
      <FormAlert state={state} />
      <input type="hidden" name="next" value={next} />
      {factors.length > 1 ? (
        <FormField id="factorId" label="Authenticator app">
          <Select name="factorId" defaultValue={factors[0]?.id}>
            {factors.map((factor) => (
              <option key={factor.id} value={factor.id}>
                {factor.label}
              </option>
            ))}
          </Select>
        </FormField>
      ) : null}
      <FormField
        id="code"
        label="Authentication code"
        required
        errors={fieldErrorsFor(state, "code")}
      >
        <Input name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} />
      </FormField>
      <SubmitButton className="w-fit">Verify</SubmitButton>
    </form>
  );
}
