import { describe, expect, it } from "vitest";

import { prohibitedRequest, questionWarnings } from "@/lib/domain/recruitment-questions";

import { ALLOWED_CASES, PROHIBITED_CASES } from "../../support/recruitment-question-cases";

/*
 * Custom question safeguards (P0-E9-4A.3-R1). The database refuses prohibited
 * requests (CHK11); this mirror is checked against it in the integration
 * suite. These cases fix the intended boundaries, above all that ordinary
 * healthcare wording passes.
 */

describe("prohibitedRequest", () => {
  it.each(PROHIBITED_CASES)("blocks %j as %s", (text, category) => {
    expect(prohibitedRequest(text)).toBe(category);
  });

  it.each(ALLOWED_CASES)("allows %j", (text) => {
    expect(prohibitedRequest(text)).toBeNull();
  });

  it("treats empty input as allowed", () => {
    expect(prohibitedRequest("")).toBeNull();
    expect(prohibitedRequest(null)).toBeNull();
    expect(prohibitedRequest(undefined)).toBeNull();
  });
});

describe("questionWarnings", () => {
  it.each([
    ["How old are you?", "age"],
    ["Date of birth", "age"],
    ["What is your ethnicity?", "race_or_origin"],
    ["Are you a US citizen?", "race_or_origin"],
    ["Where were you born?", "race_or_origin"],
    ["What is your religion?", "religion"],
    ["Are you married?", "family"],
    ["Do you have children?", "family"],
    ["Are you pregnant or planning to have a baby?", "family"],
    ["Do you have a disability?", "health"],
    ["Are you taking any medications?", "health"],
    ["Have you ever filed workers' compensation?", "health"],
    ["What is your gender?", "sex_or_orientation"],
    ["Have you ever been convicted of a crime?", "criminal_record"],
    ["What is your current salary?", "pay_history"],
  ])("warns about %j (%s)", (text, warning) => {
    expect(questionWarnings([text])).toContain(warning);
  });

  it.each([
    "Describe your experience with cardiac arrest response",
    "Experience caring for senior citizens?",
    "Comfortable administering medications via IV push?",
    "Do you have experience working with children (pediatrics)?",
    "Experience supporting patients with mental illness?",
    "Have you worked at Temple Health?",
    "Experience in disability care settings?",
    "Expected hourly pay rate",
    "Are you authorized to work in the United States?",
    "Can you perform the essential duties, with or without reasonable accommodation?",
  ])("does not warn about healthcare wording %j", (text) => {
    expect(questionWarnings([text])).toEqual([]);
  });

  it("checks label, help and options together", () => {
    expect(questionWarnings(["Tell us about yourself", null, "Your age group"])).toEqual(["age"]);
  });
});
