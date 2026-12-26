/**
 * Supabase client for the PUBLIC recruitment intake only (/apply pages).
 * Not a privileged client:
 *
 * - anon key + the registered intake principal's own session
 *   (internal.recruitment_intake_principals, migration 20261020100200);
 * - that principal's application profile is suspended, so every tenant policy
 *   and staff RPC refuses it; it can call ONLY the recruitment_intake_* RPCs
 *   (each re-checks the principal) and upload to the paths those RPCs mint;
 * - it reads no tables directly: an applicant's own data is reached only
 *   through their session token, never by id.
 *
 * The session is kept in memory per server instance (no cookies) and renewed
 * shortly before it expires, so intake traffic does not sign in per request.
 */
import "server-only";

import { createServerClient } from "@supabase/ssr";

import { publicEnv } from "@/config/env.public";
import { serverEnv } from "@/config/env.server";
import type { Database } from "@/types/database.types";

type IntakeClient = ReturnType<typeof createServerClient<Database>>;

let cached: { client: IntakeClient; expiresAt: number } | null = null;
let pending: Promise<IntakeClient> | null = null;

export function isIntakeConfigured(): boolean {
  return Boolean(serverEnv.RECRUITMENT_INTAKE_EMAIL && serverEnv.RECRUITMENT_INTAKE_PASSWORD);
}

async function signIn(): Promise<IntakeClient> {
  const email = serverEnv.RECRUITMENT_INTAKE_EMAIL;
  const password = serverEnv.RECRUITMENT_INTAKE_PASSWORD;
  if (!email || !password) throw new Error("recruitment intake is not configured");
  // Same pattern as the scanner client (src/lib/supabase/scanner.ts): the
  // session lives in an in-memory cookie jar, never in a browser cookie.
  const jar = new Map<string, string>();
  const client = createServerClient<Database>(
    publicEnv.NEXT_PUBLIC_SUPABASE_URL,
    publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      auth: { persistSession: true, autoRefreshToken: false, detectSessionInUrl: false },
      cookies: {
        getAll: () => [...jar].map(([name, value]) => ({ name, value })),
        setAll: (cookiesToSet) => {
          for (const { name, value } of cookiesToSet) {
            if (value) jar.set(name, value);
            else jar.delete(name);
          }
        },
      },
    },
  );
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.session) throw new Error("recruitment intake sign-in failed");
  cached = { client, expiresAt: (data.session.expires_at ?? 0) * 1000 };
  return client;
}

/** The intake client, signing in again 2 minutes before the session expires. */
export async function getIntakeClient(): Promise<IntakeClient> {
  if (cached && cached.expiresAt - Date.now() > 120_000) return cached.client;
  pending ??= signIn().finally(() => {
    pending = null;
  });
  return pending;
}

/** Drops the cached session (e.g. after the principal was revoked). */
export function resetIntakeClient(): void {
  cached = null;
}
