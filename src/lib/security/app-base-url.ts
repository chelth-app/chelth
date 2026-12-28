/**
 * Trusted application origin (P0-E9-4A.3-SEC1).
 *
 * Links that leave the application (invitation emails, copied invitation
 * links, public recruitment links) must point at the configured
 * APP_BASE_URL, never at a host taken from the request (Origin, Host,
 * X-Forwarded-Host, X-Forwarded-Proto). This module is pure: it validates a
 * configured value and builds same-origin URLs. The server-only accessor that
 * reads the environment is ./trusted-app-origin.ts.
 *
 * Error messages never include the configured value.
 */
import type { AppEnvironment } from "@/config/env.schema";

export type AppBaseUrlProblem =
  | "missing"
  | "malformed"
  | "scheme"
  | "credentials"
  | "path"
  | "query"
  | "fragment"
  | "insecure"
  | "loopback";

const GUIDANCE =
  "Set APP_BASE_URL to the application's origin only, e.g. https://app.chelth.com " +
  "(https; no path, query, fragment or credentials; http://localhost:<port> only in development or test).";

const DESCRIPTIONS: Record<AppBaseUrlProblem, string> = {
  missing: "APP_BASE_URL is not set.",
  malformed: "APP_BASE_URL is not a valid absolute URL.",
  scheme: "APP_BASE_URL must use https (or http for a local origin).",
  credentials: "APP_BASE_URL must not contain a username or password.",
  path: "APP_BASE_URL must not contain a path.",
  query: "APP_BASE_URL must not contain a query string.",
  fragment: "APP_BASE_URL must not contain a fragment.",
  insecure: "APP_BASE_URL must use https outside local development and tests.",
  loopback: "APP_BASE_URL must not be a local address in preview or production.",
};

export class AppBaseUrlError extends Error {
  override readonly name = "AppBaseUrlError";
  readonly problem: AppBaseUrlProblem;

  constructor(problem: AppBaseUrlProblem) {
    super(`${DESCRIPTIONS[problem]} ${GUIDANCE}`);
    this.problem = problem;
  }
}

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
const LOCAL_ENVIRONMENTS: ReadonlySet<AppEnvironment> = new Set(["development", "test"]);
// Whitespace, control characters and backslashes are never part of a valid
// configured origin; URL parsers silently normalise some of them.
const UNSAFE_CHARACTERS = /[\s\u0000-\u001f\u007f\\]/;

/**
 * Validates a configured base URL and returns its canonical origin (scheme,
 * lower-case host, explicit non-default port; no trailing slash).
 *
 * Throws AppBaseUrlError; never falls back to another host.
 */
export function parseAppBaseUrl(raw: string | undefined, appEnv: AppEnvironment): string {
  const value = raw?.trim();
  if (!value) throw new AppBaseUrlError("missing");
  if (UNSAFE_CHARACTERS.test(value)) throw new AppBaseUrlError("malformed");
  // URL drops an empty "?" or "#", so check the raw text too.
  if (value.includes("#")) throw new AppBaseUrlError("fragment");
  if (value.includes("?")) throw new AppBaseUrlError("query");

  let url: URL;
  try {
    url = new URL(value.replace(/\/+$/, ""));
  } catch {
    throw new AppBaseUrlError("malformed");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new AppBaseUrlError("scheme");
  if (!url.hostname) throw new AppBaseUrlError("malformed");
  if (url.username || url.password) throw new AppBaseUrlError("credentials");
  if (url.pathname !== "/") throw new AppBaseUrlError("path");

  const loopback = LOOPBACK_HOSTNAMES.has(url.hostname);
  const local = LOCAL_ENVIRONMENTS.has(appEnv);
  if (loopback && !local) throw new AppBaseUrlError("loopback");
  if (url.protocol === "http:" && !(loopback && local)) throw new AppBaseUrlError("insecure");
  return url.origin;
}

/**
 * Builds an absolute URL for an application path on a trusted origin. The
 * path must be a single-slash absolute path; anything that could change the
 * destination (absolute or protocol-relative URLs, backslashes, control
 * characters) is refused, and the result is checked to stay on `origin`.
 */
export function buildAppUrl(origin: string, path: string): string {
  if (!path.startsWith("/") || path.startsWith("//") || UNSAFE_CHARACTERS.test(path)) {
    throw new Error("Application URL path must be a same-origin absolute path.");
  }
  const url = new URL(path, `${origin}/`);
  if (url.origin !== origin) {
    throw new Error("Application URL path must stay on the configured origin.");
  }
  return url.href;
}
