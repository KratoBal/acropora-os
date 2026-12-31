import { ServiceUnavailableException } from "@nestjs/common";

import {
  AI_CHAT_TIMEOUT_MS,
  aiChatConfig,
} from "../../integrations/ai-chat/ai-chat.config.js";

/**
 * THE AI AGENT'S LETTER SUMMARY (card d9f9761f), the same way as the measurement recommendation: the token stays in this process, the
 * browser never calls the AI. THE REQUEST IS ONE FIELD, the masked letter; nothing of the report, the aquarium or the customer goes
 * with it. The path is fixed (acropora-ai-agent `lab-letter.ts`): a service without it answers 404, which is said as "not ready".
 */
export const AI_LAB_LETTER_PATH = "v1/lab-letter-summaries";

export interface LabLetterAiClient {
  summarize(letter: string): Promise<{ text: string; model: string }>;
}

export const LAB_LETTER_AI_CLIENT = Symbol("LAB_LETTER_AI_CLIENT");

const NOT_READY =
  "Az AI összefoglaló végpontja még nincs kész, ezért most nem kérhető vázlat.";

export class HttpLabLetterAiClient implements LabLetterAiClient {
  async summarize(letter: string): Promise<{ text: string; model: string }> {
    const config = aiChatConfig();
    if (!config) throw new ServiceUnavailableException(NOT_READY);
    let response: Response;
    try {
      response = await fetch(`${config.baseUrl}/${AI_LAB_LETTER_PATH}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ letter }),
        signal: AbortSignal.timeout(AI_CHAT_TIMEOUT_MS),
      });
    } catch (error) {
      // never the error itself: it may carry the request
      throw new ServiceUnavailableException(
        (error as Error)?.name === "TimeoutError"
          ? "Az AI nem válaszolt időben. Próbáld újra."
          : "Az AI nem érhető el. Próbáld újra.",
      );
    }
    if (response.status === 404)
      throw new ServiceUnavailableException(NOT_READY);
    const body = (await response.json().catch(() => null)) as {
      text?: unknown;
      model?: unknown;
    } | null;
    if (!response.ok || typeof body?.text !== "string" || !body.text.trim())
      throw new ServiceUnavailableException(
        `Az AI nem adott használható vázlatot (HTTP ${response.status}).`,
      );
    return {
      text: body.text.trim(),
      model: typeof body.model === "string" ? body.model : "ismeretlen",
    };
  }
}
