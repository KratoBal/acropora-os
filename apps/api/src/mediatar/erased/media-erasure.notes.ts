/** The DI token of the erasure answer's two sentences. */
export const MEDIA_ERASURE_NOTES = Symbol("MEDIA_ERASURE_NOTES");

/**
 * THE ERASURE ANSWER'S TWO SENTENCES (os-mediatar-eltunt-kepek PR 3c; acrobot 69046 and 69053), from the settings, never written into the
 * code: how long a picture stays in the NAS's backups after its deletion (`MEDIATAR_ERASURE_BACKUP_NOTE`, empty until the owner says it),
 * and what the AI provider may keep of a tagged picture's request (`MEDIATAR_ERASURE_AI_NOTE`). An empty one is null, and the answer
 * then says it is not complete.
 */
export interface ErasureNotes {
  backup: string | null;
  ai: string | null;
}

export function erasureNotesFromEnv(env: NodeJS.ProcessEnv): ErasureNotes {
  const text = (value: string | undefined) => value?.trim() || null;
  return {
    backup: text(env.MEDIATAR_ERASURE_BACKUP_NOTE),
    ai: text(env.MEDIATAR_ERASURE_AI_NOTE),
  };
}
