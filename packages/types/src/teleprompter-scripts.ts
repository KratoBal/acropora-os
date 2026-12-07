/**
 * THE PROMPTER'S TEXTS ON THE SERVER (task os-sugo-hangkovetes, acrobot 68682): what Balázs types on the computer is there on the iPad
 * and the iPhone too. Each user's own: the API takes the owner from the session, never from the request.
 */
export const TELEPROMPTER_SCRIPT_LIMITS = {
  titleMax: 200,
  /** A long episode's teleprompter.txt is about 15 000 characters; this leaves room without letting a stray paste fill the table. */
  bodyMax: 200_000,
  /** How many texts one user may keep. */
  maxPerUser: 200,
} as const;

/** One line of the list: no body, so the list stays small. */
export interface TeleprompterScriptSummary {
  id: string;
  title: string;
  updatedAt: string;
}

export interface TeleprompterScriptDetail extends TeleprompterScriptSummary {
  body: string;
  createdAt: string;
}

export interface TeleprompterScriptListResponse {
  items: TeleprompterScriptSummary[];
}

export interface TeleprompterScriptInput {
  title: string;
  body: string;
}
