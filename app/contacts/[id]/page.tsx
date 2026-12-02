import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { logContactView } from "@/lib/activity";
import { requireAuthFast } from "@/lib/auth";
import { isUuid } from "@/lib/validate";
import { loadContactDetail } from "@/lib/contact-queries";
import { ContactDetail } from "@/components/contact-detail";

export const metadata: Metadata = {
  title: "Contact Details",
};

export default async function ContactDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { principal } = await requireAuthFast();
  if (!isUuid(id)) notFound();

  const data = await loadContactDetail(id, principal);
  if (!data) notFound();
  await logContactView(principal.id, id);

  return <ContactDetail {...data} />;
}
