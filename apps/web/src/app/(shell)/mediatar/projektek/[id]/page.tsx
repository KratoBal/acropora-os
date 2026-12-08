import { MediaProjectPage } from "@/components/mediatar/media-project-page";

export default async function MediatarProjectRoutePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <MediaProjectPage projectId={id} />;
}
