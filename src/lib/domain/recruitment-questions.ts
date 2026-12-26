/**
 * Custom application question safeguards (P0-E9-4A.3-R1).
 *
 * PROHIBITED requests are refused by the database when a form is saved
 * (internal.recruitment_prohibited_request, CHK11); this mirror gives the
 * builder instant feedback and is kept in parity by tests. WARNINGS are
 * advisory only: they flag wording that often asks about protected
 * characteristics or other sensitive matters, so the agency can reconsider
 * it. Neither list is legal advice, and passing them does not make a question
 * compliant with employment law.
 *
 * The patterns are deliberately narrow phrases with word boundaries, so
 * ordinary healthcare questions pass: "BLS card", "NMC PIN", "bank holidays",
 * "a valid passport for travel assignments", "licence number" for a nursing
 * licence, "reasonable accommodation".
 */

export type ProhibitedCategory =
  | "bank_details"
  | "payment_card"
  | "password"
  | "social_security_number"
  | "national_insurance_number"
  | "passport_number"
  | "government_id_number";

// JavaScript \b is ASCII-only, as are these phrases; Postgres uses \m / \M.
const PROHIBITED: readonly [ProhibitedCategory, readonly RegExp[]][] = [
  [
    "bank_details",
    [
      /\b(bank|banking|checking|savings|current)\s+account/i,
      /\bbank\s+(details|information|info)\b/i,
      /\brouting\s+(number|no)\b/i,
      /\bsort\s*code\b/i,
      /\b(iban|swift\s+code|bic\s+code)\b/i,
    ],
  ],
  [
    "payment_card",
    [
      /\b(credit|debit|payment)\s+card/i,
      /\b(cvv2?|cvc2?)\b/i,
      /\bcard\s+(security|verification)\s+(code|number|value)/i,
    ],
  ],
  ["password", [/\bpass(word|code|phrase)s?\b/i]],
  [
    "social_security_number",
    [/\bsocial\s+security\b/i, /\bssn\b/i, /\bsocial\s+insurance\s+(number|no)\b/i],
  ],
  [
    "national_insurance_number",
    [/\bnational\s+insurance\b/i, /\bni\s+(number|no)\b/i, /\bnino\b/i],
  ],
  ["passport_number", [/\bpassport\s+(number|no|details|copy|scan|photo)/i]],
  [
    "government_id_number",
    [
      /\b(driver|drivers|driving)('s|’s)?\s+licen[cs]e\s+(number|no)\b/i,
      /\b(taxpayer|tax)\s+(id|identification|reference)\b/i,
      /\bitin\b/i,
      /\balien\s+(registration\s+)?number\b/i,
    ],
  ],
];

export const PROHIBITED_LABELS: Record<ProhibitedCategory, string> = {
  bank_details: "bank account details",
  payment_card: "payment card details",
  password: "passwords or passcodes",
  social_security_number: "Social Security or social insurance numbers",
  national_insurance_number: "National Insurance numbers",
  passport_number: "passport numbers or copies",
  government_id_number: "government identity numbers",
};

export function prohibitedRequest(text: string | null | undefined): ProhibitedCategory | null {
  if (!text) return null;
  for (const [category, patterns] of PROHIBITED) {
    if (patterns.some((pattern) => pattern.test(text))) return category;
  }
  return null;
}

export type QuestionWarning =
  | "age"
  | "race_or_origin"
  | "religion"
  | "family"
  | "health"
  | "sex_or_orientation"
  | "criminal_record"
  | "pay_history";

// Phrased about the APPLICANT ("you", "your"), so clinical wording passes:
// "cardiac arrest", "senior citizens", "administering medications", "working
// with children", "mental illness", "Temple Health", "disability care".
const WARNINGS: readonly [QuestionWarning, readonly RegExp[]][] = [
  [
    "age",
    [
      /\bhow\s+old\s+are\s+you\b/i,
      /\byour\s+age\b/i,
      /\bdate\s+of\s+birth\b/i,
      /\bbirth\s*date\b/i,
      /\byear\s+of\s+birth\b/i,
      /\bdob\b/i,
    ],
  ],
  [
    "race_or_origin",
    [
      /\b(race|racial|ethnicity)\b/i,
      /\b(your\s+)?ethnic\s+(origin|background|group)\b/i,
      /\bnationality\b/i,
      /\bnational\s+origin\b/i,
      /\bwhere\s+were\s+you\s+born\b/i,
      /\bare\s+you\s+an?\s+([a-z.]+\s+)?citizen\b/i,
      /\bcitizenship\b/i,
      /\b(your\s+)?native\s+language\b/i,
    ],
  ],
  ["religion", [/\b(your\s+)?religio(n|us)\b/i, /\bwhat\s+faith\b/i, /\byour\s+faith\b/i]],
  [
    "family",
    [
      /\bmarital\b/i,
      /\bare\s+you\s+married\b/i,
      /\byour\s+(spouse|husband|wife|partner)\b/i,
      /\b(do|will)\s+you\s+have\s+(any\s+)?(children|kids)\b/i,
      /\bhow\s+many\s+(children|kids)\b/i,
      /\byour\s+(children|kids)\b/i,
      /\bare\s+you\s+pregnant\b/i,
      /\b(plan|planning)\s+(to\s+have|on\s+having)\s+(a\s+)?(baby|children|family)\b/i,
      /\bfamily\s+plans?\b/i,
      /\bchild\s*care\s+(arrangements?|needs)\b/i,
    ],
  ],
  [
    "health",
    [
      /\b(do|have)\s+you\s+(have|had)\s+(a|any)\s+(disabilit(y|ies)|medical|health|mental\s+health)\b/i,
      /\byour\s+(disabilit(y|ies)|medical|health|mental\s+health)\s+(condition|conditions|history|problems?|status)\b/i,
      /\bare\s+you\s+disabled\b/i,
      /\b(are\s+you|currently)\s+taking\s+(any\s+)?medications?\b/i,
      /\bhow\s+many\s+sick\s+days\b/i,
      /\b(have\s+you\s+)?(ever\s+)?(filed|claimed)\s+(for\s+)?workers'?\s+comp(ensation)?\b/i,
      /\bgenetic\s+(test|testing|information)\b/i,
    ],
  ],
  [
    "sex_or_orientation",
    [/\byour\s+(gender|sex)\b/i, /\bsexual\s+orientation\b/i, /\bare\s+you\s+transgender\b/i],
  ],
  [
    "criminal_record",
    [
      /\bcriminal\s+(record|history|conviction|convictions|offen[cs]es?)\b/i,
      /\b(been|ever)\s+(convicted|arrested)\b/i,
      /\barrest\s+record\b/i,
      /\bfelon(y|ies)\b/i,
    ],
  ],
  [
    "pay_history",
    [
      /\b(current|previous|past|last)\s+(salary|pay|wage|wages|compensation)\b/i,
      /\bsalary\s+history\b/i,
      /\bhow\s+much\s+(do|did)\s+you\s+(earn|make)\b/i,
    ],
  ],
];

export const WARNING_MESSAGES: Record<QuestionWarning, string> = {
  age: "May ask about age. Ask only whether a minimum age required by law is met.",
  race_or_origin:
    "May ask about race, ethnicity or national origin. To confirm eligibility, ask whether the person is authorized to work, not about citizenship or origin.",
  religion: "May ask about religion. Ask about availability for the shifts instead.",
  family:
    "May ask about marital status, pregnancy or family. Ask about availability for the shifts instead.",
  health:
    "May ask about health or disability. Ask whether the essential duties can be performed, with or without reasonable accommodation.",
  sex_or_orientation: "May ask about sex, gender or sexual orientation.",
  criminal_record:
    "Asks about criminal history. Many places restrict this before an offer; background checks follow your agency's process.",
  pay_history:
    "Asks about pay history, which some places do not allow. Ask about expected pay instead.",
};

export function questionWarnings(texts: readonly (string | null | undefined)[]): QuestionWarning[] {
  const joined = texts.filter(Boolean).join("\n");
  if (!joined) return [];
  return WARNINGS.filter(([, patterns]) => patterns.some((pattern) => pattern.test(joined))).map(
    ([warning]) => warning,
  );
}
