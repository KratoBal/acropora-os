import { ContentItemPage } from "@/components/content/content-item-page";

export default async function ContentItemRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ContentItemPage contentId={id} />;
}
