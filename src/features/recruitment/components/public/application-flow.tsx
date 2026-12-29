"use client";

import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  CARE_SETTING_LABELS,
  CARE_SETTINGS,
  EMPLOYMENT_TYPE_LABELS,
  EMPLOYMENT_TYPES,
  type FormDefinition,
  type FormQuestion,
  type RecruitmentDocumentCategory,
  type RecruitmentTerms,
  SHIFT_PREFERENCE_LABELS,
  SHIFT_TIMES,
  WEEKDAY_LABELS,
  WEEKDAYS,
} from "@/lib/domain/recruitment";
import type { ActionResult } from "@/lib/errors";

import {
  loadIntakeStateAction,
  resendCodeAction,
  saveSectionAction,
  startApplicationAction,
  submitApplicationAction,
  verifyCodeAction,
} from "../../intake-actions";
import { type Draft, type IntakeSection, type IntakeState, problemLabel } from "../../public-types";
import { DocumentStep } from "./document-step";
import { cleanEntries, type Entry, EntryList, toEntries } from "./entry-list";

type Props = {
  slug: string;
  jobSlug?: string;
  agencyName: string;
  jobTitle: string | null;
  form: FormDefinition;
  privacyNotice: string | null;
  privacyNoticeVersion: number;
  consentVersion: number;
  disciplines: { key: string; name: string }[];
  terms: RecruitmentTerms;
  defaultCountry: string;
  initialState: IntakeState;
  signedStart: string;
};

const COUNTRIES = [
  "US",
  "GB",
  "IE",
  "CA",
  "AU",
  "NZ",
  "IN",
  "PH",
  "NG",
  "ZA",
  "KE",
  "GH",
  "ZW",
  "JM",
];

function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

function fieldError(result: ActionResult<unknown> | null, field: string): string | undefined {
  if (!result || result.ok) return undefined;
  return result.error.fieldErrors?.[field]?.[0];
}

function Field({
  id,
  label,
  required,
  hint,
  error,
  children,
  wide,
}: {
  id: string;
  label: string;
  required?: boolean;
  hint?: string;
  error?: string | undefined;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className={wide ? "flex flex-col gap-1.5 sm:col-span-2" : "flex flex-col gap-1.5"}>
      <label htmlFor={id} className="text-sm font-medium text-foreground">
        {label}
        {required ? <span className="text-danger"> *</span> : null}
      </label>
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-slate-600">
          {hint}
        </p>
      ) : null}
      {children}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function CheckboxGroup<T extends string>({
  legend,
  options,
  labels,
  value,
  onChange,
  required = false,
  error,
}: {
  legend: string;
  options: readonly T[];
  labels: Record<T, string>;
  value: string[];
  onChange: (value: string[]) => void;
  required?: boolean;
  error?: string | null;
}) {
  const errorId = useId();
  return (
    <fieldset
      className="flex flex-col gap-2 sm:col-span-2"
      aria-describedby={error ? errorId : undefined}
      aria-invalid={error ? true : undefined}
    >
      <legend className="mb-1 text-sm font-medium text-foreground">
        {legend}
        {required ? <span className="text-danger"> *</span> : null}
      </legend>
      {error ? (
        <p id={errorId} role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {options.map((option) => {
          const checked = value.includes(option);
          return (
            <label
              key={option}
              className="flex min-h-11 items-center gap-2 rounded-md border border-input-border bg-white px-3 text-sm has-[:checked]:border-chelth-teal-dark has-[:checked]:bg-[#eef7f4]"
            >
              <input
                type="checkbox"
                className="size-4"
                checked={checked}
                onChange={(event) =>
                  onChange(
                    event.target.checked
                      ? [...value, option]
                      : value.filter((item) => item !== option),
                  )
                }
              />
              {labels[option]}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function ErrorBanner({ result }: { result: ActionResult<unknown> | null }) {
  if (!result || result.ok) return null;
  return (
    <p role="alert" className="rounded-md bg-danger-soft p-3 text-sm text-danger-soft-foreground">
      {result.error.message}
    </p>
  );
}

type StepKey =
  "personal" | "professional" | "history" | "availability" | "documents" | "questions" | "review";

const STEP_TITLES: Record<StepKey, string> = {
  personal: "About you",
  professional: "Experience",
  history: "Background",
  availability: "Availability",
  documents: "Documents",
  questions: "Questions",
  review: "Review and submit",
};

/**
 * A stage or step heading. After the applicant moves on (`focus` is true),
 * focus goes to the new heading so screen-reader and keyboard users land at
 * the start of the new content; never on the first page load.
 */
function StageHeading({
  id,
  focus,
  focusKey,
  children,
}: {
  id: string;
  focus: boolean;
  focusKey?: string | number;
  children: ReactNode;
}) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) ref.current?.focus();
  }, [focus, focusKey]);
  return (
    <h2
      id={id}
      ref={ref}
      tabIndex={-1}
      className="font-display text-2xl font-semibold text-chelth-navy outline-none"
    >
      {children}
    </h2>
  );
}

export function ApplicationFlow(props: Props) {
  const [state, setStateRaw] = useState<IntakeState>(props.initialState);
  const [moved, setMoved] = useState(false);
  const [submittedName, setSubmittedName] = useState<string | null>(null);
  const setState = (next: IntakeState) => {
    setMoved(true);
    setStateRaw(next);
  };

  const where = { slug: props.slug, ...(props.jobSlug ? { jobSlug: props.jobSlug } : {}) };

  async function refresh() {
    const next = await loadIntakeStateAction(where);
    if (next.ok) setStateRaw(next.data);
  }

  return (
    <div className="flex flex-col gap-5">
      {state.stage === "start" ? <StartStage {...props} moved={moved} onDone={setState} /> : null}
      {state.stage === "verify" ? (
        <VerifyStage
          {...props}
          moved={moved}
          maskedEmail={state.maskedEmail}
          devCode={state.devCode}
          onDone={setState}
          onRestart={() => setState({ stage: "start" })}
        />
      ) : null}
      {state.stage === "form" ? (
        <FormStage
          {...props}
          moved={moved}
          draft={state.draft}
          refresh={refresh}
          onSubmitted={(reference, firstName) => {
            // Only the name the applicant just entered, kept in memory: a
            // reloaded confirmation shows the reference alone.
            setSubmittedName(firstName);
            setState({ stage: "submitted", reference });
          }}
        />
      ) : null}
      {state.stage === "submitted" ? (
        <SubmittedStage
          {...props}
          moved={moved}
          reference={state.reference}
          firstName={submittedName}
        />
      ) : null}
    </div>
  );
}

// -----------------------------------------------------------------------------
// Submitted
// -----------------------------------------------------------------------------
function SubmittedStage(
  props: Props & { moved: boolean; reference: string | null; firstName: string | null },
) {
  return (
    <section aria-labelledby="apply-done" className="flex flex-col gap-5">
      <div className="flex flex-col gap-3">
        <span
          aria-hidden="true"
          className="inline-flex size-12 items-center justify-center rounded-full bg-success-soft text-success-indicator"
        >
          <svg
            viewBox="0 0 24 24"
            className="size-6"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="m5 12.5 4.5 4.5L19 7.5" />
          </svg>
        </span>
        <StageHeading id="apply-done" focus={props.moved}>
          Application submitted
        </StageHeading>
        <p className="text-base text-slate-700">
          Thank you{props.firstName ? `, ${props.firstName}` : ""}. {props.agencyName} has received
          your application{props.jobTitle ? ` for ${props.jobTitle}` : ""}.
        </p>
      </div>
      {props.reference ? (
        <div className="flex flex-col gap-2 rounded-lg border border-[rgba(18,107,103,0.16)] bg-[#f7f9f8] p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-0.5">
            <span className="text-sm text-slate-600">Your application reference</span>
            <strong className="font-mono text-xl font-semibold tracking-wide break-all text-chelth-navy">
              {props.reference}
            </strong>
          </div>
          <CopyButton
            value={props.reference}
            label="Copy reference"
            copiedLabel="Reference copied"
          />
        </div>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <h3 className="font-display text-base font-semibold text-chelth-navy">What happens next</h3>
        <p className="text-base text-slate-700">
          The recruitment team will review your application and contact you if they need more
          information. Please keep your application reference for any future correspondence.
        </p>
      </div>
      {props.form.confirmation ? (
        <p className="text-base whitespace-pre-line text-slate-700">{props.form.confirmation}</p>
      ) : null}
      <a
        href={`/apply/${props.slug}`}
        className="w-fit text-base font-medium text-[var(--agency-accent,#00666c)] underline underline-offset-4"
      >
        View all opportunities at {props.agencyName}
      </a>
    </section>
  );
}

// -----------------------------------------------------------------------------
// Start
// -----------------------------------------------------------------------------
function StartStage(
  props: Props & {
    moved: boolean;
    onDone: (state: IntakeState) => void;
  },
) {
  const id = useId();
  const [result, setResult] = useState<ActionResult<IntakeState> | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setPending(true);
    const next = await startApplicationAction({
      slug: props.slug,
      ...(props.jobSlug ? { jobSlug: props.jobSlug } : {}),
      email: String(data.get("email") ?? ""),
      firstName: String(data.get("firstName") ?? ""),
      lastName: String(data.get("lastName") ?? ""),
      website: String(data.get("website") ?? ""),
      startedAt: props.signedStart,
    });
    setPending(false);
    setResult(next);
    if (next.ok) props.onDone(next.data);
  }

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-4">
      <StageHeading id={`${id}-title`} focus={props.moved}>
        {props.jobTitle ? `Apply for ${props.jobTitle}` : "Start your application"}
      </StageHeading>
      <p className="text-base text-slate-700">
        Start with your name and email. We will email you a 6-digit code to confirm it, then you can
        complete your application. Your answers are saved each time you continue to the next step.
      </p>
      <form onSubmit={onSubmit} className="grid gap-4 sm:grid-cols-2" noValidate>
        <Field
          id={`${id}-first`}
          label="First name"
          required
          error={fieldError(result, "firstName")}
        >
          <Input
            id={`${id}-first`}
            name="firstName"
            autoComplete="given-name"
            required
            maxLength={80}
          />
        </Field>
        <Field id={`${id}-last`} label="Last name" required error={fieldError(result, "lastName")}>
          <Input
            id={`${id}-last`}
            name="lastName"
            autoComplete="family-name"
            required
            maxLength={80}
          />
        </Field>
        <Field id={`${id}-email`} label="Email" required wide error={fieldError(result, "email")}>
          <Input
            id={`${id}-email`}
            name="email"
            type="email"
            autoComplete="email"
            required
            maxLength={320}
          />
        </Field>
        {/* Honeypot: hidden from people and assistive technology. */}
        <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
          <label htmlFor={`${id}-website`}>Website</label>
          <input id={`${id}-website`} name="website" type="text" tabIndex={-1} autoComplete="off" />
        </div>
        {props.privacyNotice ? (
          <details className="rounded-lg border border-[rgba(18,107,103,0.14)] bg-white p-3 text-sm sm:col-span-2">
            <summary className="min-h-11 cursor-pointer content-center font-medium text-chelth-navy">
              How {props.agencyName} uses your information
            </summary>
            <p className="mt-2 whitespace-pre-line text-slate-700">{props.privacyNotice}</p>
          </details>
        ) : null}
        <div className="flex flex-col gap-3 sm:col-span-2">
          <ErrorBanner result={result && !result.ok && !result.error.fieldErrors ? result : null} />
          <div>
            <Button type="submit" loading={pending}>
              Continue
            </Button>
          </div>
        </div>
      </form>
    </section>
  );
}

// -----------------------------------------------------------------------------
// Verify
// -----------------------------------------------------------------------------
function VerifyStage(
  props: Props & {
    moved: boolean;
    maskedEmail: string | null;
    devCode: string | undefined;
    onDone: (state: IntakeState) => void;
    onRestart: () => void;
  },
) {
  const id = useId();
  const [result, setResult] = useState<ActionResult<IntakeState> | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [devCode, setDevCode] = useState(props.devCode);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setPending(true);
    const next = await verifyCodeAction({
      slug: props.slug,
      ...(props.jobSlug ? { jobSlug: props.jobSlug } : {}),
      code: String(data.get("code") ?? ""),
    });
    setPending(false);
    setResult(next);
    if (next.ok) props.onDone(next.data);
  }

  async function resend() {
    const sent = await resendCodeAction({
      slug: props.slug,
      ...(props.jobSlug ? { jobSlug: props.jobSlug } : {}),
    });
    if (sent.ok) {
      setDevCode(sent.data.devCode);
      setNotice("If a code can be sent, a new one is on its way. Codes expire after 15 minutes.");
    } else {
      setNotice("Your session expired. Start again with your name and email.");
    }
  }

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-4">
      <StageHeading id={`${id}-title`} focus={props.moved}>
        Check your email
      </StageHeading>
      <p className="text-base text-slate-700">
        We sent a 6-digit code
        {props.maskedEmail ? (
          <>
            {" "}
            to <strong className="font-semibold">{props.maskedEmail}</strong>
          </>
        ) : null}
        . Enter it below to continue your application.
      </p>
      {devCode ? (
        <p
          role="status"
          data-testid="dev-verification-code"
          className="rounded-md bg-warning-soft p-3 text-sm text-warning-soft-foreground"
        >
          Email delivery is turned off in this environment. Your code is{" "}
          <strong className="font-semibold">{devCode}</strong>.
        </p>
      ) : null}
      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
        <Field
          id={`${id}-code`}
          label="Verification code"
          required
          error={fieldError(result, "code")}
        >
          <Input
            id={`${id}-code`}
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            className="max-w-48 tracking-[0.3em]"
          />
        </Field>
        <ErrorBanner result={result && !result.ok && !result.error.fieldErrors ? result : null} />
        <div className="flex flex-wrap gap-3">
          <Button type="submit" loading={pending}>
            Verify email
          </Button>
          <Button variant="outline" onClick={() => void resend()}>
            Send a new code
          </Button>
          <Button variant="ghost" onClick={props.onRestart}>
            Use a different email
          </Button>
        </div>
        {notice ? (
          <p role="status" className="text-sm text-slate-600">
            {notice}
          </p>
        ) : null}
      </form>
    </section>
  );
}

// -----------------------------------------------------------------------------
// Form steps
// -----------------------------------------------------------------------------
function FormStage(
  props: Props & {
    moved: boolean;
    draft: Draft;
    refresh: () => Promise<void>;
    onSubmitted: (reference: string, firstName: string | null) => void;
  },
) {
  const { draft } = props;
  const form = draft.form;
  const sections = form.sections;

  const steps = useMemo<StepKey[]>(() => {
    const list: StepKey[] = ["personal", "professional"];
    if (
      sections.education !== "off" ||
      sections.employment !== "off" ||
      sections.credentials !== "off"
    ) {
      list.push("history");
    }
    if (sections.availability !== "off" || sections.references !== "off") list.push("availability");
    list.push("documents");
    if (form.questions.length > 0) list.push("questions");
    list.push("review");
    return list;
  }, [form.questions.length, sections]);

  const [index, setIndexRaw] = useState(0);
  const step = steps[Math.min(index, steps.length - 1)] ?? "personal";
  const [result, setResult] = useState<ActionResult<unknown> | null>(null);
  const [pending, setPending] = useState(false);
  const [stepped, setStepped] = useState(false);
  // Unsaved edits on the current step: leaving through the step list or Back
  // asks once before discarding them (nothing is saved until "Save and continue").
  const [dirty, setDirty] = useState(false);
  const [leaveTarget, setLeaveTarget] = useState<number | null>(null);
  const [savedStep, setSavedStep] = useState<StepKey | null>(null);
  const [showSteps, setShowSteps] = useState(false);
  const titleId = useId();
  const setIndex = (next: number | ((current: number) => number)) => {
    setStepped(true);
    setResult(null);
    setDirty(false);
    setLeaveTarget(null);
    setIndexRaw(next);
  };
  // Uploads (documents) are stored as soon as they finish, and the review
  // step holds no answers, so neither can lose work.
  const markDirty = () => {
    if (step !== "documents" && step !== "review") setDirty(true);
  };
  const goTo = (target: number) => {
    if (target === index) return;
    if (dirty && leaveTarget !== target) {
      setLeaveTarget(target);
      return;
    }
    setSavedStep(null);
    setShowSteps(false);
    setIndex(target);
  };

  const where = { slug: props.slug, ...(props.jobSlug ? { jobSlug: props.jobSlug } : {}) };

  async function save(section: IntakeSection, data: Record<string, unknown>) {
    setPending(true);
    const saved = await saveSectionAction({ ...where, section, data });
    setPending(false);
    setResult(saved);
    if (saved.ok) {
      // Only after the server confirmed the save.
      setSavedStep(step);
      await props.refresh();
      setIndex((current) => Math.min(current + 1, steps.length - 1));
    }
  }

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-5">
      <nav aria-label="Application steps" className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-medium text-slate-700">
            Step {index + 1} of {steps.length}
          </p>
          <button
            type="button"
            className="min-h-11 text-sm font-medium text-[var(--agency-accent,#00666c)] underline underline-offset-4 sm:hidden"
            aria-expanded={showSteps}
            onClick={() => setShowSteps((open) => !open)}
          >
            {showSteps ? "Hide all steps" : "Show all steps"}
          </button>
        </div>
        {/* Position in the journey (step order only, never a completion score). */}
        <div aria-hidden="true" className="flex gap-1">
          {steps.map((key, i) => (
            <span
              key={key}
              className={
                i <= index
                  ? "h-1.5 flex-1 rounded-full bg-[var(--agency-accent,#00666c)]"
                  : "h-1.5 flex-1 rounded-full bg-[#e3ebe9]"
              }
            />
          ))}
        </div>
        <ol
          className={
            showSteps
              ? "flex flex-col gap-1.5 sm:flex-row sm:flex-wrap"
              : "hidden gap-1.5 sm:flex sm:flex-wrap"
          }
        >
          {steps.map((key, i) => (
            <li key={key}>
              <button
                type="button"
                onClick={() => goTo(i)}
                aria-current={i === index ? "step" : undefined}
                className={
                  i === index
                    ? "min-h-11 w-full rounded-md bg-[var(--agency-accent,#00666c)] px-3 text-left text-sm font-semibold text-white sm:w-auto"
                    : "min-h-11 w-full rounded-md border border-input-border bg-white px-3 text-left text-sm text-slate-700 hover:bg-surface-muted sm:w-auto"
                }
              >
                <span className="sr-only">Step {i + 1}: </span>
                {STEP_TITLES[key]}
              </button>
            </li>
          ))}
        </ol>
      </nav>
      {leaveTarget !== null ? (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-md bg-warning-soft p-3 text-sm text-warning-soft-foreground"
        >
          <p>
            You have changes on this step that are not saved yet. Use “Save and continue” to keep
            them.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setLeaveTarget(null)}>
              Stay on this step
            </Button>
            <Button size="sm" variant="ghost" onClick={() => goTo(leaveTarget)}>
              Leave without saving
            </Button>
          </div>
        </div>
      ) : null}
      <p
        role="status"
        className={
          savedStep
            ? "rounded-md bg-success-soft px-3 py-2 text-sm text-success-soft-foreground"
            : "sr-only"
        }
      >
        {savedStep ? `${STEP_TITLES[savedStep]} saved.` : ""}
      </p>
      <StageHeading id={titleId} focus={props.moved || stepped} focusKey={index}>
        {STEP_TITLES[step]}
      </StageHeading>
      {index === 0 && form.intro ? (
        <p className="text-base whitespace-pre-line text-slate-700">{form.intro}</p>
      ) : null}

      {/* Any edit inside the step marks it unsaved until the next successful save.
          onChange only (React fires it for typing too): a native "input" listener
          re-rendered before a select's "change" and undid the selection. */}
      <div className="contents" onChange={markDirty}>
        {step === "personal" ? (
          <PersonalStep
            {...props}
            pending={pending}
            result={result}
            onSave={(data) => save("personal", data)}
          />
        ) : null}
        {step === "professional" ? (
          <ProfessionalStep
            {...props}
            pending={pending}
            result={result}
            onSave={(data) => save("professional", data)}
          />
        ) : null}
        {step === "history" ? (
          <HistoryStep
            {...props}
            pending={pending}
            result={result}
            onSave={(data) => save("history", data)}
          />
        ) : null}
        {step === "availability" ? (
          <AvailabilityStep
            {...props}
            pending={pending}
            result={result}
            onSave={(data) => save("availability", data)}
          />
        ) : null}
        {step === "documents" ? (
          <div className="flex flex-col gap-5">
            <DocumentStep
              slug={props.slug}
              {...(props.jobSlug ? { jobSlug: props.jobSlug } : {})}
              terms={props.terms}
              documents={draft.documents}
              onChanged={props.refresh}
              categories={
                [
                  { category: "resume", required: sections.resume === "required" },
                  ...(sections.cover_letter !== "off"
                    ? [{ category: "cover_letter", required: sections.cover_letter === "required" }]
                    : []),
                  { category: "qualification", required: false },
                  { category: "certification", required: false },
                ] as { category: RecruitmentDocumentCategory; required: boolean }[]
              }
            />
            <div>
              <Button
                onClick={() => setIndex((current) => Math.min(current + 1, steps.length - 1))}
              >
                Continue
              </Button>
            </div>
          </div>
        ) : null}
        {step === "questions" ? (
          <QuestionsStep
            {...props}
            pending={pending}
            result={result}
            onSave={(data) => save("questions", data)}
          />
        ) : null}
        {step === "review" ? (
          <ReviewStep {...props} goTo={(key) => setIndex(Math.max(0, steps.indexOf(key)))} />
        ) : null}
      </div>
      {index > 0 ? (
        <div>
          <Button variant="ghost" size="sm" onClick={() => goTo(index - 1)}>
            ← Back to {STEP_TITLES[steps[index - 1] ?? "personal"]}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

type StepProps = Props & {
  draft: Draft;
  pending: boolean;
  result: ActionResult<unknown> | null;
  onSave: (data: Record<string, unknown>) => void;
};

function StepActions({
  pending,
  result,
}: {
  pending: boolean;
  result: ActionResult<unknown> | null;
}) {
  return (
    <div className="flex flex-col gap-3 sm:col-span-2">
      <ErrorBanner result={result} />
      <div>
        <Button type="submit" loading={pending}>
          Save and continue
        </Button>
      </div>
    </div>
  );
}

function text(data: FormData, name: string): string {
  return String(data.get(name) ?? "").trim();
}

function PersonalStep(props: StepProps) {
  const id = useId();
  const { draft, terms } = props;
  const fields = draft.form.fields;
  return (
    <form
      className="grid gap-4 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        props.onSave({
          first_name: text(data, "first_name"),
          last_name: text(data, "last_name"),
          ...(fields.preferred_name !== "off"
            ? { preferred_name: text(data, "preferred_name") }
            : {}),
          phone: text(data, "phone"),
          city: text(data, "city"),
          ...(fields.region !== "off" ? { region: text(data, "region") } : {}),
          ...(fields.postal_code !== "off" ? { postal_code: text(data, "postal_code") } : {}),
          country: text(data, "country"),
        });
      }}
    >
      <Field id={`${id}-first`} label="First name" required>
        <Input
          id={`${id}-first`}
          name="first_name"
          defaultValue={draft.first_name}
          autoComplete="given-name"
          required
          maxLength={80}
        />
      </Field>
      <Field id={`${id}-last`} label="Last name" required>
        <Input
          id={`${id}-last`}
          name="last_name"
          defaultValue={draft.last_name}
          autoComplete="family-name"
          required
          maxLength={80}
        />
      </Field>
      {fields.preferred_name !== "off" ? (
        <Field
          id={`${id}-preferred`}
          label="Preferred name"
          hint="Optional: the name you would like us to use."
        >
          <Input
            id={`${id}-preferred`}
            name="preferred_name"
            defaultValue={draft.preferred_name ?? ""}
            autoComplete="nickname"
            maxLength={80}
          />
        </Field>
      ) : null}
      <Field
        id={`${id}-phone`}
        label="Phone number"
        required={fields.phone === "required"}
        hint={`For example ${terms.phoneExample}`}
      >
        <Input
          id={`${id}-phone`}
          name="phone"
          type="tel"
          defaultValue={draft.phone ?? ""}
          autoComplete="tel"
          required={fields.phone === "required"}
          maxLength={30}
        />
      </Field>
      <Field id={`${id}-city`} label="City or town" required>
        <Input
          id={`${id}-city`}
          name="city"
          defaultValue={draft.city ?? ""}
          autoComplete="address-level2"
          required
          maxLength={80}
        />
      </Field>
      {fields.region !== "off" ? (
        <Field id={`${id}-region`} label={terms.region} required={fields.region === "required"}>
          <Input
            id={`${id}-region`}
            name="region"
            defaultValue={draft.region ?? ""}
            autoComplete="address-level1"
            required={fields.region === "required"}
            maxLength={80}
          />
        </Field>
      ) : null}
      {fields.postal_code !== "off" ? (
        <Field
          id={`${id}-postal`}
          label={terms.postalCode}
          required={fields.postal_code === "required"}
          hint={`For example ${terms.postalCodeExample}`}
        >
          <Input
            id={`${id}-postal`}
            name="postal_code"
            defaultValue={draft.postal_code ?? ""}
            autoComplete="postal-code"
            required={fields.postal_code === "required"}
            maxLength={12}
          />
        </Field>
      ) : null}
      <Field id={`${id}-country`} label="Country" required>
        <Select
          id={`${id}-country`}
          name="country"
          defaultValue={draft.country ?? props.defaultCountry}
          autoComplete="country"
          required
        >
          {COUNTRIES.map((code) => (
            <option key={code} value={code}>
              {countryName(code)}
            </option>
          ))}
        </Select>
      </Field>
      <p className="text-sm text-slate-600 sm:col-span-2">Email: {draft.email}</p>
      <StepActions pending={props.pending} result={props.result} />
    </form>
  );
}

function ProfessionalStep(props: StepProps) {
  const id = useId();
  const { draft } = props;
  const [role, setRole] = useState(draft.discipline_key ?? (draft.other_role ? "other" : ""));
  const [careSettings, setCareSettings] = useState<string[]>(draft.care_settings);
  return (
    <form
      className="grid gap-4 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const years = text(data, "years_experience");
        props.onSave({
          ...(role && role !== "other" ? { discipline_key: role } : {}),
          ...(role === "other" ? { other_role: text(data, "other_role") } : {}),
          ...(years ? { years_experience: Number(years) } : {}),
          specialties: text(data, "specialties")
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean)
            .slice(0, 20),
          care_settings: careSettings,
          ...(draft.form.fields.summary !== "off"
            ? { professional_summary: text(data, "professional_summary") }
            : {}),
        });
      }}
    >
      <Field id={`${id}-role`} label="Professional role" required>
        <Select
          id={`${id}-role`}
          value={role}
          onChange={(event) => setRole(event.target.value)}
          required
        >
          <option value="">Choose a role</option>
          {props.disciplines.map((discipline) => (
            <option key={discipline.key} value={discipline.key}>
              {discipline.name}
            </option>
          ))}
          <option value="other">Other</option>
        </Select>
      </Field>
      {role === "other" ? (
        <Field id={`${id}-other`} label="Your role" required>
          <Input
            id={`${id}-other`}
            name="other_role"
            defaultValue={draft.other_role ?? ""}
            required
            maxLength={80}
          />
        </Field>
      ) : null}
      <Field id={`${id}-years`} label="Years of experience" required>
        <Input
          id={`${id}-years`}
          name="years_experience"
          type="number"
          min={0}
          max={60}
          inputMode="numeric"
          defaultValue={draft.years_experience ?? ""}
          required
        />
      </Field>
      <Field
        id={`${id}-specialties`}
        label="Specialties"
        hint="Separate with commas, for example ICU, Med-surg."
        wide
      >
        <Input
          id={`${id}-specialties`}
          name="specialties"
          defaultValue={draft.specialties.join(", ")}
          maxLength={600}
        />
      </Field>
      <CheckboxGroup
        legend="Care settings you have worked in"
        options={CARE_SETTINGS}
        labels={CARE_SETTING_LABELS}
        value={careSettings}
        onChange={setCareSettings}
      />
      {draft.form.fields.summary !== "off" ? (
        <Field
          id={`${id}-summary`}
          label="Professional summary"
          hint="Optional, up to 2000 characters."
          wide
        >
          <Textarea
            id={`${id}-summary`}
            name="professional_summary"
            rows={5}
            maxLength={2000}
            defaultValue={draft.professional_summary ?? ""}
          />
        </Field>
      ) : null}
      <StepActions pending={props.pending} result={props.result} />
    </form>
  );
}

function HistoryStep(props: StepProps) {
  const { draft } = props;
  const sections = draft.form.sections;
  const [education, setEducation] = useState<Entry[]>(toEntries(draft.education));
  const [employment, setEmployment] = useState<Entry[]>(toEntries(draft.employment_history));
  const [credentials, setCredentials] = useState<Entry[]>(toEntries(draft.declared_credentials));
  const mode = (value: string) => (value === "required" ? " (required)" : " (optional)");
  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSave({
          ...(sections.education !== "off"
            ? { education: cleanEntries(education, ["completion_year"]) }
            : {}),
          ...(sections.employment !== "off"
            ? { employment_history: cleanEntries(employment) }
            : {}),
          ...(sections.credentials !== "off"
            ? { declared_credentials: cleanEntries(credentials) }
            : {}),
        });
      }}
    >
      {sections.employment !== "off" ? (
        <EntryList
          legend={`Employment history${mode(sections.employment)}`}
          itemLabel="Position"
          max={15}
          entries={employment}
          onChange={setEmployment}
          fields={[
            { key: "employer", label: "Employer", required: true, maxLength: 120 },
            { key: "position", label: "Position", required: true, maxLength: 120 },
            { key: "start_month", label: "Start month", type: "month", required: true },
            {
              key: "end_month",
              label: "End month",
              type: "month",
              hint: "Leave empty if current.",
            },
            { key: "current", label: "I work here now", type: "checkbox" },
            {
              key: "responsibilities",
              label: "Main responsibilities",
              type: "textarea",
              maxLength: 1500,
            },
          ]}
        />
      ) : null}
      {sections.education !== "off" ? (
        <EntryList
          legend={`Education${mode(sections.education)}`}
          itemLabel="Qualification"
          max={10}
          entries={education}
          onChange={setEducation}
          fields={[
            { key: "institution", label: "School or institution", required: true, maxLength: 120 },
            { key: "qualification", label: "Qualification", required: true, maxLength: 120 },
            { key: "field", label: "Field of study", maxLength: 120 },
            { key: "completion_year", label: "Year completed", type: "number" },
          ]}
        />
      ) : null}
      {sections.credentials !== "off" ? (
        <EntryList
          legend={`${props.terms.licenses} and certifications${mode(sections.credentials)}`}
          description="Listed for the agency's review. They are not verified until the agency checks them."
          itemLabel={`${props.terms.license} or certification`}
          max={15}
          entries={credentials}
          onChange={setCredentials}
          fields={[
            {
              key: "name",
              label: "Name",
              required: true,
              maxLength: 120,
              hint:
                props.defaultCountry === "GB"
                  ? "For example NMC registration or BLS."
                  : "For example RN license or BLS.",
            },
            { key: "issuing_authority", label: "Issued by", maxLength: 120 },
            {
              key: "jurisdiction",
              label: props.defaultCountry === "GB" ? "Country" : "State or country",
              maxLength: 80,
            },
            { key: "expiry_date", label: "Expiry date", type: "date" },
          ]}
        />
      ) : null}
      <StepActions pending={props.pending} result={props.result} />
    </form>
  );
}

function AvailabilityStep(props: StepProps) {
  const id = useId();
  const { draft, terms } = props;
  const sections = draft.form.sections;
  const [employmentTypes, setEmploymentTypes] = useState<string[]>(draft.employment_types);
  const [days, setDays] = useState<string[]>(draft.preferred_days);
  const [times, setTimes] = useState<string[]>(draft.shift_times);
  const [references, setReferences] = useState<Entry[]>(toEntries(draft.professional_references));
  const typeRequired = sections.availability === "required";
  const [typeError, setTypeError] = useState<string | null>(null);
  return (
    <form
      className="grid gap-4 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (typeRequired && employmentTypes.length === 0) {
          setTypeError("Choose at least one type of work.");
          return;
        }
        setTypeError(null);
        const data = new FormData(event.currentTarget);
        const radius = text(data, "travel_radius");
        const weekend = text(data, "weekend_availability");
        props.onSave({
          employment_types: employmentTypes,
          preferred_days: days,
          shift_times: times,
          ...(weekend ? { weekend_availability: weekend === "yes" } : {}),
          ...(text(data, "earliest_start_date")
            ? { earliest_start_date: text(data, "earliest_start_date") }
            : {}),
          preferred_locations: text(data, "preferred_locations"),
          ...(draft.form.fields.travel_radius !== "off" && radius
            ? { travel_radius: Number(radius), travel_radius_unit: terms.distanceUnit }
            : {}),
          ...(sections.references !== "off"
            ? { professional_references: cleanEntries(references) }
            : {}),
        });
      }}
    >
      <CheckboxGroup
        legend="Type of work"
        options={EMPLOYMENT_TYPES}
        labels={EMPLOYMENT_TYPE_LABELS}
        value={employmentTypes}
        onChange={setEmploymentTypes}
        required={typeRequired}
        error={typeError}
      />
      <CheckboxGroup
        legend="Days you can usually work"
        options={WEEKDAYS}
        labels={WEEKDAY_LABELS}
        value={days}
        onChange={setDays}
      />
      <CheckboxGroup
        legend="Shift times"
        options={SHIFT_TIMES}
        labels={{
          day: SHIFT_PREFERENCE_LABELS.day,
          evening: SHIFT_PREFERENCE_LABELS.evening,
          night: SHIFT_PREFERENCE_LABELS.night,
        }}
        value={times}
        onChange={setTimes}
      />
      <Field id={`${id}-weekend`} label="Weekends">
        <Select
          id={`${id}-weekend`}
          name="weekend_availability"
          defaultValue={
            draft.weekend_availability === null || draft.weekend_availability === undefined
              ? ""
              : draft.weekend_availability
                ? "yes"
                : "no"
          }
        >
          <option value="">Prefer not to say</option>
          <option value="yes">Available</option>
          <option value="no">Not available</option>
        </Select>
      </Field>
      <Field
        id={`${id}-start`}
        label="Earliest start date"
        required={sections.availability === "required"}
      >
        <Input
          id={`${id}-start`}
          name="earliest_start_date"
          type="date"
          defaultValue={draft.earliest_start_date ?? ""}
          required={sections.availability === "required"}
        />
      </Field>
      <Field
        id={`${id}-locations`}
        label="Preferred locations"
        hint="Optional: cities or areas."
        wide
      >
        <Input
          id={`${id}-locations`}
          name="preferred_locations"
          defaultValue={draft.preferred_locations ?? ""}
          maxLength={300}
        />
      </Field>
      {draft.form.fields.travel_radius !== "off" ? (
        <Field id={`${id}-radius`} label={`How far you can travel (${terms.distanceUnit})`}>
          <Input
            id={`${id}-radius`}
            name="travel_radius"
            type="number"
            min={0}
            max={1000}
            inputMode="numeric"
            defaultValue={draft.travel_radius ?? ""}
          />
        </Field>
      ) : null}
      {sections.references !== "off" ? (
        <div className="sm:col-span-2">
          <EntryList
            legend={`Professional references${sections.references === "required" ? " (required)" : " (optional)"}`}
            description={
              draft.form.references_min > 0
                ? `Add at least ${draft.form.references_min}. The agency contacts references only with your agreement.`
                : "The agency contacts references only with your agreement."
            }
            itemLabel="Reference"
            max={5}
            entries={references}
            onChange={setReferences}
            fields={[
              { key: "name", label: "Name", required: true, maxLength: 120 },
              {
                key: "relationship",
                label: "Relationship",
                required: true,
                maxLength: 120,
                hint: "For example charge nurse.",
              },
              { key: "organisation", label: "Workplace", maxLength: 120 },
              { key: "contact", label: "Email or phone", required: true, maxLength: 200 },
            ]}
          />
        </div>
      ) : null}
      <StepActions pending={props.pending} result={props.result} />
    </form>
  );
}

function QuestionInput({
  question,
  value,
  onChange,
}: {
  question: FormQuestion;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const id = useId();
  const label = (
    <>
      {question.label}
      {question.required ? <span className="text-danger"> *</span> : null}
    </>
  );
  const hint = question.help ? <p className="text-xs text-slate-600">{question.help}</p> : null;
  switch (question.type) {
    case "yes_no":
      return (
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium text-foreground">{label}</legend>
          {hint}
          <div className="flex gap-2">
            {[true, false].map((option) => (
              <label
                key={String(option)}
                className="flex min-h-11 items-center gap-2 rounded-md border border-input-border bg-white px-3 text-sm"
              >
                <input
                  type="radio"
                  name={id}
                  className="size-4"
                  checked={value === option}
                  onChange={() => onChange(option)}
                />
                {option ? "Yes" : "No"}
              </label>
            ))}
          </div>
        </fieldset>
      );
    case "single_select":
      return (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={id} className="text-sm font-medium text-foreground">
            {label}
          </label>
          {hint}
          <Select
            id={id}
            value={typeof value === "string" ? value : ""}
            onChange={(event) => onChange(event.target.value || undefined)}
          >
            <option value="">Choose an option</option>
            {question.options?.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </Select>
        </div>
      );
    case "multi_select": {
      const selected = Array.isArray(value) ? (value as string[]) : [];
      return (
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium text-foreground">{label}</legend>
          {hint}
          <div className="flex flex-wrap gap-2">
            {question.options?.map((option) => (
              <label
                key={option}
                className="flex min-h-11 items-center gap-2 rounded-md border border-input-border bg-white px-3 text-sm"
              >
                <input
                  type="checkbox"
                  className="size-4"
                  checked={selected.includes(option)}
                  onChange={(event) =>
                    onChange(
                      event.target.checked
                        ? [...selected, option]
                        : selected.filter((item) => item !== option),
                    )
                  }
                />
                {option}
              </label>
            ))}
          </div>
        </fieldset>
      );
    }
    case "long_text":
      return (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={id} className="text-sm font-medium text-foreground">
            {label}
          </label>
          {hint}
          <Textarea
            id={id}
            rows={4}
            maxLength={3000}
            value={typeof value === "string" ? value : ""}
            onChange={(event) => onChange(event.target.value)}
          />
        </div>
      );
    case "number":
      return (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={id} className="text-sm font-medium text-foreground">
            {label}
          </label>
          {hint}
          <Input
            id={id}
            type="number"
            inputMode="decimal"
            min={question.min}
            max={question.max}
            value={typeof value === "number" ? String(value) : ""}
            onChange={(event) =>
              onChange(event.target.value === "" ? undefined : Number(event.target.value))
            }
          />
        </div>
      );
    case "date":
      return (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={id} className="text-sm font-medium text-foreground">
            {label}
          </label>
          {hint}
          <Input
            id={id}
            type="date"
            value={typeof value === "string" ? value : ""}
            onChange={(event) => onChange(event.target.value || undefined)}
          />
        </div>
      );
    default:
      return (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={id} className="text-sm font-medium text-foreground">
            {label}
          </label>
          {hint}
          <Input
            id={id}
            maxLength={300}
            value={typeof value === "string" ? value : ""}
            onChange={(event) => onChange(event.target.value)}
          />
        </div>
      );
  }
}

function QuestionsStep(props: StepProps) {
  const [answers, setAnswers] = useState<Record<string, unknown>>(props.draft.answers);
  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        const cleaned: Record<string, unknown> = {};
        for (const question of props.draft.form.questions) {
          const value = answers[question.key];
          if (value === undefined || value === "" || (Array.isArray(value) && value.length === 0))
            continue;
          cleaned[question.key] = typeof value === "string" ? value.trim() : value;
        }
        props.onSave({ answers: cleaned });
      }}
    >
      {props.draft.form.questions.map((question) => (
        <QuestionInput
          key={question.key}
          question={question}
          value={answers[question.key]}
          onChange={(value) => setAnswers((current) => ({ ...current, [question.key]: value }))}
        />
      ))}
      <StepActions pending={props.pending} result={props.result} />
    </form>
  );
}

function ReviewStep(
  props: Props & {
    draft: Draft;
    goTo: (step: StepKey) => void;
    onSubmitted: (reference: string, firstName: string | null) => void;
  },
) {
  const { draft } = props;
  const id = useId();
  const [acknowledged, setAcknowledged] = useState(false);
  const [result, setResult] = useState<ActionResult<{ reference: string }> | null>(null);
  const [pending, setPending] = useState(false);
  const [submissionKey] = useState(() => crypto.randomUUID());
  const problem = problemLabel(draft.problem);

  async function submit() {
    setPending(true);
    const sent = await submitApplicationAction({
      slug: props.slug,
      ...(props.jobSlug ? { jobSlug: props.jobSlug } : {}),
      submissionKey,
      privacyNoticeVersion: props.privacyNoticeVersion,
      consentVersion: props.consentVersion,
      acknowledged: acknowledged as true,
    });
    setPending(false);
    setResult(sent);
    if (sent.ok) props.onSubmitted(sent.data.reference, draft.preferred_name ?? draft.first_name);
  }

  const role =
    props.disciplines.find((discipline) => discipline.key === draft.discipline_key)?.name ??
    draft.other_role ??
    "Not given";
  const rows: [string, string][] = [
    ["Name", `${draft.first_name} ${draft.last_name}`],
    ["Email", draft.email],
    ["Phone", draft.phone ?? "Not given"],
    [
      "Location",
      [draft.city, draft.region, draft.country].filter(Boolean).join(", ") || "Not given",
    ],
    ["Role", role],
    [
      "Experience",
      draft.years_experience === null || draft.years_experience === undefined
        ? "Not given"
        : `${draft.years_experience} years`,
    ],
    ["Earliest start", draft.earliest_start_date ?? "Not given"],
    ["Documents", draft.documents.filter((doc) => doc.status !== "rejected").length.toString()],
  ];

  return (
    <div className="flex flex-col gap-5">
      <dl className="grid gap-x-6 gap-y-2 rounded-lg border border-[rgba(18,107,103,0.14)] bg-white p-4 text-sm sm:grid-cols-[160px_1fr]">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="font-medium text-slate-600">{label}</dt>
            <dd className="break-words text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
      {problem ? (
        <p
          role="alert"
          className="rounded-md bg-warning-soft p-3 text-sm text-warning-soft-foreground"
        >
          {problem}{" "}
          <button
            type="button"
            className="font-semibold underline underline-offset-4"
            onClick={() => props.goTo(stepForProblem(draft.problem))}
          >
            Go to that step
          </button>
        </p>
      ) : null}
      {props.privacyNotice ? (
        <details className="rounded-lg border border-[rgba(18,107,103,0.14)] bg-white p-3 text-sm">
          <summary className="min-h-11 cursor-pointer content-center font-medium text-chelth-navy">
            Privacy notice
          </summary>
          <p className="mt-2 whitespace-pre-line text-slate-700">{props.privacyNotice}</p>
        </details>
      ) : null}
      <label htmlFor={`${id}-ack`} className="flex items-start gap-3 text-sm text-slate-800">
        <input
          id={`${id}-ack`}
          type="checkbox"
          className="mt-0.5 size-5"
          checked={acknowledged}
          onChange={(event) => setAcknowledged(event.target.checked)}
        />
        <span>
          The information I have given is accurate to the best of my knowledge, and I have read how{" "}
          {props.agencyName} uses my information. I understand that the {props.terms.licensesLower}{" "}
          and certifications I listed are not verified until the agency checks them.
        </span>
      </label>
      <ErrorBanner result={result} />
      <div>
        <Button
          onClick={() => void submit()}
          loading={pending}
          disabled={!acknowledged || problem !== null}
        >
          Submit application
        </Button>
      </div>
    </div>
  );
}

function stepForProblem(problem: string | null): StepKey {
  const detail = problem?.split(":")[1] ?? "";
  if (["city", "country", "phone", "postal_code", "region"].includes(detail)) return "personal";
  if (["role", "years_experience"].includes(detail)) return "professional";
  if (["education", "employment", "credentials"].includes(detail)) return "history";
  if (["availability", "references"].includes(detail)) return "availability";
  if (["resume", "cover_letter"].includes(detail) || problem === "document_incomplete")
    return "documents";
  if (problem?.startsWith("answer")) return "questions";
  return "review";
}
