import "server-only";

import type { Route } from "next";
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

/** Decorative fact icons (1.8 stroke, the Chelth icon weight); the text carries the meaning. */
function FactIcon({ name }: { name: "role" | "type" | "place" | "pay" | "date" }) {
  const paths: Record<typeof name, React.ReactNode> = {
    role: (
      <>
        <rect x="3.5" y="7" width="17" height="12.5" rx="2" />
        <path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7M3.5 12.5h17" />
      </>
    ),
    type: (
      <>
        <circle cx="12" cy="12" r="8.5" />
        <path d="M12 7.5V12l3 2" />
      </>
    ),
    place: (
      <>
        <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" />
        <circle cx="12" cy="10" r="2.3" />
      </>
    ),
    pay: (
      <>
        <rect x="3" y="6.5" width="18" height="11" rx="2" />
        <circle cx="12" cy="12" r="2.4" />
      </>
    ),
    date: (
      <>
        <rect x="3.5" y="5" width="17" height="15" rx="2" />
        <path d="M3.5 9.5h17M8 3.5V6.5M16 3.5V6.5" />
      </>
    ),
  };
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className="size-4 shrink-0 text-slate-500"
    >
      {paths[name]}
    </svg>
  );
}

function jobFacts(job: PublicJob, locale: string) {
  return [
    { icon: "role" as const, text: job.discipline_name },
    {
      icon: "type" as const,
      text: job.employment_types.map((type) => EMPLOYMENT_TYPE_LABELS[type]).join(", ") || null,
    },
    { icon: "place" as const, text: job.locations },
    { icon: "pay" as const, text: formatPay(job, locale) },
  ].filter((fact): fact is { icon: "role" | "type" | "place" | "pay"; text: string } =>
    Boolean(fact.text),
  );
}

function JobFacts({
  job,
  locale,
  size = "sm",
}: {
  job: PublicJob;
  locale: string;
  size?: "sm" | "md";
}) {
  const facts = jobFacts(job, locale);
  if (facts.length === 0) return null;
  return (
    <ul
      className={
        size === "md"
          ? "flex flex-wrap gap-x-5 gap-y-2 text-[15px] text-slate-700"
          : "flex flex-wrap gap-x-4 gap-y-1.5 text-sm text-slate-700"
      }
    >
      {facts.map((fact) => (
        <li key={fact.icon} className="flex min-w-0 items-center gap-1.5">
          <FactIcon name={fact.icon} />
          <span className="break-words">{fact.text}</span>
        </li>
      ))}
    </ul>
  );
}

function closesOn(job: PublicJob, locale: string): string | null {
  if (!job.closes_on) return null;
  return new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(
    new Date(`${job.closes_on}T00:00:00Z`),
  );
}

function Prose({ title, body }: { title: string; body: string | null }) {
  if (!body) return null;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-display text-lg font-semibold text-chelth-navy">{title}</h3>
      <p className="max-w-[68ch] text-base leading-7 whitespace-pre-line text-slate-700">{body}</p>
    </section>
  );
}

/** Accent button: the agency colour is validated for white text (>= 4.5:1). */
const ACCENT_BUTTON =
  "inline-flex min-h-12 items-center justify-center rounded-lg bg-[var(--agency-accent)] px-5 text-base font-semibold text-white shadow-[0_1px_2px_rgba(13,47,66,0.12)] hover:brightness-110 focus-visible:outline-offset-2";
const QUIET_BUTTON =
  "inline-flex min-h-12 items-center justify-center rounded-lg border border-[rgba(13,47,66,0.22)] bg-white px-5 text-base font-semibold text-chelth-navy hover:bg-[#f3f6f5]";

function AgencyMark({
  agencyName,
  logoSrc,
}: {
  agencyName: string | null;
  logoSrc?: string | null;
}) {
  if (logoSrc) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- same-origin, published-only route
      <img
        src={logoSrc}
        alt=""
        className="h-10 w-auto max-w-[150px] shrink-0 object-contain sm:h-12 sm:max-w-[220px]"
      />
    );
  }
  // No logo uploaded: a monogram in the agency colour, never a stretched placeholder.
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-10 shrink-0 items-center justify-center rounded-lg bg-[var(--agency-accent)] font-display text-lg font-bold text-white sm:size-12 sm:text-xl"
    >
      {(agencyName ?? "").trim().charAt(0).toUpperCase()}
    </span>
  );
}

function Frame({
  agencyName,
  accent,
  nonce,
  logoSrc,
  homeHref,
  privacyNotice,
  contact,
  children,
}: {
  agencyName: string | null;
  accent: string;
  nonce: string | undefined;
  /** Same-origin, published-only logo route; null ⇒ a monogram tile. */
  logoSrc?: string | null;
  homeHref?: Route;
  privacyNotice?: string | null;
  contact?: { email: string | null; phone: string | null };
  children: React.ReactNode;
}) {
  const brand = (
    <>
      {/* An unknown page has no agency: no placeholder tile, just the text. */}
      {agencyName || logoSrc ? (
        <AgencyMark agencyName={agencyName} logoSrc={logoSrc ?? null} />
      ) : null}
      {/* An uploaded logo usually carries the name already: keep it for
          assistive technology only, rather than printing it twice. */}
      <span
        className={
          logoSrc
            ? "sr-only"
            : "min-w-0 font-display text-[17px] leading-6 font-semibold break-words text-chelth-navy sm:text-lg"
        }
      >
        {agencyName ?? "Job application"}
      </span>
    </>
  );
  return (
    <div className="apply-page flex min-h-dvh flex-col bg-[#f6f8f7]">
      {/* The agency accent is a CSS variable in a nonce'd <style>: the strict
          CSP allows no inline style attributes. The value is validated in the
          database (#rrggbb) and again for contrast here. */}
      <style nonce={nonce}>
        {`.apply-page{--agency-accent:${accent};}` +
          // Primary actions inside the application use the same (contrast-checked) accent.
          `.apply-page .bg-primary,.apply-page .hover\\:bg-primary-hover:hover{background-color:var(--agency-accent);}` +
          `.apply-page .hover\\:bg-primary-hover:hover{filter:brightness(1.1);}`}
      </style>
      <header className="border-b border-[rgba(13,47,66,0.08)] bg-white">
        <span aria-hidden="true" className="block h-1 bg-[var(--agency-accent)]" />
        <div className="mx-auto flex w-full max-w-5xl items-center gap-3 px-4 py-4 sm:px-8 sm:py-5">
          {homeHref ? (
            <Link href={homeHref} className="flex min-w-0 items-center gap-3 rounded-md">
              {brand}
            </Link>
          ) : (
            <div className="flex min-w-0 items-center gap-3">{brand}</div>
          )}
        </div>
      </header>
      <main
        id="main-content"
        className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-10 px-4 py-8 sm:gap-12 sm:px-8 sm:py-12"
      >
        {children}
      </main>
      <footer className="border-t border-[rgba(13,47,66,0.08)] bg-white">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 py-6 text-sm text-slate-600 sm:px-8">
          {contact && (contact.email || contact.phone) ? (
            <p>
              Questions about applying? Contact {agencyName}
              {contact.email ? (
                <>
                  {" "}
                  at{" "}
                  <a
                    className="font-medium text-chelth-navy underline underline-offset-4"
                    href={`mailto:${contact.email}`}
                  >
                    {contact.email}
                  </a>
                </>
              ) : null}
              {contact.phone ? (
                <>
                  {contact.email ? " or call " : " on "}
                  <a
                    className="font-medium text-chelth-navy underline underline-offset-4"
                    href={`tel:${contact.phone.replace(/[^\d+]/g, "")}`}
                  >
                    {contact.phone}
                  </a>
                </>
              ) : null}
              .
            </p>
          ) : null}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            {privacyNotice ? (
              <details className="max-w-2xl">
                <summary className="min-h-11 cursor-pointer content-center font-medium text-chelth-navy">
                  Privacy notice
                </summary>
                <p className="mt-2 whitespace-pre-line text-slate-700">{privacyNotice}</p>
              </details>
            ) : (
              <span />
            )}
            <p className="flex min-h-11 items-center gap-2 text-xs text-slate-500">
              <span>Powered by</span>
              <BrandLogo variant="mark" height={18} />
              <span className="font-medium tracking-wide">CHELTH</span>
            </p>
          </div>
        </div>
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
        <section className="flex max-w-2xl flex-col gap-3 rounded-xl border border-[rgba(13,47,66,0.10)] bg-white p-6 sm:p-8">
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
  const home = `/apply/${page.slug}` as Route;

  const flow = state.ok ? (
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
  );

  const frameProps = {
    agencyName: page.agency_name,
    accent,
    nonce,
    logoSrc: page.logo_version ? `/apply/${page.slug}/logo.png?v=${page.logo_version}` : null,
    homeHref: home,
    privacyNotice: page.privacy_notice,
    contact: { email: page.contact_email, phone: page.contact_phone },
  };

  // ---- One opening -----------------------------------------------------------
  if (job) {
    const closes = closesOn(job, locale);
    const hasDetails =
      job.description ||
      job.required_experience ||
      job.qualifications ||
      job.shift_preferences.length > 0;
    return (
      <Frame {...frameProps}>
        <section className="flex flex-col gap-4">
          <Link
            href={home}
            className="inline-flex min-h-11 w-fit items-center gap-1.5 text-sm font-medium text-slate-600 underline-offset-4 hover:text-chelth-navy hover:underline"
          >
            <span aria-hidden="true">←</span> All opportunities at {page.agency_name}
          </Link>
          <p className="text-[12.5px] font-semibold tracking-[0.1em] text-slate-600 uppercase">
            Open position
          </p>
          <h1 className="font-display text-[30px] leading-[38px] font-semibold break-words text-chelth-navy sm:text-[38px] sm:leading-[46px]">
            {job.title}
          </h1>
          <JobFacts job={job} locale={locale} size="md" />
          {closes ? (
            <p className="flex items-center gap-1.5 text-sm text-slate-600">
              <FactIcon name="date" /> Applications close {closes}.
            </p>
          ) : null}
          <div className="pt-1">
            <a href="#apply" className={ACCENT_BUTTON}>
              Apply now
            </a>
          </div>
        </section>

        {/* Only when the opening has details to show: never an empty card. */}
        {hasDetails ? (
          <section
            aria-labelledby="role-details"
            className="flex flex-col gap-7 rounded-xl border border-[rgba(13,47,66,0.10)] bg-white p-5 sm:p-8"
          >
            <h2
              id="role-details"
              className="text-xs font-semibold tracking-[0.14em] text-slate-600 uppercase"
            >
              Role details
            </h2>
            <Prose title="About the role" body={job.description} />
            <Prose title="Experience" body={job.required_experience} />
            <Prose title="Qualifications" body={job.qualifications} />
            {job.shift_preferences.length > 0 ? (
              <section className="flex flex-col gap-2">
                <h3 className="font-display text-lg font-semibold text-chelth-navy">Shifts</h3>
                <p className="text-base text-slate-700">
                  {job.shift_preferences
                    .map(
                      (item) =>
                        SHIFT_PREFERENCE_LABELS[item as keyof typeof SHIFT_PREFERENCE_LABELS] ??
                        item,
                    )
                    .join(", ")}
                </p>
              </section>
            ) : null}
          </section>
        ) : null}

        <div
          id="apply"
          className="scroll-mt-6 rounded-xl border border-[rgba(13,47,66,0.10)] bg-white p-5 sm:p-8"
        >
          {flow}
        </div>
      </Frame>
    );
  }

  // ---- Agency careers page ---------------------------------------------------
  const count = page.jobs.length;
  return (
    <Frame {...frameProps}>
      <section aria-labelledby="careers-heading" className="flex max-w-3xl flex-col gap-4">
        {/* With a logo the header shows no printed name (a wordmark would
            repeat it), and a symbol-only logo would leave the agency
            unnamed: the eyebrow names it instead (P0-E9-4A.3-UX1A). With no
            logo the header already prints the name. */}
        <p className="flex items-start gap-2 text-[12.5px] leading-[18px] font-semibold tracking-[0.1em] break-words text-slate-600 uppercase">
          <span
            aria-hidden="true"
            className="mt-[7px] h-[3px] w-6 shrink-0 rounded-full bg-[var(--agency-accent)]"
          />
          <span className="min-w-0">
            {frameProps.logoSrc ? `Careers at ${page.agency_name}` : "Careers"}
          </span>
        </p>
        <h1
          id="careers-heading"
          className="font-display text-[30px] leading-[38px] font-semibold break-words text-chelth-navy sm:text-[40px] sm:leading-[48px]"
        >
          {page.headline ?? `Work with ${page.agency_name}`}
        </h1>
        {page.introduction ? (
          <p className="max-w-[62ch] text-[17px] leading-7 whitespace-pre-line text-slate-700">
            {page.introduction}
          </p>
        ) : null}
        <div className="flex flex-col gap-3 pt-2 sm:flex-row">
          {count > 0 ? (
            <>
              <a href="#open-positions" className={ACCENT_BUTTON}>
                View open positions
              </a>
              <a href="#general-application" className={QUIET_BUTTON}>
                General application
              </a>
            </>
          ) : (
            <a href="#general-application" className={ACCENT_BUTTON}>
              Start a general application
            </a>
          )}
        </div>
      </section>

      <section
        id="open-positions"
        aria-labelledby="open-roles"
        className="flex scroll-mt-6 flex-col gap-4"
      >
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="open-roles" className="font-display text-2xl font-semibold text-chelth-navy">
            Open positions
          </h2>
          {count > 0 ? (
            <p className="text-sm text-slate-600">
              {count} {count === 1 ? "position" : "positions"}
            </p>
          ) : null}
        </div>
        {count > 0 ? (
          <ul className="grid gap-3 md:grid-cols-2">
            {page.jobs.map((item) => {
              const closes = closesOn(item, locale);
              return (
                <li key={item.slug} className="flex">
                  <Link
                    href={`/apply/${page.slug}/${item.slug}`}
                    className="group flex w-full flex-col gap-3 rounded-xl border border-[rgba(13,47,66,0.10)] bg-white p-5 transition-colors hover:border-[var(--agency-accent)] sm:p-6"
                  >
                    <span className="font-display text-lg leading-6 font-semibold break-words text-chelth-navy">
                      {item.title}
                    </span>
                    <JobFacts job={item} locale={locale} />
                    {closes ? (
                      <span className="text-[13px] text-slate-600">
                        Applications close {closes}
                      </span>
                    ) : null}
                    <span className="mt-auto inline-flex items-center gap-1.5 pt-1 text-[15px] font-semibold text-[var(--agency-accent)]">
                      View role and apply
                      <span
                        aria-hidden="true"
                        className="transition-transform group-hover:translate-x-0.5"
                      >
                        →
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="rounded-xl border border-dashed border-[rgba(13,47,66,0.16)] bg-white p-5 text-base text-slate-700 sm:p-6">
            There are no open positions right now. You can still send a general application below.
          </p>
        )}
      </section>

      <section
        id="general-application"
        aria-labelledby="general-heading"
        className="flex scroll-mt-6 flex-col gap-4"
      >
        <div className="flex max-w-2xl flex-col gap-1.5">
          <h2 id="general-heading" className="font-display text-2xl font-semibold text-chelth-navy">
            General application
          </h2>
          <p className="text-base text-slate-700">
            {count > 0
              ? `Don't see the right role? Send a general application to ${page.agency_name}.`
              : `Send a general application to ${page.agency_name}.`}
          </p>
        </div>
        <div className="rounded-xl border border-[rgba(13,47,66,0.10)] bg-white p-5 sm:p-8">
          {flow}
        </div>
      </section>
    </Frame>
  );
}
