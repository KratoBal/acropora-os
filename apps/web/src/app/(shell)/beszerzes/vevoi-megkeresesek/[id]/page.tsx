import { SourcingDetailPage } from "@/components/sourcing/sourcing-detail-page";

export default async function SourcingRequestRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <SourcingDetailPage id={id} />;
}
