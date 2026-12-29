/**
 * Validated server-only environment.
 *
 * `server-only` makes any import of this module from a Client Component a
 * build error, so secrets defined here cannot reach browser bundles.
 */
import "server-only";

import { parseServerEnv, type ServerEnv } from "./env.server.schema";

export const serverEnv: ServerEnv = parseServerEnv({
  LOG_LEVEL: process.env.LOG_LEVEL,
  SENTRY_DSN: process.env.SENTRY_DSN,
  EMAIL_PROVIDER: process.env.EMAIL_PROVIDER,
  RESEND_API_KEY: process.env.RESEND_API_KEY,
  EMAIL_FROM: process.env.EMAIL_FROM,
  APP_BASE_URL: process.env.APP_BASE_URL,
  NOTIFICATION_DISPATCH_SECRET: process.env.NOTIFICATION_DISPATCH_SECRET,
  NOTIFICATION_WORKER_DATABASE_URL: process.env.NOTIFICATION_WORKER_DATABASE_URL,
  MALWARE_SCAN_PROVIDER: process.env.MALWARE_SCAN_PROVIDER,
  MALWARE_SCAN_API_KEY: process.env.MALWARE_SCAN_API_KEY,
  DOCUMENT_SCAN_DISPATCH_SECRET: process.env.DOCUMENT_SCAN_DISPATCH_SECRET,
  DOCUMENT_SCANNER_EMAIL: process.env.DOCUMENT_SCANNER_EMAIL,
  DOCUMENT_SCANNER_PASSWORD: process.env.DOCUMENT_SCANNER_PASSWORD,
  RECRUITMENT_INTAKE_EMAIL: process.env.RECRUITMENT_INTAKE_EMAIL,
  RECRUITMENT_INTAKE_PASSWORD: process.env.RECRUITMENT_INTAKE_PASSWORD,
  RECRUITMENT_MAINTENANCE_SECRET: process.env.RECRUITMENT_MAINTENANCE_SECRET,
});
