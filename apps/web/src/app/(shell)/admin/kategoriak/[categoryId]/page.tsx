import { StoreCategoryEditorPage } from "@/components/store-categories/store-category-editor-page";
export default async function StoreCategoryPage({
  params,
}: {
  params: Promise<{ categoryId: string }>;
}) {
  const { categoryId } = await params;
  return <StoreCategoryEditorPage categoryId={categoryId} />;
}
