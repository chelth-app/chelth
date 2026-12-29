/**
 * A state-changing request (an upload, an audited download) must come from
 * this origin: the Origin header when present, otherwise the browser's
 * Sec-Fetch-Site. Route Handlers do not get the Server Action origin check.
 */
export function isSameOriginRequest(request: Request): boolean {
  const own = new URL(request.url).origin;
  const origin = request.headers.get("origin");
  if (origin) return origin === own;
  return request.headers.get("sec-fetch-site") === "same-origin";
}
