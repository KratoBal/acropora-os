import {
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";

import type { MirrorChannel, MirrorInputState } from "./content-mirror.js";
import {
  ContentPairingRepository,
  type PairingOutcome,
} from "./content-pairing.repository.js";

/**
 * A VISSZATARTOTT FACEBOOK-POSTOK PÁROSÍTÁSA (S2b; task tartalom-b-s2b). Két út, és mindkettő ugyanazt az írást használja
 * (`ContentPairingRepository.pair`): EMBER megerősíti a javaslatot a tétel oldalán, vagy egy eszköz, ami a tartalom-azonosítót PONTOSAN ismeri,
 * megerősítés nélkül jelzi a párt. A találgatott pár (szöveg vagy idő alapján) egyik úton sem keletkezik.
 */
@Injectable()
export class ContentPairingService {
  constructor(private readonly repository: ContentPairingRepository) {}

  /** "Igen, ez a mi posztunk": a függő javaslat posztját a tételhez köti. */
  async confirm(input: {
    contentId: string;
    suggestionId: string;
    actorUserId: string;
  }): Promise<{ outcome: PairingOutcome }> {
    const suggestion = await this.repository.suggestion(
      input.contentId,
      input.suggestionId,
    );
    if (!suggestion)
      throw new NotFoundException("Ez a javaslat nem található.");
    if (suggestion.status !== "PENDING")
      throw new ConflictException("Erről a javaslatról már döntöttek.");
    const outcome = await this.repository.pair({
      contentId: input.contentId,
      suggestionId: input.suggestionId,
      actorUserId: input.actorUserId,
      how: "megerősítette egy felhasználó",
      post: {
        channel: suggestion.channel as MirrorChannel,
        externalPostId: suggestion.externalPostId,
        externalUrl: suggestion.externalUrl,
        state: suggestion.postState as MirrorInputState,
        at: suggestion.postAt,
      },
    });
    return { outcome };
  }

  /** "Nem, ez másik poszt": a javaslat elutasított lesz, és ha minden jelöltje az, a tükör létrehozza a posztot. */
  async dismiss(input: {
    contentId: string;
    suggestionId: string;
    actorUserId: string;
  }): Promise<{ dismissed: true }> {
    if (!(await this.repository.dismiss(input)))
      throw new ConflictException(
        "Erről a javaslatról már döntöttek, vagy nem található.",
      );
    return { dismissed: true };
  }

  /** Pontos pár egy eszköztől, megerősítés nélkül: a hívó a tartalom-azonosítót és a posztot is pontosan ismeri. */
  async pairExact(input: {
    contentId: string;
    post: {
      channel: MirrorChannel;
      externalPostId: string;
      externalUrl: string | null;
      state: MirrorInputState;
      at: Date;
    };
    actorUserId: string;
  }): Promise<{ outcome: PairingOutcome }> {
    return {
      outcome: await this.repository.pair({
        contentId: input.contentId,
        post: input.post,
        actorUserId: input.actorUserId,
        how: "pontos azonosítóval, egy eszköz jelezte",
      }),
    };
  }
}
