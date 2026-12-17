import { Suspense } from "react";

import { MailTemplatePage } from "@/components/settings/mail-template-page";

export default function LevelSablonokPage() {
  // a csoport és a sablon a címben él (`useSearchParams`): a Webshop beállítások és az Értesítések lap erre a címre mutat
  return (
    <Suspense fallback={null}>
      <MailTemplatePage />
    </Suspense>
  );
}
