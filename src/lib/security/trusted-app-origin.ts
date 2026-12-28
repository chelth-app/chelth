/**
 * Server-only accessor for the trusted application origin (P0-E9-4A.3-SEC1).
 *
 * Reads APP_BASE_URL from the validated server environment and the
 * application environment from NEXT_PUBLIC_APP_ENV. It never reads request
 * headers.
 */
import "server-only";

import { publicEnv } from "@/config/env.public";
import { serverEnv } from "@/config/env.server";
import { AppError } from "@/lib/errors";

import { AppBaseUrlError, parseAppBaseUrl } from "./app-base-url";

/**
 * The configured origin, or an AppError("INTERNAL") whose log-only message
 * tells the operator what to fix. Users see the generic internal error.
 */
export function trustedAppOrigin(): string {
  try {
    return parseAppBaseUrl(serverEnv.APP_BASE_URL, publicEnv.NEXT_PUBLIC_APP_ENV);
  } catch (error) {
    if (error instanceof AppBaseUrlError) {
      throw new AppError("INTERNAL", {
        internalMessage: `Trusted application URL unavailable: ${error.message}`,
        context: { configProblem: error.problem },
      });
    }
    throw error;
  }
}

/** For pages that show a link when one is available and a notice otherwise. */
export function trustedAppOriginOrNull(): string | null {
  try {
    return parseAppBaseUrl(serverEnv.APP_BASE_URL, publicEnv.NEXT_PUBLIC_APP_ENV);
  } catch {
    return null;
  }
}
