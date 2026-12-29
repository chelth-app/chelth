import { describe, expect, it } from "vitest";

import { buildInvitationUrl } from "@/features/organisations/invitation-url";
import { AppBaseUrlError, buildAppUrl, parseAppBaseUrl } from "@/lib/security/app-base-url";

/*
 * P0-E9-4A.3-SEC1: the trusted application origin and the links built on it.
 * Letters refer to the SEC1 test plan (section 6).
 */

const TOKEN = "Abc_DEF-0123456789abcdefghijklmnopqrstuvwxy"; // fictional, 43 base64url chars

function problemOf(raw: string | undefined, env: Parameters<typeof parseAppBaseUrl>[1]) {
  try {
    parseAppBaseUrl(raw, env);
    return "accepted";
  } catch (error) {
    expect(error).toBeInstanceOf(AppBaseUrlError);
    return (error as AppBaseUrlError).problem;
  }
}

describe("parseAppBaseUrl", () => {
  it("A. accepts the production origin", () => {
    expect(parseAppBaseUrl("https://app.chelth.com", "production")).toBe("https://app.chelth.com");
    expect(parseAppBaseUrl("https://APP.Chelth.com:443", "production")).toBe(
      "https://app.chelth.com",
    );
    expect(parseAppBaseUrl("https://preview-123.chelth.dev", "preview")).toBe(
      "https://preview-123.chelth.dev",
    );
  });

  it("B. accepts an explicitly configured loopback origin only in development and test", () => {
    expect(parseAppBaseUrl("http://localhost:3100", "test")).toBe("http://localhost:3100");
    expect(parseAppBaseUrl("http://127.0.0.1:3000", "development")).toBe("http://127.0.0.1:3000");
    expect(parseAppBaseUrl("http://[::1]:3000", "development")).toBe("http://[::1]:3000");
    expect(problemOf("http://localhost:3000", "production")).toBe("loopback");
    expect(problemOf("https://localhost:3000", "preview")).toBe("loopback");
    // http is never accepted for a non-loopback host, even locally.
    expect(problemOf("http://192.168.1.20:3000", "development")).toBe("insecure");
    expect(problemOf("http://app.chelth.com", "production")).toBe("insecure");
    expect(problemOf("http://preview.chelth.dev", "preview")).toBe("insecure");
  });

  it("C. treats trailing slashes consistently", () => {
    for (const raw of [
      "https://app.chelth.com/",
      "https://app.chelth.com//",
      " https://app.chelth.com/ ",
    ]) {
      expect(parseAppBaseUrl(raw, "production")).toBe("https://app.chelth.com");
    }
  });

  it("D. refuses a missing value (no default host)", () => {
    expect(problemOf(undefined, "production")).toBe("missing");
    expect(problemOf("", "test")).toBe("missing");
    expect(problemOf("   ", "development")).toBe("missing");
  });

  it("E. refuses malformed values", () => {
    for (const raw of [
      "app.chelth.com",
      "https://",
      "not a url",
      "https://app.chelth.com\\evil",
      "https://app\u0000.chelth.com",
    ]) {
      expect(problemOf(raw, "production")).toMatch(/malformed|scheme/);
    }
  });

  it("F. refuses other schemes", () => {
    for (const raw of [
      "javascript:alert(1)",
      "ftp://app.chelth.com",
      "file:///etc/passwd",
      "data:text/html,x",
    ]) {
      expect(problemOf(raw, "production")).toBe("scheme");
    }
  });

  it("G. refuses embedded credentials", () => {
    expect(problemOf("https://user:pass@app.chelth.com", "production")).toBe("credentials");
    expect(problemOf("https://user@app.chelth.com", "production")).toBe("credentials");
    expect(problemOf("http://user:pass@localhost:3100", "test")).toBe("credentials");
  });

  it("H. refuses base paths, queries and fragments", () => {
    expect(problemOf("https://app.chelth.com/app", "production")).toBe("path");
    expect(problemOf("https://app.chelth.com/a/b/", "production")).toBe("path");
    expect(problemOf("https://app.chelth.com?next=x", "production")).toBe("query");
    expect(problemOf("https://app.chelth.com/?", "production")).toBe("query");
    expect(problemOf("https://app.chelth.com#x", "production")).toBe("fragment");
    expect(problemOf("https://app.chelth.com/#", "production")).toBe("fragment");
  });

  it("never echoes the configured value in its message", () => {
    try {
      parseAppBaseUrl("https://secret-user:secret-pass@app.chelth.com", "production");
    } catch (error) {
      expect(String((error as Error).message)).not.toContain("secret");
      expect(String((error as Error).message)).toContain("APP_BASE_URL");
    }
  });
});

describe("buildAppUrl", () => {
  const origin = "https://app.chelth.com";

  it("builds same-origin URLs", () => {
    expect(buildAppUrl(origin, "/apply/harbour-care")).toBe(
      "https://app.chelth.com/apply/harbour-care",
    );
  });

  it("M. refuses absolute, protocol-relative and backslash paths", () => {
    for (const path of [
      "https://evil.example/invite/x",
      "//evil.example/invite/x",
      "/\\evil.example",
      "\\\\evil.example",
      "evil.example/invite",
      "/invite/\u0000x",
      "/invite/ x",
    ]) {
      expect(() => buildAppUrl(origin, path)).toThrow();
    }
  });
});

describe("buildInvitationUrl", () => {
  it("N. puts the token, unchanged, on /invite/ of the trusted origin", () => {
    const url = buildInvitationUrl("https://app.chelth.com", TOKEN);
    expect(url).toBe(`https://app.chelth.com/invite/${TOKEN}`);
    const parsed = new URL(url);
    expect(parsed.origin).toBe("https://app.chelth.com");
    expect(decodeURIComponent(parsed.pathname.slice("/invite/".length))).toBe(TOKEN);
    expect(buildInvitationUrl("http://localhost:3100", TOKEN)).toBe(
      `http://localhost:3100/invite/${TOKEN}`,
    );
  });

  it("M. refuses tokens that are not the issued format, without echoing them", () => {
    for (const token of [
      "//evil.example",
      "../../evil",
      "https://evil.example",
      `${TOKEN}?x=1`,
      `${TOKEN}#x`,
      "",
      TOKEN.slice(1),
    ]) {
      expect(() => buildInvitationUrl("https://app.chelth.com", token)).toThrow(
        /^Invitation token has an unexpected format\.$/,
      );
    }
  });
});
