import { PilotPosSalesListPage } from "@/components/pos/pilot/pilot-pos-sales-list-page";

/** A POS eladáslistája; az Összesítő a `?tol=&ig=` napokkal küld át (ami nem naptári nap, a mai). */
export default async function PosSalesListPage({
  searchParams,
}: {
  searchParams: Promise<{ tol?: string | string[]; ig?: string | string[] }>;
}) {
  const { tol, ig } = await searchParams;
  return (
    <PilotPosSalesListPage
      initialFrom={typeof tol === "string" ? tol : undefined}
      initialTo={typeof ig === "string" ? ig : undefined}
    />
  );
}
