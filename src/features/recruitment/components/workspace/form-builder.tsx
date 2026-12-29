"use client";

import { useActionState, useMemo, useState } from "react";

import { FormAlert } from "@/components/forms/form-alert";
import { SubmitButton } from "@/components/forms/submit-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  FIELD_LABELS,
  type FormDefinition,
  formDefinitionSchema,
  type FormQuestion,
  MODE_LABELS,
  newQuestionKey,
  QUESTION_TYPE_LABELS,
  QUESTION_TYPES,
  type QuestionType,
  type RecruitmentTerms,
  SECTION_LABELS,
} from "@/lib/domain/recruitment";

import {
  PROHIBITED_LABELS,
  prohibitedRequest,
  questionWarnings,
  WARNING_MESSAGES,
} from "@/lib/domain/recruitment-questions";

import { saveFormAction } from "../../actions";

type SectionKey = keyof FormDefinition["sections"];
type FieldKey = keyof FormDefinition["fields"];

const SECTION_MODES: Record<SectionKey, readonly ("required" | "optional" | "off")[]> = {
  employment: ["required", "optional", "off"],
  education: ["required", "optional", "off"],
  credentials: ["required", "optional", "off"],
  availability: ["required", "optional", "off"],
  references: ["required", "optional", "off"],
  cover_letter: ["required", "optional", "off"],
  resume: ["required", "optional"],
};

const FIELD_MODES: Record<FieldKey, readonly ("required" | "optional" | "off")[]> = {
  phone: ["required", "optional"],
  preferred_name: ["optional", "off"],
  region: ["required", "optional", "off"],
  postal_code: ["required", "optional", "off"],
  summary: ["optional", "off"],
  travel_radius: ["optional", "off"],
};

type DraftQuestion = Omit<FormQuestion, "options" | "help" | "min" | "max"> & {
  help: string;
  optionsText: string;
  min: string;
  max: string;
};

function toDraft(question: FormQuestion): DraftQuestion {
  return {
    key: question.key,
    type: question.type,
    label: question.label,
    required: question.required,
    help: question.help ?? "",
    optionsText: (question.options ?? []).join("\n"),
    min: question.min === undefined ? "" : String(question.min),
    max: question.max === undefined ? "" : String(question.max),
  };
}

function fromDraft(question: DraftQuestion): FormQuestion {
  const selects = question.type === "single_select" || question.type === "multi_select";
  const options = question.optionsText
    .split("\n")
    .map((option) => option.trim())
    .filter(Boolean);
  return {
    key: question.key,
    type: question.type,
    label: question.label.trim(),
    required: question.required,
    ...(question.help.trim() ? { help: question.help.trim() } : {}),
    ...(selects ? { options } : {}),
    ...(question.type === "number" && question.min !== "" ? { min: Number(question.min) } : {}),
    ...(question.type === "number" && question.max !== "" ? { max: Number(question.max) } : {}),
  };
}

function ModeSelect({
  id,
  label,
  value,
  modes,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  modes: readonly ("required" | "optional" | "off")[];
  onChange: (value: "required" | "optional" | "off") => void;
}) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-3 border-b border-[rgba(18,107,103,0.10)] py-1.5 last:border-b-0">
      <label htmlFor={id} className="text-sm text-foreground">
        {label}
      </label>
      <Select
        id={id}
        value={value}
        className="w-40"
        onChange={(event) => onChange(event.target.value as "required" | "optional" | "off")}
      >
        {modes.map((mode) => (
          <option key={mode} value={mode}>
            {MODE_LABELS[mode]}
          </option>
        ))}
      </Select>
    </div>
  );
}

export function FormBuilder({
  organisationId,
  definition,
  version,
  terms,
}: {
  organisationId: string;
  definition: FormDefinition;
  version: number;
  terms: RecruitmentTerms;
}) {
  const [state, action] = useActionState(saveFormAction, null);
  const [sections, setSections] = useState(definition.sections);
  const [fields, setFields] = useState(definition.fields);
  const [referencesMin, setReferencesMin] = useState(definition.references_min);
  const [intro, setIntro] = useState(definition.intro ?? "");
  const [confirmation, setConfirmation] = useState(definition.confirmation ?? "");
  const [questions, setQuestions] = useState<DraftQuestion[]>(definition.questions.map(toDraft));

  const assembled = useMemo(() => {
    const candidate = {
      schema: 1 as const,
      ...(intro.trim() ? { intro: intro.trim() } : {}),
      ...(confirmation.trim() ? { confirmation: confirmation.trim() } : {}),
      sections,
      fields,
      references_min: sections.references === "off" ? 0 : referencesMin,
      questions: questions.map(fromDraft),
    };
    return { candidate, result: formDefinitionSchema.safeParse(candidate) };
  }, [confirmation, fields, intro, questions, referencesMin, sections]);

  // Safeguards: prohibited requests block saving (the database refuses them
  // too); warnings are advice only.
  const screening = questions.map((question) => {
    const texts = [question.label, question.help, ...question.optionsText.split("\n")];
    const blocked = texts.map(prohibitedRequest).find((category) => category !== null) ?? null;
    return { blocked, warnings: blocked ? [] : questionWarnings(texts) };
  });
  const blockedCount = screening.filter((item) => item.blocked).length;

  const problems = [
    ...screening.flatMap((item, index) =>
      item.blocked
        ? [
            `Question ${index + 1}: asks for ${PROHIBITED_LABELS[item.blocked]}, which an application form cannot collect.`,
          ]
        : [],
    ),
    ...(assembled.result.success
      ? []
      : assembled.result.error.issues.slice(0, 5).map((issue) => {
          const [first, index] = issue.path;
          if (first === "questions" && typeof index === "number") {
            return `Question ${index + 1}: ${issue.message}`;
          }
          return issue.message;
        })),
  ];

  const fieldLabel = (key: FieldKey) =>
    key === "postal_code" ? terms.postalCode : key === "region" ? terms.region : FIELD_LABELS[key];
  const sectionLabel = (key: SectionKey) => (key === "resume" ? terms.resume : SECTION_LABELS[key]);

  const update = (index: number, patch: Partial<DraftQuestion>) =>
    setQuestions((current) =>
      current.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    );
  const move = (index: number, delta: number) =>
    setQuestions((current) => {
      const next = [...current];
      const target = index + delta;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target] as DraftQuestion, next[index] as DraftQuestion];
      return next;
    });

  return (
    <form action={action} className="flex flex-col gap-6" noValidate>
      <input type="hidden" name="organisationId" value={organisationId} />
      <input type="hidden" name="definition" value={JSON.stringify(assembled.candidate)} />
      <p className="rounded-md border border-[rgba(18,107,103,0.14)] bg-white px-3 py-2.5 text-sm text-slate-700">
        You are editing version {version}. Saving creates version {version + 1}, which new
        applications use straight away. Applications already started keep the version they began
        with, and earlier versions are never changed.
      </p>

      <div className="grid gap-6 lg:grid-cols-2">
        <fieldset className="flex flex-col">
          <legend className="mb-2 font-display text-base font-semibold text-chelth-navy">
            Sections
          </legend>
          {(Object.keys(SECTION_MODES) as SectionKey[]).map((key) => (
            <ModeSelect
              key={key}
              id={`section-${key}`}
              label={sectionLabel(key)}
              value={sections[key]}
              modes={SECTION_MODES[key]}
              onChange={(value) =>
                setSections((current) => ({ ...current, [key]: value }) as typeof current)
              }
            />
          ))}
          {sections.references !== "off" ? (
            <div className="flex min-h-12 items-center justify-between gap-3 py-1.5">
              <label htmlFor="references-min" className="text-sm text-foreground">
                Minimum references
              </label>
              <Select
                id="references-min"
                className="w-40"
                value={String(referencesMin)}
                onChange={(event) => setReferencesMin(Number(event.target.value))}
              >
                {[0, 1, 2, 3].map((count) => (
                  <option key={count} value={count}>
                    {count}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
        </fieldset>
        <fieldset className="flex flex-col">
          <legend className="mb-2 font-display text-base font-semibold text-chelth-navy">
            Personal details
          </legend>
          {(Object.keys(FIELD_MODES) as FieldKey[]).map((key) => (
            <ModeSelect
              key={key}
              id={`field-${key}`}
              label={fieldLabel(key)}
              value={fields[key]}
              modes={FIELD_MODES[key]}
              onChange={(value) =>
                setFields((current) => ({ ...current, [key]: value }) as typeof current)
              }
            />
          ))}
          <p className="mt-3 text-xs text-slate-600">
            Name, email, city, country, role and years of experience are always asked. The form
            never asks for date of birth, government ID numbers, bank details or protected
            characteristics.
          </p>
        </fieldset>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="form-intro" className="text-sm font-medium text-foreground">
            Introduction (optional)
          </label>
          <Textarea
            id="form-intro"
            rows={3}
            maxLength={1000}
            value={intro}
            onChange={(event) => setIntro(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="form-confirmation" className="text-sm font-medium text-foreground">
            Message after submitting (optional)
          </label>
          <Textarea
            id="form-confirmation"
            rows={3}
            maxLength={1000}
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
          />
        </div>
      </div>

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 font-display text-base font-semibold text-chelth-navy">
          Your questions ({questions.length} of 20)
        </legend>
        {questions.length === 0 ? (
          <p className="text-sm text-slate-600">
            No extra questions. Applicants see the standard sections only.
          </p>
        ) : null}
        {questions.map((question, index) => {
          const selects = question.type === "single_select" || question.type === "multi_select";
          const { blocked, warnings } = screening[index] ?? { blocked: null, warnings: [] };
          const screeningId = `${question.key}-screening`;
          return (
            <div
              key={question.key}
              className="grid gap-3 rounded-lg border border-[rgba(18,107,103,0.14)] bg-white p-4 md:grid-cols-[1fr_220px]"
            >
              {/* Card header: number, reorder and remove. Button names come from
                  their text (not aria-label), so "Question N" labels only the
                  question text field. */}
              <div className="-mx-4 -mt-1 flex items-center gap-2 border-b border-[rgba(18,107,103,0.10)] px-4 pb-2.5 md:col-span-2">
                <span
                  id={`${question.key}-number`}
                  className="flex-1 font-display text-[15px] font-semibold text-chelth-navy"
                >
                  Question {index + 1}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-11 px-0 sm:w-9"
                  onClick={() => move(index, -1)}
                  disabled={index === 0}
                >
                  <span aria-hidden="true">↑</span>
                  <span className="sr-only">Move up, question {index + 1}</span>
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-11 px-0 sm:w-9"
                  onClick={() => move(index, 1)}
                  disabled={index === questions.length - 1}
                >
                  <span aria-hidden="true">↓</span>
                  <span className="sr-only">Move down, question {index + 1}</span>
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setQuestions((current) => current.filter((_, i) => i !== index))}
                >
                  Remove<span className="sr-only"> question {index + 1}</span>
                </Button>
              </div>
              <div className="flex flex-col gap-1.5">
                <label
                  id={`${question.key}-label-text`}
                  htmlFor={`${question.key}-label`}
                  className="text-sm font-medium text-foreground"
                >
                  Question text
                </label>
                <Input
                  id={`${question.key}-label`}
                  aria-labelledby={`${question.key}-number ${question.key}-label-text`}
                  placeholder="For example: Can you cover weekend day shifts?"
                  aria-describedby={blocked || warnings.length > 0 ? screeningId : undefined}
                  aria-invalid={blocked ? true : undefined}
                  value={question.label}
                  maxLength={200}
                  onChange={(event) => update(index, { label: event.target.value })}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor={`${question.key}-type`}
                  className="text-sm font-medium text-foreground"
                >
                  Answer type
                </label>
                <Select
                  id={`${question.key}-type`}
                  value={question.type}
                  onChange={(event) => update(index, { type: event.target.value as QuestionType })}
                >
                  {QUESTION_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {QUESTION_TYPE_LABELS[type]}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="flex flex-col gap-1.5 md:col-span-2">
                <label
                  htmlFor={`${question.key}-help`}
                  className="text-sm font-medium text-foreground"
                >
                  Hint (optional)
                </label>
                <Input
                  id={`${question.key}-help`}
                  value={question.help}
                  maxLength={300}
                  onChange={(event) => update(index, { help: event.target.value })}
                />
              </div>
              {selects ? (
                <div className="flex flex-col gap-1.5 md:col-span-2">
                  <label
                    htmlFor={`${question.key}-options`}
                    className="text-sm font-medium text-foreground"
                  >
                    Options, one per line
                  </label>
                  <Textarea
                    id={`${question.key}-options`}
                    rows={3}
                    value={question.optionsText}
                    onChange={(event) => update(index, { optionsText: event.target.value })}
                  />
                </div>
              ) : null}
              {question.type === "number" ? (
                <div className="grid grid-cols-2 gap-3 md:col-span-2 md:max-w-sm">
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor={`${question.key}-min`}
                      className="text-sm font-medium text-foreground"
                    >
                      Lowest
                    </label>
                    <Input
                      id={`${question.key}-min`}
                      type="number"
                      value={question.min}
                      onChange={(event) => update(index, { min: event.target.value })}
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor={`${question.key}-max`}
                      className="text-sm font-medium text-foreground"
                    >
                      Highest
                    </label>
                    <Input
                      id={`${question.key}-max`}
                      type="number"
                      value={question.max}
                      onChange={(event) => update(index, { max: event.target.value })}
                    />
                  </div>
                </div>
              ) : null}
              {blocked ? (
                <p
                  id={screeningId}
                  className="rounded-md bg-danger-soft p-3 text-sm text-danger-soft-foreground md:col-span-2"
                >
                  This question asks for {PROHIBITED_LABELS[blocked]}, which an application form
                  cannot collect. Reword or remove it.
                </p>
              ) : warnings.length > 0 ? (
                <div
                  id={screeningId}
                  className="flex flex-col gap-1 rounded-md bg-warning-soft p-3 text-sm text-warning-soft-foreground md:col-span-2"
                >
                  <p className="font-medium">Check this wording before you save:</p>
                  <ul className="list-disc pl-5">
                    {warnings.map((warning) => (
                      <li key={warning}>{WARNING_MESSAGES[warning]}</li>
                    ))}
                  </ul>
                  <p className="text-xs">
                    This is a wording check, not legal advice. You remain responsible for what your
                    form asks.
                  </p>
                </div>
              ) : null}
              <div className="md:col-span-2">
                <label className="flex min-h-11 w-fit items-center gap-2.5 text-sm text-foreground sm:min-h-9">
                  <input
                    type="checkbox"
                    className="size-4 accent-[#00666c]"
                    checked={question.required}
                    onChange={(event) => update(index, { required: event.target.checked })}
                  />
                  Required
                  <span className="text-slate-600">
                    {question.required ? "· applicants must answer" : "· optional for applicants"}
                  </span>
                </label>
              </div>
            </div>
          );
        })}
        <Button
          variant="outline"
          size="sm"
          className="w-fit"
          disabled={questions.length >= 20}
          onClick={() =>
            setQuestions((current) => [
              ...current,
              {
                key: newQuestionKey(),
                type: "short_text",
                label: "",
                required: false,
                help: "",
                optionsText: "",
                min: "",
                max: "",
              },
            ])
          }
        >
          <span aria-hidden="true">+</span> Add question
        </Button>
      </fieldset>

      {problems.length > 0 ? (
        <ul
          role="status"
          className="list-disc rounded-md bg-warning-soft py-3 pr-3 pl-8 text-sm text-warning-soft-foreground"
        >
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-col gap-2">
        <SubmitButton className="w-fit" disabled={!assembled.result.success || blockedCount > 0}>
          Save as new version
        </SubmitButton>
        <p className="text-[13px] text-slate-600">
          New applications use the saved version immediately while your page is published.
        </p>
        <FormAlert
          state={state}
          successMessage={state?.ok ? `Saved as version ${state.data.version}.` : undefined}
        />
      </div>
    </form>
  );
}
