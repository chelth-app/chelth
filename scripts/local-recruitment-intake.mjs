#!/usr/bin/env node
/**
 * LOCAL DEVELOPMENT ONLY — creates and registers the recruitment intake
 * principal (P0-E9-4A.3) and prints the server env lines for .env.local:
 *
 *   npm run dev:recruitment-intake
 *
 * The intake principal is a dedicated, SUSPENDED profile registered in
 * internal.recruitment_intake_principals; the public /apply flow signs in as
 * it from the server only. It is not a service-role key and holds no
 * organisation membership. Production registers its own principal by an
 * operator (docs/security/RECRUITMENT_DATA_PROTECTION.md).
 *
 * Refuses to run against anything but the local stack.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";

const status = JSON.parse(
  execFileSync("supabase", ["status", "-o", "json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }),
);
const local = (url) => ["127.0.0.1", "localhost"].includes(new URL(url).hostname);
if (!local(status.API_URL) || !local(status.DB_URL)) {
  console.error("local-recruitment-intake: refusing to run against a non-local stack");
  process.exit(1);
}

const email = process.env.RECRUITMENT_INTAKE_EMAIL ?? "recruitment-intake@local.chelth.test";
const password = process.env.RECRUITMENT_INTAKE_PASSWORD ?? randomBytes(24).toString("base64url");
const maintenance = randomBytes(32).toString("base64url");

const client = createClient(status.API_URL, status.ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const sql = postgres(status.DB_URL, { max: 1 });
try {
  const [existing] = await sql`select id from auth.users where email = ${email}`;
  if (existing && !process.env.RECRUITMENT_INTAKE_PASSWORD) {
    // Reuse the account with a fresh password (local only).
    await sql`update auth.users set encrypted_password = extensions.crypt(${password}, extensions.gen_salt('bf'))
              where id = ${existing.id}`;
  } else if (!existing) {
    const { error } = await client.auth.signUp({
      email,
      password,
      options: { data: { display_name: "Recruitment intake (local)" } },
    });
    if (error) throw error;
  }
  const [user] = await sql`
    update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now())
    where email = ${email} returning id`;
  if (!user) throw new Error("intake user was not created");
  await sql`select internal.register_recruitment_intake(${user.id}::uuid, 'local development intake')`;

  const { error: signInError } = await client.auth.signInWithPassword({ email, password });
  if (signInError) throw signInError;
  const { data, error } = await client.rpc("recruitment_intake_get_page", {
    p_slug: "local-check",
  });
  if (error) throw error;
  if (data !== null) throw new Error("unexpected page for a probe slug");
  await client.auth.signOut({ scope: "local" });

  console.error("local-recruitment-intake: registered. Add these lines to .env.local:");
  console.log(`RECRUITMENT_INTAKE_EMAIL=${email}`);
  console.log(`RECRUITMENT_INTAKE_PASSWORD=${password}`);
  console.log(`RECRUITMENT_MAINTENANCE_SECRET=${maintenance}`);
} finally {
  await sql.end();
}
