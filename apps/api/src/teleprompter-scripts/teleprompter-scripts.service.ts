import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  TELEPROMPTER_SCRIPT_LIMITS,
  type TeleprompterScriptDetail,
  type TeleprompterScriptInput,
  type TeleprompterScriptListResponse,
} from "@acropora/types";

import { TeleprompterScriptsRepository } from "./teleprompter-scripts.repository.js";

const NOT_FOUND = "A súgó-szöveg nem található.";

/**
 * THE PROMPTER'S TEXTS ARE THE USER'S OWN (task os-sugo-hangkovetes, acrobot 68682). The owner is the session's user, passed in by the
 * controller; another user's text is "not found", never "forbidden". The right to the prompter (`mediatar.view`) is the controller's.
 */
@Injectable()
export class TeleprompterScriptsService {
  constructor(private readonly repository: TeleprompterScriptsRepository) {}

  async list(userId: string): Promise<TeleprompterScriptListResponse> {
    return { items: await this.repository.list(userId) };
  }

  async get(userId: string, id: string): Promise<TeleprompterScriptDetail> {
    const found = await this.repository.find(userId, id);
    if (!found) throw new NotFoundException(NOT_FOUND);
    return found;
  }

  async create(
    userId: string,
    input: TeleprompterScriptInput,
  ): Promise<TeleprompterScriptDetail> {
    if (
      (await this.repository.count(userId)) >=
      TELEPROMPTER_SCRIPT_LIMITS.maxPerUser
    )
      throw new BadRequestException(
        `Legfeljebb ${TELEPROMPTER_SCRIPT_LIMITS.maxPerUser} súgó-szöveg tárolható. Törölj egyet, mielőtt újat mentesz.`,
      );
    return this.repository.create(userId, clean(input));
  }

  async update(
    userId: string,
    id: string,
    input: TeleprompterScriptInput,
  ): Promise<TeleprompterScriptDetail> {
    const updated = await this.repository.update(userId, id, clean(input));
    if (!updated) throw new NotFoundException(NOT_FOUND);
    return updated;
  }

  async remove(userId: string, id: string): Promise<void> {
    if (!(await this.repository.remove(userId, id)))
      throw new NotFoundException(NOT_FOUND);
  }
}

/** The title is trimmed (an empty one is refused by the DTO); the body is kept as typed, line breaks and all. */
function clean(input: TeleprompterScriptInput): TeleprompterScriptInput {
  return { title: input.title.trim(), body: input.body };
}
