import { IcpDetailPage } from "@/components/icp/icp-detail-page";

export default async function IcpReportPage({
  params,
}: {
  params: Promise<{ reportId: string }>;
}) {
  const { reportId } = await params;
  return <IcpDetailPage reportId={reportId} />;
}
