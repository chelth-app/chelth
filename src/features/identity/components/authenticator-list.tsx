"use client";

import { useActionState } from "react";

import { FormAlert } from "@/components/forms/form-alert";
import { SubmitButton } from "@/components/forms/submit-button";

import { removeAuthenticatorAction, signOutOtherSessionsAction } from "../mfa-actions";

export type AuthenticatorListItem = { id: string; label: string; addedOn: string };

/**
 * P0-SEC2: the account's verified authenticators. "Remove" appears only when
 * there is more than one (for example after an interrupted replacement): the
 * last authenticator can only be replaced, never removed.
 */
export function AuthenticatorList({ factors }: { factors: AuthenticatorListItem[] }) {
  return (
    <ul className="flex flex-col divide-y divide-[rgba(13,47,66,0.08)] rounded-[10px] border border-[rgba(13,47,66,0.1)]">
      {factors.map((factor, index) => (
        <li
          key={factor.id}
          className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex flex-col">
            <span className="text-sm font-semibold text-chelth-navy">{factor.label}</span>
            <span className="text-xs text-slate-600">
              Added {factor.addedOn}
              {factors.length > 1 && index === 0 ? " · newest" : ""}
            </span>
          </div>
          {factors.length > 1 ? <RemoveAuthenticator factorId={factor.id} /> : null}
        </li>
      ))}
    </ul>
  );
}

function RemoveAuthenticator({ factorId }: { factorId: string }) {
  const [state, action] = useActionState(removeAuthenticatorAction, null);
  return (
    <form action={action} className="flex flex-col gap-2 sm:items-end">
      <FormAlert state={state} />
      <input type="hidden" name="factorId" value={factorId} />
      <SubmitButton variant="outline" size="sm" className="w-fit">
        Remove
      </SubmitButton>
    </form>
  );
}

export function SignOutOtherSessions() {
  const [state, action] = useActionState(signOutOtherSessionsAction, null);
  return (
    <form action={action} className="flex flex-col gap-3">
      <FormAlert state={state} />
      <SubmitButton variant="outline" className="w-fit">
        Sign out other devices
      </SubmitButton>
    </form>
  );
}
