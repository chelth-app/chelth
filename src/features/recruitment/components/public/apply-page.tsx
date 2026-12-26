import "server-only";

import Link from "next/link";
import { headers } from "next/headers";

import { BrandLogo } from "@/components/shared/brand-logo";
import {
  accentColorIsAccessible,
  COMPENSATION_PERIOD_LABELS,
  EMPLOYMENT_TYPE_LABELS,
  recruitmentTerms,
  SHIFT_PREFERENCE_LABELS,
} from "@/lib/domain/recruitment";
import { isSupportedLocale } from "@/lib/i18n/terminology";
import { logger } from "@/lib/logging";
import { NONCE_HEADER } from "@/lib/security/nonce";
import { getIntakeClient, isIntakeConfigured } from "@/lib/supabase/intake";

import { loadIntakeStateAction } from "../../intake-actions";
import { signFormTime } from "../../intake-session";
import { type PublicJob, type PublicPage, publicPageSchema } from "../../public-types";
import { ApplicationFlow } from "./application-flow";

const DEFAULT_ACCENT = "#00666c";

/** The published page for an agency (and opening), or null: never says why. */
export async function loadPublicPage(slug: string, jobSlug?: string): Promise<PublicPage | null> {
  if (!isIntakeConfigured()) return null;
  try {
    const intake = await getIntakeClient();
    const { data, error } = await intake.rpc("recruitment_intake_get_page", {
      p_slug: slug,
      ...(jobSlug ? { p_job_slug: jobSlug } : {}),
    });
    if (error || !data) return null;
    const page = publicPageSchema.safeParse(data);
    if (!page.success) {
      logger.error("Public recruitment page did not match the expected shape", {
        issues: page.error.issues.length,
      });
      return null;
    }
    return page.data;
  } catch (error) {
    logger.error("Public recruitment page failed to load", { error });
    return null;
  }
}

function formatPay(job: PublicJob, locale: string): string | null {
  if (job.compensation_min == null && job.compensation_max == null) return null;
  const money = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: job.compensation_currency ?? (locale === "en-GB" ? "GBP" : "USD"),
    maximumFractionDigits: job.compensation_period === "hour" ? 2 : 0,
  });
  const range =
    job.compensation_min != null && job.compensation_max != null
      ? `${money.format(job.compensation_min)} – ${money.format(job.compensation_max)}`
      : money.format((job.compensation_min ?? job.compensation_max) as number);
  const period = job.compensation_period
    ? ` ${COMPENSATION_PERIOD_LABELS[job.compensation_period as keyof typeof COMPENSATION_PERIOD_LABELS] ?? ""}`
    : "";
  return `${range}${period}`.trim();
}

function JobFacts({ job, locale }: { job: PublicJob; locale: string }) {
  const facts = [
    job.discipline_name,
    job.employment_types.map((type) => EMPLOYMENT_TYPE_LABELS[type]).join(", ") || null,
    job.locations,
    formatPay(job, locale),
  ].filter((value): value is string => Boolean(value));
  if (facts.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-600">
      {facts.map((fact) => (
        <li key={fact}>{fact}</li>
      ))}
    </ul>
  );
}

function Prose({ title, body }: { title: string; body: string | null }) {
  if (!body) return null;
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="font-display text-base font-semibold text-chelth-navy">{title}</h3>
      <p className="text-base whitespace-pre-line text-slate-700">{body}</p>
    </section>
  );
}

function Frame({
  agencyName,
  accent,
  nonce,
  logoSrc,
  children,
}: {
  agencyName: string | null;
  accent: string;
  nonce: string | undefined;
  /** Same-origin, published-only logo route; null ⇒ the accent bar. */
  logoSrc?: string | null;
  children: React.ReactNode;
}) {
  return (
    <div className="apply-page min-h-dvh bg-[#f7f9f8]">
      {/* The agency accent is a CSS variable in a nonce'd <style>: the strict
          CSP allows no inline style attributes. The value is validated in the
          database (#rrggbb) and again for contrast here. */}
      <style nonce={nonce}>{`.apply-page{--agency-accent:${accent};}`}</style>
      <header className="border-b border-[rgba(18,107,103,0.12)] bg-white">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-4 sm:px-6">
          {logoSrc ? (
            // eslint-disable-next-line @next/next/no-img-element -- same-origin, published-only route
            <img
              src={logoSrc}
              alt=""
              className="h-10 w-auto max-w-[200px] object-contain sm:h-12"
            />
          ) : (
            <span aria-hidden="true" className="h-8 w-1.5 rounded-full bg-[var(--agency-accent)]" />
          )}
          <p className="font-display text-lg font-semibold text-chelth-navy">
            {agencyName ?? "Job application"}
          </p>
        </div>
      </header>
      <main
        id="main-content"
        className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-10"
      >
        {children}
      </main>
      <footer className="mx-auto flex max-w-3xl items-center gap-2 px-4 pb-10 text-xs text-slate-500 sm:px-6">
        <span>Powered by</span>
        <BrandLogo variant="mark" height={20} />
        <span className="font-medium">CHELTH</span>
      </footer>
    </div>
  );
}

export async function ApplyPage({ slug, jobSlug }: { slug: string; jobSlug?: string }) {
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined;
  const page = await loadPublicPage(slug, jobSlug);

  if (!page || (jobSlug && !page.job)) {
    return (
      <Frame agencyName={null} accent={DEFAULT_ACCENT} nonce={nonce}>
        <section className="flex flex-col gap-3 rounded-xl border border-[rgba(18,107,103,0.14)] bg-white p-6">
          <h1 className="font-display text-2xl font-semibold text-chelth-navy">
            This application page is not available
          </h1>
          <p className="text-base text-slate-700">
            The link may be out of date, or the opening may have closed. Check the link with the
            agency that shared it.
          </p>
        </section>
      </Frame>
    );
  }

  const locale = page.locale && isSupportedLocale(page.locale) ? page.locale : "en-US";
  const terms = recruitmentTerms(locale);
  const accent =
    page.accent_color && accentColorIsAccessible(page.accent_color)
      ? page.accent_color
      : DEFAULT_ACCENT;
  const state = await loadIntakeStateAction({ slug, ...(jobSlug ? { jobSlug } : {}) });
  const job = page.job ?? null;
  const otherJobs = page.jobs.filter((item) => item.slug !== job?.slug);

  return (
    <Frame
      agencyName={page.agency_name}
      accent={accent}
      nonce={nonce}
      logoSrc={page.logo_version ? `/apply/${page.slug}/logo.png?v=${page.logo_version}` : null}
    >
      <section className="flex flex-col gap-3">
        {job ? (
          <Link
            href={`/apply/${page.slug}`}
            className="w-fit text-sm text-slate-600 underline underline-offset-4"
          >
            All openings at {page.agency_name}
          </Link>
        ) : null}
        <h1 className="font-display text-3xl font-semibold text-chelth-navy">
          {job ? job.title : (page.headline ?? `Work with ${page.agency_name}`)}
        </h1>
        {job ? <JobFacts job={job} locale={locale} /> : null}
        {!job && page.introduction ? (
          <p className="text-base whitespace-pre-line text-slate-700">{page.introduction}</p>
        ) : null}
        {job?.closes_on ? (
          <p className="text-sm text-slate-600">
            Applications close{" "}
            {new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(
              new Date(`${job.closes_on}T00:00:00Z`),
            )}
            .
          </p>
        ) : null}
      </section>

      {/* Only when the opening has details to show: never an empty card. */}
      {job &&
      (job.description ||
        job.required_experience ||
        job.qualifications ||
        job.shift_preferences.length > 0) ? (
        <section className="flex flex-col gap-4 rounded-xl border border-[rgba(18,107,103,0.14)] bg-white p-5 sm:p-6">
          <Prose title="About the role" body={job.description} />
          <Prose title="Experience" body={job.required_experience} />
          <Prose title="Qualifications" body={job.qualifications} />
          {job.shift_preferences.length > 0 ? (
            <p className="text-sm text-slate-600">
              Shifts:{" "}
              {job.shift_preferences
                .map(
                  (item) =>
                    SHIFT_PREFERENCE_LABELS[item as keyof typeof SHIFT_PREFERENCE_LABELS] ?? item,
                )
                .join(", ")}
            </p>
          ) : null}
        </section>
      ) : null}

      {!job && page.jobs.length > 0 ? (
        <section aria-labelledby="open-roles" className="flex flex-col gap-3">
          <h2 id="open-roles" className="font-display text-xl font-semibold text-chelth-navy">
            Open roles
          </h2>
          <ul className="flex flex-col gap-2">
            {otherJobs.map((item) => (
              <li key={item.slug}>
                <Link
                  href={`/apply/${page.slug}/${item.slug}`}
                  className="flex flex-col gap-1 rounded-xl border border-[rgba(18,107,103,0.14)] bg-white p-4 hover:border-[var(--agency-accent)]"
                >
                  <span className="font-display text-base font-semibold text-chelth-navy">
                    {item.title}
                  </span>
                  <JobFacts job={item} locale={locale} />
                </Link>
              </li>
            ))}
          </ul>
          <p className="text-sm text-slate-600">
            Don&apos;t see the right role? You can send a general application below.
          </p>
        </section>
      ) : null}

      <section className="rounded-xl border border-[rgba(18,107,103,0.14)] bg-white p-5 sm:p-6">
        {state.ok ? (
          <ApplicationFlow
            slug={page.slug}
            {...(job ? { jobSlug: job.slug } : {})}
            agencyName={page.agency_name}
            jobTitle={job?.title ?? null}
            form={page.form}
            privacyNotice={page.privacy_notice}
            privacyNoticeVersion={page.privacy_notice_version}
            consentVersion={page.consent_version}
            disciplines={page.disciplines}
            terms={terms}
            defaultCountry={locale === "en-GB" ? "GB" : "US"}
            initialState={state.data}
            signedStart={signFormTime()}
          />
        ) : (
          <p role="alert" className="text-base text-slate-700">
            Applications cannot be started right now. Please try again later.
          </p>
        )}
      </section>

      {page.contact_email || page.contact_phone ? (
        <section className="text-sm text-slate-600">
          Questions about applying? Contact {page.agency_name}
          {page.contact_email ? (
            <>
              {" "}
              at{" "}
              <a className="underline underline-offset-4" href={`mailto:${page.contact_email}`}>
                {page.contact_email}
              </a>
            </>
          ) : null}
          {page.contact_phone ? <> or call {page.contact_phone}</> : null}.
        </section>
      ) : null}
    </Frame>
  );
}
