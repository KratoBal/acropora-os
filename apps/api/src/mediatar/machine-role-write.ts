import { ForbiddenException } from "@nestjs/common";
import { isMachineRole, type AuthenticatedUser } from "@acropora/types";

/**
 * A MACHINE ACCOUNT ONLY READS THE MEDIATAR (Balázs via acrobot 72277, card fd0ef709).
 *
 * The content agent's role carries `mediatar.view` so it can search the library and take the cleaned download. A few writes ask for
 * that one right too (a project, its NAS folder, attaching and detaching a picture, teleprompter scripts), and a signed-in machine
 * account would reach them. The role decides here, not the permission list: a per-user deviation does not open these writes either.
 */
export function refuseMachineWriter(actor: AuthenticatedUser, muvelet: string) {
  if (isMachineRole(actor.role))
    throw new ForbiddenException(
      `${muvelet}: gépi fiók a Mediatárban csak olvashat.`,
    );
}
