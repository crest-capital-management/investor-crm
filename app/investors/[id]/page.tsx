import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { logContactView } from "@/lib/activity";
import { requireAuthFast } from "@/lib/auth";
import { isUuid } from "@/lib/validate";
import { loadContactDetail } from "@/lib/contact-queries";
import { isInvestorTag } from "@/lib/tags";
import { InvestorDetail } from "@/components/investor-detail";

export const metadata: Metadata = {
  title: "Investor Details",
};

export default async function InvestorDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { principal } = await requireAuthFast();
  if (!isUuid(id)) notFound();

  const data = await loadContactDetail(id, principal);
  // Only investor-tagged contacts open here; others use /contacts/[id].
  if (!data || !data.contact.tags?.some((tag: string) => isInvestorTag(tag))) notFound();
  await logContactView(principal.id, id);

  return <InvestorDetail {...data} />;
}
