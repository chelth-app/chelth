import type { Metadata } from "next";

import { ApplyPage, loadPublicPage } from "@/features/recruitment";

type Props = { params: Promise<{ agencySlug: string }> };

/** Public agency recruitment page and general application (P0-E9-4A.3). */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { agencySlug } = await params;
  const page = await loadPublicPage(agencySlug);
  return { title: page ? `Apply to ${page.agency_name}` : "Job application" };
}

export default async function AgencyApplyPage({ params }: Props) {
  const { agencySlug } = await params;
  return <ApplyPage slug={agencySlug} />;
}
