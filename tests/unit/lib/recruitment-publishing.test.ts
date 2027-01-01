import { describe, expect, it } from "vitest";

import {
  closingDateAllows,
  openingAvailability,
  openingPublishBlockers,
  recruitmentReadiness,
} from "@/lib/domain/recruitment";

/* P0-REC-UX2: availability and readiness derived from persisted state. */

const NOW = new Date("2027-01-10T09:00:00Z");

describe("closingDateAllows", () => {
  it("mirrors internal.recruitment_job_accepting (closing day honoured to UTC−12)", () => {
    expect(closingDateAllows(null, NOW)).toBe(true);
    expect(closingDateAllows("2027-01-10", NOW)).toBe(true);
    expect(closingDateAllows("2027-01-09", new Date("2027-01-10T11:59:59Z"))).toBe(true);
    expect(closingDateAllows("2027-01-09", new Date("2027-01-10T12:00:00Z"))).toBe(false);
    expect(closingDateAllows("2027-01-08", NOW)).toBe(false);
    expect(closingDateAllows("not-a-date", NOW)).toBe(false);
  });
});

describe("openingAvailability", () => {
  const published = { status: "published" as const, closes_on: null };
  it("separates lifecycle status from what applicants experience", () => {
    expect(openingAvailability({ status: "draft", closes_on: null }, true, NOW)).toBe("draft");
    expect(openingAvailability(published, true, NOW)).toBe("accepting");
    expect(openingAvailability(published, false, NOW)).toBe("paused");
    expect(openingAvailability({ status: "closed", closes_on: null }, true, NOW)).toBe("closed");
    expect(openingAvailability({ status: "archived", closes_on: null }, true, NOW)).toBe(
      "archived",
    );
  });
  it("treats a published opening past its closing date as closed, page or not", () => {
    const expired = { status: "published" as const, closes_on: "2027-01-01" };
    expect(openingAvailability(expired, true, NOW)).toBe("closed");
    expect(openingAvailability(expired, false, NOW)).toBe("closed");
  });
  it("a closed opening stays closed when the page is republished", () => {
    expect(openingAvailability({ status: "closed", closes_on: null }, false, NOW)).toBe("closed");
    expect(openingAvailability({ status: "closed", closes_on: null }, true, NOW)).toBe("closed");
  });
});

describe("openingPublishBlockers", () => {
  const today = "2027-01-10";
  const ready = { is_published: true, privacy_notice: "Notice" };
  it("is empty when the opening can be published", () => {
    expect(openingPublishBlockers({ page: ready, formReady: true, closesOn: null, today })).toEqual(
      [],
    );
  });
  it("names an unpublished page", () => {
    expect(
      openingPublishBlockers({
        page: { is_published: false, privacy_notice: "Notice" },
        formReady: true,
        closesOn: null,
        today,
      }),
    ).toEqual(["page_not_published"]);
  });
  it("names a page without its privacy notice, and no page at all", () => {
    const expected = ["page_not_configured", "page_not_published"];
    expect(
      openingPublishBlockers({
        page: { is_published: false, privacy_notice: null },
        formReady: true,
        closesOn: null,
        today,
      }),
    ).toEqual(expected);
    expect(openingPublishBlockers({ page: null, formReady: true, closesOn: null, today })).toEqual(
      expected,
    );
  });
  it("names a missing form and a passed closing date", () => {
    expect(
      openingPublishBlockers({ page: ready, formReady: false, closesOn: "2027-01-09", today }),
    ).toEqual(["form_not_ready", "closing_date_passed"]);
    expect(
      openingPublishBlockers({ page: ready, formReady: true, closesOn: today, today }),
    ).toEqual([]);
  });
});

describe("recruitmentReadiness", () => {
  const page = { is_published: false, privacy_notice: null, published_at: null };
  it("starts with only the default form ready", () => {
    const result = recruitmentReadiness({ formReady: true, page, jobs: [], now: NOW });
    expect(result.steps.map((step) => [step.key, step.done])).toEqual([
      ["form", true],
      ["page_configured", false],
      ["page_published", false],
      ["opening_accepting", false],
    ]);
    expect(result.complete).toBe(false);
    expect(result.completedOnce).toBe(false);
  });
  it("does not count an opening published while the page is not", () => {
    const result = recruitmentReadiness({
      formReady: true,
      page: { ...page, privacy_notice: "Notice" },
      jobs: [{ status: "published", closes_on: null, published_at: "2027-01-09T00:00:00Z" }],
      now: NOW,
    });
    expect(result.steps.find((step) => step.key === "opening_accepting")?.done).toBe(false);
    expect(result.completedOnce).toBe(false);
  });
  it("is complete once everything is live", () => {
    const result = recruitmentReadiness({
      formReady: true,
      page: { is_published: true, privacy_notice: "Notice", published_at: "2027-01-09T00:00:00Z" },
      jobs: [{ status: "published", closes_on: null, published_at: "2027-01-09T00:00:00Z" }],
      now: NOW,
    });
    expect(result.complete).toBe(true);
    expect(result.completedOnce).toBe(true);
  });
  it("stays hidden after setup even if recruitment later becomes unavailable", () => {
    const result = recruitmentReadiness({
      formReady: true,
      page: {
        is_published: false,
        privacy_notice: "Notice",
        published_at: "2027-01-09T00:00:00Z",
      },
      jobs: [{ status: "published", closes_on: null, published_at: "2027-01-09T00:00:00Z" }],
      now: NOW,
    });
    expect(result.complete).toBe(false);
    expect(result.completedOnce).toBe(true);
  });
});
