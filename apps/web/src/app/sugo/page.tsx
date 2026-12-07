import { AuthGate } from "@/components/auth/auth-gate";
import { TeleprompterPage } from "@/components/teleprompter/teleprompter-page";

/**
 * SÚGÓ (task os-sugo-hangkovetes): OUTSIDE the shell, like the print pages, so the prompter has the whole screen (no menu, no sidebar) on
 * the iPad behind the glass. The same login gate guards it as the shell.
 */
export default function SugoRoute() {
  return (
    <AuthGate>
      <TeleprompterPage />
    </AuthGate>
  );
}
