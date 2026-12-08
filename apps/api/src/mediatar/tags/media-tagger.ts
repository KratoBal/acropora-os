import {
  MEDIA_EQUIPMENT_V1,
  MEDIA_SCENES_V1,
  MEDIA_TAXA,
  isMediaTagKey,
  type MediaTagConfidence,
  type MediaTagKind,
  type MediaTaggingPromptVariant,
  type MediaTaxonLevel,
} from "@acropora/types";

import {
  AI_CHAT_TIMEOUT_MS,
  aiChatConfig,
} from "../../integrations/ai-chat/ai-chat.config.js";
import { unavailableReason } from "../../knowledge-base/extraction/claim-extractor.js";
import { MEDIA_TAGGING_ENABLED_ENV } from "./media-tagging.config.js";

/**
 * THE AI SERVICE'S PICTURE TAGGER OVER HTTP (acropora-ai-agent `POST /v1/media-tags`, #154; task mediatar-ai-cimkezes). The OS sends one
 * picture and its own closed lists; the answer's keys are checked AGAIN here against the same lists, so a key that is not on them never
 * reaches the tables, whatever the AI service lets through. The token is held by this process only and never written out.
 */
export const MEDIA_TAGS_PATH = "v1/media-tags";

/** The picture kinds the AI service reads (it checks the bytes too). Immich's thumbnails are WebP, its previews JPEG. */
export const TAGGABLE_IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export interface MediaTaggerInput {
  contentType: (typeof TAGGABLE_IMAGE_TYPES)[number];
  bytes: Buffer;
  detail: "low" | "high";
  /** Absent is the AI service's default (`v1`); the field is only sent when a run asks for one. */
  promptVariant?: MediaTaggingPromptVariant;
}

/** One tag the answer holds, already on the OS's list. Quality and person carry no confidence. */
export interface TaggerTag {
  kind: MediaTagKind;
  key: string;
  level: MediaTaxonLevel | null;
  confidence: MediaTagConfidence | null;
}

export interface TaggerUsage {
  inputTokens: number | null;
  outputTokens: number | null;
}

export type MediaTaggerAnswer =
  | {
      kind: "ANSWER";
      tags: TaggerTag[];
      /** How many of the answer's parts were dropped (the AI service's count plus this side's). */
      dropped: number;
      model: string;
      promptVersion: string;
      usage: TaggerUsage | null;
    }
  | {
      kind: "REFUSED";
      refusal: string;
      model: string;
      promptVersion: string;
      usage: TaggerUsage | null;
    }
  | { kind: "UNAVAILABLE"; reason: string };

export interface MediaTagger {
  tag(input: MediaTaggerInput): Promise<MediaTaggerAnswer>;
}

/** The lists as the AI service takes them: the English label is what the model reads, the Latin name beside it for a taxon. */
export function taggerVocabulary() {
  return {
    taxa: MEDIA_TAXA.map((t) => ({
      key: t.key,
      level: t.level,
      parentKey: t.parentKey,
      name:
        t.labelLatin && t.labelLatin !== t.labelEn
          ? `${t.labelEn} (${t.labelLatin})`
          : t.labelEn,
    })),
    equipment: MEDIA_EQUIPMENT_V1.map((e) => ({ key: e.key, name: e.labelEn })),
    scenes: MEDIA_SCENES_V1.map((e) => ({ key: e.key, name: e.labelEn })),
  };
}

const CODE = /^[A-Z_]{1,40}$/;
const NAME = /^[\w.:/ -]{1,128}$/;
const CONFIDENCES = new Set(["LOW", "MEDIUM", "HIGH"]);
/** The AI service's fixed axes, mapped to the OS's quality keys. */
const QUALITY_KEYS: Record<string, Record<string, string>> = {
  sharpness: { SHARP: "SHARP", BLURRY: "BLURRY" },
  exposure: { GOOD: "EXPOSURE_GOOD", DARK: "DARK", BLOWN_OUT: "BLOWN_OUT" },
  colorCast: { NONE: "NO_COLOR_CAST", PRESENT: "COLOR_CAST" },
};
const LEVEL_OF = new Map(MEDIA_TAXA.map((t) => [t.key, t.level]));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function usageOf(value: unknown): TaggerUsage | null {
  if (!isRecord(value)) return null;
  const count = (v: unknown) =>
    typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
  return {
    inputTokens: count(value.inputTokens),
    outputTokens: count(value.outputTokens),
  };
}

/** The answer's body as the AI service sends it; anything else is UNAVAILABLE. Every key is checked against the OS's lists. */
export function taggerAnswerOf(body: unknown): MediaTaggerAnswer {
  if (!isRecord(body)) return { kind: "UNAVAILABLE", reason: "no JSON body" };
  const model =
    typeof body.model === "string" && NAME.test(body.model)
      ? body.model
      : "unknown";
  const promptVersion =
    typeof body.promptVersion === "string" && NAME.test(body.promptVersion)
      ? body.promptVersion
      : "unknown";
  const usage = usageOf(body.usage);
  if (typeof body.refusal === "string")
    return {
      kind: "REFUSED",
      refusal: CODE.test(body.refusal) ? body.refusal : "UNKNOWN_REFUSAL",
      model,
      promptVersion,
      usage,
    };
  if (!isRecord(body.tags)) return { kind: "UNAVAILABLE", reason: "no tags" };
  const given = body.tags;
  let dropped = Array.isArray(body.dropped) ? body.dropped.length : 0;
  const tags: TaggerTag[] = [];
  const add = (kind: MediaTagKind, key: unknown, confidence: unknown): void => {
    if (typeof key !== "string" || !isMediaTagKey(kind, key)) {
      dropped++;
      return;
    }
    if (tags.some((t) => t.kind === kind && t.key === key)) return;
    tags.push({
      kind,
      key,
      level: kind === "TAXON" ? (LEVEL_OF.get(key) ?? null) : null,
      confidence:
        typeof confidence === "string" && CONFIDENCES.has(confidence)
          ? (confidence as MediaTagConfidence)
          : null,
    });
  };
  for (const [kind, list] of [
    ["TAXON", given.taxa],
    ["EQUIPMENT", given.equipment],
  ] as const)
    if (Array.isArray(list))
      for (const item of list)
        if (isRecord(item)) add(kind, item.key, item.confidence);
        else dropped++;
  if (isRecord(given.scene))
    add("SCENE", given.scene.key, given.scene.confidence);
  if (isRecord(given.quality))
    for (const [axis, keys] of Object.entries(QUALITY_KEYS)) {
      const value = given.quality[axis];
      if (value === null || value === undefined) continue;
      add("QUALITY", typeof value === "string" ? keys[value] : null, null);
    }
  if (typeof given.person === "string") add("PERSON", given.person, null);
  return { kind: "ANSWER", tags, dropped, model, promptVersion, usage };
}

export class HttpMediaTagger implements MediaTagger {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async tag(input: MediaTaggerInput): Promise<MediaTaggerAnswer> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/${MEDIA_TAGS_PATH}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          image: {
            contentType: input.contentType,
            data: input.bytes.toString("base64"),
          },
          detail: input.detail,
          ...(input.promptVariant
            ? { promptVariant: input.promptVariant }
            : {}),
          vocabulary: taggerVocabulary(),
        }),
        signal: AbortSignal.timeout(AI_CHAT_TIMEOUT_MS),
      });
    } catch (error) {
      return {
        kind: "UNAVAILABLE",
        reason:
          (error as Error)?.name === "TimeoutError" ? "timeout" : "unreachable",
      };
    }
    if (!response.ok)
      return { kind: "UNAVAILABLE", reason: await unavailableReason(response) };
    return taggerAnswerOf(await response.json().catch(() => null));
  }
}

/**
 * The tagger from the environment, or `null`: no call without BOTH the switch and the AI base url and token.
 *
 * The switch is exactly `MEDIA_TAGGING_ENABLED=true`, the same one the scheduled run reads. It gates the manual run too, because the AI
 * url and token are set on production for the chat, and every picture a run sends goes to the AI provider; people in pictures are not
 * to be sent before the owner decides. A run without the switch answers 503 `not_configured`, as without the url.
 */
export function mediaTaggerFromEnv(
  environment: NodeJS.ProcessEnv,
): MediaTagger | null {
  if (environment[MEDIA_TAGGING_ENABLED_ENV] !== "true") return null;
  const config = aiChatConfig(environment);
  return config ? new HttpMediaTagger(config.baseUrl, config.token) : null;
}

/** An injection token: the tagger is an interface, which Nest cannot resolve by type. */
export const MEDIA_TAGGER = Symbol("MEDIA_TAGGER");
