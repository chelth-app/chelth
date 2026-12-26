"use client";

import { useId } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

export type EntryField = {
  key: string;
  label: string;
  type?: "text" | "month" | "date" | "number" | "textarea" | "checkbox";
  required?: boolean;
  maxLength?: number;
  hint?: string;
  /** Wide fields span both columns from `sm`. */
  wide?: boolean;
};

export type Entry = Record<string, string | boolean>;

/**
 * Repeatable entries (education, employment, credentials, references) with
 * explicit add / remove buttons and a programmatic label per field.
 */
export function EntryList({
  legend,
  description,
  itemLabel,
  fields,
  entries,
  onChange,
  max,
}: {
  legend: string;
  description?: string;
  itemLabel: string;
  fields: EntryField[];
  entries: Entry[];
  onChange: (entries: Entry[]) => void;
  max: number;
}) {
  const baseId = useId();
  const update = (index: number, key: string, value: string | boolean) =>
    onChange(entries.map((entry, i) => (i === index ? { ...entry, [key]: value } : entry)));

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="font-display text-base font-semibold text-chelth-navy">{legend}</legend>
      {description ? <p className="-mt-1 text-sm text-slate-600">{description}</p> : null}
      {entries.length === 0 ? <p className="text-sm text-slate-600">Nothing added yet.</p> : null}
      <ol className="flex flex-col gap-3">
        {entries.map((entry, index) => (
          <li
            key={index}
            className="flex flex-col gap-3 rounded-lg border border-[rgba(18,107,103,0.14)] bg-white p-3 sm:p-4"
          >
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-semibold text-chelth-navy">
                {itemLabel} {index + 1}
              </p>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onChange(entries.filter((_, i) => i !== index))}
                aria-label={`Remove ${itemLabel.toLowerCase()} ${index + 1}`}
              >
                Remove
              </Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {fields.map((field) => {
                const id = `${baseId}-${index}-${field.key}`;
                const value = entry[field.key];
                if (field.type === "checkbox") {
                  return (
                    <label
                      key={field.key}
                      className="flex items-center gap-2 text-sm sm:col-span-2"
                    >
                      <input
                        id={id}
                        type="checkbox"
                        className="size-4"
                        checked={value === true}
                        onChange={(event) => update(index, field.key, event.target.checked)}
                      />
                      {field.label}
                    </label>
                  );
                }
                return (
                  <div
                    key={field.key}
                    className={
                      field.wide || field.type === "textarea"
                        ? "flex flex-col gap-1.5 sm:col-span-2"
                        : "flex flex-col gap-1.5"
                    }
                  >
                    <label htmlFor={id} className="text-sm font-medium text-foreground">
                      {field.label}
                      {field.required ? <span className="text-danger"> *</span> : null}
                    </label>
                    {field.hint ? <p className="text-xs text-slate-600">{field.hint}</p> : null}
                    {field.type === "textarea" ? (
                      <Textarea
                        id={id}
                        rows={3}
                        maxLength={field.maxLength}
                        required={field.required}
                        value={typeof value === "string" ? value : ""}
                        onChange={(event) => update(index, field.key, event.target.value)}
                      />
                    ) : (
                      <Input
                        id={id}
                        type={field.type ?? "text"}
                        maxLength={field.maxLength}
                        required={field.required}
                        inputMode={field.type === "number" ? "numeric" : undefined}
                        value={typeof value === "string" ? value : ""}
                        onChange={(event) => update(index, field.key, event.target.value)}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </li>
        ))}
      </ol>
      {entries.length < max ? (
        <div>
          <Button variant="outline" size="sm" onClick={() => onChange([...entries, {}])}>
            Add {itemLabel.toLowerCase()}
          </Button>
        </div>
      ) : null}
    </fieldset>
  );
}

/** Drops empty strings and converts typed fields for the database. */
export function cleanEntries(
  entries: Entry[],
  numeric: string[] = [],
): Record<string, string | number | boolean>[] {
  return entries
    .map((entry) => {
      const out: Record<string, string | number | boolean> = {};
      for (const [key, value] of Object.entries(entry)) {
        if (typeof value === "boolean") {
          if (value) out[key] = true;
          continue;
        }
        const trimmed = value.trim();
        if (!trimmed) continue;
        out[key] = numeric.includes(key) ? Number(trimmed) : trimmed;
      }
      return out;
    })
    .filter((entry) => Object.keys(entry).length > 0);
}

export function toEntries(list: Record<string, unknown>[]): Entry[] {
  return list.map((item) => {
    const entry: Entry = {};
    for (const [key, value] of Object.entries(item)) {
      if (typeof value === "boolean") entry[key] = value;
      else if (value !== null && value !== undefined) entry[key] = String(value);
    }
    return entry;
  });
}
