import { describe, expect, it } from "vitest";

import { parseServerEnv } from "@/config/env.server.schema";
import {
  accentColorIsAccessible,
  formDefinitionSchema,
  isReopen,
  newQuestionKey,
  nextStatuses,
  recruitmentContentMatches,
  recruitmentDocumentTypeOf,
  recruitmentTerms,
  slugify,
} from "@/lib/domain/recruitment";
import { normalizeError, toPublicError } from "@/lib/errors";
import { encodeQr, qrSvg, reedSolomonDivisor, reedSolomonRemainder } from "@/lib/qr/qr-code";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const bytes = (...values: number[]) => new Uint8Array(values);
const text = (value: string) => new TextEncoder().encode(value);

const BASE_DEFINITION = {
  schema: 1,
  sections: {
    education: "optional",
    employment: "optional",
    credentials: "optional",
    references: "optional",
    availability: "required",
    cover_letter: "off",
    resume: "required",
  },
  fields: {
    preferred_name: "optional",
    phone: "required",
    postal_code: "optional",
    region: "optional",
    summary: "optional",
    travel_radius: "off",
  },
  references_min: 0,
  questions: [],
};

describe("QR encoder (P0-E9-4A.3, generated locally)", () => {
  it("matches the ISO/IEC 18004 Reed–Solomon example (1-M, '01234567')", () => {
    const data = [
      0x10, 0x20, 0x0c, 0x56, 0x61, 0x80, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec,
      0x11,
    ];
    const ec = reedSolomonRemainder(data, reedSolomonDivisor(10));
    expect(ec.map((value) => value.toString(16).padStart(2, "0")).join(" ")).toBe(
      "a5 24 d4 c1 ed 36 c7 87 2c 55",
    );
  });

  it("picks the smallest version and draws the three finder patterns", () => {
    const short = encodeQr("HELLO");
    expect(short.version).toBe(1);
    expect(short.size).toBe(21);
    const long = encodeQr(`https://app.chelth.com/apply/${"a".repeat(60)}/${"b".repeat(60)}`);
    expect(long.version).toBeGreaterThan(short.version);
    expect(long.size).toBe(long.version * 4 + 17);
    for (const [x, y] of [
      [0, 0],
      [long.size - 7, 0],
      [0, long.size - 7],
    ] as const) {
      // Finder: dark 7×7 ring, light ring, dark 3×3 centre.
      expect(long.modules[y]?.[x]).toBe(true);
      expect(long.modules[y + 1]?.[x + 1]).toBe(false);
      expect(long.modules[y + 3]?.[x + 3]).toBe(true);
    }
  });

  it("is deterministic and escapes the SVG title", () => {
    const url = "https://chelth.example/apply/alpha-agency";
    expect(encodeQr(url)).toEqual(encodeQr(url));
    const svg = qrSvg(url, { title: '<script>"x"</script>' });
    expect(svg).toContain("<svg");
    expect(svg).not.toContain("<script>");
    expect(svg).toContain("&#60;script&#62;");
  });

  it("refuses text beyond its largest supported version", () => {
    expect(() => encodeQr("x".repeat(2000))).toThrow();
  });
});

describe("applicant pipeline (mirrors the database transitions)", () => {
  it("never offers draft or a manual move to hired", () => {
    for (const status of [
      "new",
      "under_review",
      "shortlisted",
      "interview",
      "conditional_offer",
    ] as const) {
      expect(nextStatuses(status)).not.toContain("hired");
    }
    expect(nextStatuses("hired")).toEqual([]);
  });

  it("reopening a closed application is explicit", () => {
    expect(nextStatuses("rejected")).toEqual(["under_review"]);
    expect(isReopen("rejected", "under_review")).toBe(true);
    expect(isReopen("withdrawn", "under_review")).toBe(true);
    expect(isReopen("shortlisted", "under_review")).toBe(false);
  });
});

describe("applicant documents", () => {
  it("requires the extension and declared type to agree", () => {
    expect(recruitmentDocumentTypeOf("cv.pdf", "application/pdf")).toBe("application/pdf");
    expect(recruitmentDocumentTypeOf("cv.PDF", "")).toBe("application/pdf");
    expect(recruitmentDocumentTypeOf("photo.jpg", "image/jpg")).toBe("image/jpeg");
    expect(recruitmentDocumentTypeOf("cv.docx", DOCX)).toBe(DOCX);
    expect(recruitmentDocumentTypeOf("cv.pdf", "image/png")).toBeNull();
    expect(recruitmentDocumentTypeOf("cv.doc", "application/msword")).toBeNull();
    expect(recruitmentDocumentTypeOf("run.exe", "application/pdf")).toBeNull();
  });

  it("checks the stored bytes, not the name", () => {
    expect(recruitmentContentMatches(text("%PDF-1.7\n"), "application/pdf")).toBe(true);
    expect(recruitmentContentMatches(text("<html>"), "application/pdf")).toBe(false);
    expect(recruitmentContentMatches(bytes(0xff, 0xd8, 0xff, 0xe0), "image/jpeg")).toBe(true);
    expect(
      recruitmentContentMatches(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), "image/png"),
    ).toBe(true);
    const zip = (body: string) => new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...text(body)]);
    expect(recruitmentContentMatches(zip("[Content_Types].xml word/document.xml"), DOCX)).toBe(
      true,
    );
    // Another ZIP renamed to .docx is refused.
    expect(recruitmentContentMatches(zip("[Content_Types].xml xl/workbook.xml"), DOCX)).toBe(false);
  });
});

describe("application form definition (mirrors the database validator)", () => {
  it("accepts the default shape", () => {
    expect(formDefinitionSchema.safeParse(BASE_DEFINITION).success).toBe(true);
  });

  it("rejects unknown fields, duplicate keys and malformed questions", () => {
    expect(
      formDefinitionSchema.safeParse({
        ...BASE_DEFINITION,
        fields: { ...BASE_DEFINITION.fields, ssn: "required" },
      }).success,
    ).toBe(false);
    const key = newQuestionKey();
    const question = { key, type: "short_text", label: "Do you drive?", required: false };
    expect(
      formDefinitionSchema.safeParse({ ...BASE_DEFINITION, questions: [question, question] })
        .success,
    ).toBe(false);
    expect(
      formDefinitionSchema.safeParse({
        ...BASE_DEFINITION,
        questions: [{ ...question, type: "single_select" }],
      }).success,
    ).toBe(false);
    expect(
      formDefinitionSchema.safeParse({
        ...BASE_DEFINITION,
        questions: [{ ...question, options: ["a", "b"] }],
      }).success,
    ).toBe(false);
  });

  it("generates question keys the database accepts", () => {
    for (let index = 0; index < 20; index += 1)
      expect(newQuestionKey()).toMatch(/^q_[a-z0-9]{4,16}$/);
  });
});

describe("recruitment presentation helpers", () => {
  it("uses US and UK words", () => {
    expect(recruitmentTerms("en-US").resume).toBe("Résumé");
    expect(recruitmentTerms("en-GB").resume).toBe("CV");
    expect(recruitmentTerms("en-GB").postalCode).toBe("Postcode");
    expect(recruitmentTerms(null).postalCode).toBe("ZIP code");
    // UX1: licence spelling follows the agency's locale on shared journeys.
    expect(recruitmentTerms("en-US").licenses).toBe("Licenses");
    expect(recruitmentTerms("en-GB").licenses).toBe("Licences");
    expect(recruitmentTerms("en-GB").license).toBe("Licence");
    expect(recruitmentTerms("en-GB").licensesLower).toBe("licences");
    expect(recruitmentTerms(null).licensesLower).toBe("licenses");
  });

  it("slugifies to the public slug pattern", () => {
    expect(slugify("  Registered Nurse — Nights (ICU)  ")).toBe("registered-nurse-nights-icu");
    expect(slugify("Crème Brûlée Care")).toBe("creme-brulee-care");
    expect(slugify("x".repeat(80))).toHaveLength(63);
  });

  it("accepts only dark accents with white text contrast", () => {
    expect(accentColorIsAccessible("#00666c")).toBe(true);
    expect(accentColorIsAccessible("#0c1e46")).toBe(true);
    expect(accentColorIsAccessible("#ffeb3b")).toBe(false);
    expect(accentColorIsAccessible("red")).toBe(false);
  });
});

describe("recruitment errors and configuration", () => {
  it("maps the recruitment SQLSTATEs to safe public codes", () => {
    const cases: [string, string][] = [
      ["CHK01", "RECRUITMENT_PRIVACY_NOTICE_CHANGED"],
      ["CHK02", "RECRUITMENT_APPLICATION_INCOMPLETE"],
      ["CHK03", "RECRUITMENT_ADDRESS_IN_USE"],
      ["CHK04", "RECRUITMENT_PRIVACY_NOTICE_REQUIRED"],
      ["CHK05", "RECRUITMENT_CLOSING_DATE_PASSED"],
      ["CHK06", "RECRUITMENT_LEGAL_HOLD"],
      ["CHK07", "RECRUITMENT_PAGE_NOT_PUBLISHED"],
      ["CHK08", "RECRUITMENT_FORM_NOT_READY"],
      ["CHK09", "RECRUITMENT_OPENINGS_CHANGED"],
      ["CHK10", "RECRUITMENT_EXISTING_WORKER"],
    ];
    for (const [code, expected] of cases) {
      const error = normalizeError({ code, message: "internal detail: applicant@example.com" });
      expect(error.code).toBe(expected);
      expect(toPublicError(error).message).not.toContain("applicant@example.com");
    }
  });

  it("requires the intake email and password together", () => {
    const base = { NODE_ENV: "test" };
    expect(() =>
      parseServerEnv({ ...base, RECRUITMENT_INTAKE_EMAIL: "intake@example.com" }),
    ).toThrow();
    expect(() =>
      parseServerEnv({
        ...base,
        RECRUITMENT_INTAKE_EMAIL: "intake@example.com",
        RECRUITMENT_INTAKE_PASSWORD: "short",
      }),
    ).toThrow();
    expect(() =>
      parseServerEnv({
        ...base,
        RECRUITMENT_INTAKE_EMAIL: "intake@example.com",
        RECRUITMENT_INTAKE_PASSWORD: "p".repeat(32),
        RECRUITMENT_MAINTENANCE_SECRET: "s".repeat(32),
      }),
    ).not.toThrow();
  });
});
