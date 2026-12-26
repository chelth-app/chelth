import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("@/config/env.server", () => ({
  serverEnv: { RECRUITMENT_INTAKE_PASSWORD: "unit-test-intake-password-0123456789" },
}));
vi.mock("@/config/env.public", () => ({ publicEnv: { NEXT_PUBLIC_APP_ENV: "test" } }));
vi.mock("@/lib/email", () => ({ getEmailSender: vi.fn() }));

const { checkFormTime, signFormTime } = await import("@/features/recruitment/intake-session");

describe("public application form timing (bot friction, P0-E9-4A.3)", () => {
  const start = Date.UTC(2030, 0, 1, 12, 0, 0);

  it("accepts a human-paced submission of a form it signed", () => {
    expect(checkFormTime(signFormTime(start), start + 10_000)).toBe("ok");
  });

  it("flags submissions faster than a person can type", () => {
    expect(checkFormTime(signFormTime(start), start + 500)).toBe("too_fast");
  });

  it("refuses forged, altered, future and stale timestamps", () => {
    const signed = signFormTime(start);
    const [, mac] = signed.split(".");
    expect(checkFormTime(`${start - 60_000}.${mac}`, start + 10_000)).toBe("invalid");
    expect(checkFormTime("not-a-token", start)).toBe("invalid");
    expect(checkFormTime(`${start}.${"0".repeat(64)}`, start + 10_000)).toBe("invalid");
    expect(checkFormTime(signed, start - 1_000)).toBe("invalid");
    expect(checkFormTime(signed, start + 7 * 60 * 60 * 1000)).toBe("invalid");
  });
});
