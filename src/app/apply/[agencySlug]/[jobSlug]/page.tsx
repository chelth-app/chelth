import type { Metadata } from "next";

import { ApplyPage, loadPublicPage } from "@/features/recruitment";

type Props = { params: Promise<{ agencySlug: string; jobSlug: string }> };

/** Public application for one published opening (P0-E9-4A.3). */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { agencySlug, jobSlug } = await params;
  const page = await loadPublicPage(agencySlug, jobSlug);
  return {
    title: page?.job ? `${page.job.title} · ${page.agency_name}` : "Job application",
  };
}

export default async function JobApplyPage({ params }: Props) {
  const { agencySlug, jobSlug } = await params;
  return <ApplyPage slug={agencySlug} jobSlug={jobSlug} />;
}
