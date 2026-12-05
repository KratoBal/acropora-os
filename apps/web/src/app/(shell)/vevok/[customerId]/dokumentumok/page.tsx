import { PilotCustomerDocumentsPage } from "@/components/customers/pilot/pilot-customer-documents-page";

export default async function VevoDokumentumokPage({
  params,
}: {
  params: Promise<{ customerId: string }>;
}) {
  const { customerId } = await params;
  return <PilotCustomerDocumentsPage customerId={customerId} />;
}
