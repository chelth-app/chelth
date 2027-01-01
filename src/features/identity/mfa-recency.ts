/**
 * P0-SEC2: how recently this session verified an authenticator.
 *
 * Supabase Auth records each authentication method in the access token's
 * `amr` claim with the time it was used. Changing authenticators requires a
 * TOTP verification within RECENT_MFA_SECONDS, not just an AAL2 session that
 * may be hours old. The database re-checks this (15 minutes) before it
 * records the change.
 */
export const RECENT_MFA_SECONDS = 10 * 60;

export type AuthenticationMethod = { method: string; timestamp: number };

/** Supabase returns timestamped entries; bare RFC 8176 strings carry no time and never count. */
export type AmrClaim = readonly (string | AuthenticationMethod)[];

/** Epoch seconds of the latest TOTP verification, or null when there is none. */
export function lastTotpVerification(methods: AmrClaim): number | null {
  let latest: number | null = null;
  for (const entry of methods) {
    if (typeof entry === "string") continue;
    if (entry.method !== "totp" || !Number.isFinite(entry.timestamp)) continue;
    if (latest === null || entry.timestamp > latest) latest = entry.timestamp;
  }
  return latest;
}

export function hasRecentTotpVerification(
  methods: AmrClaim,
  nowMs: number = Date.now(),
  windowSeconds: number = RECENT_MFA_SECONDS,
): boolean {
  const latest = lastTotpVerification(methods);
  if (latest === null) return false;
  const ageSeconds = nowMs / 1000 - latest;
  // A small negative age (clock skew) still counts as recent.
  return ageSeconds >= -60 && ageSeconds <= windowSeconds;
}
