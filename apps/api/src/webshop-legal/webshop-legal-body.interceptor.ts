import {
  BadRequestException,
  type CallHandler,
  type ExecutionContext,
  type INestApplication,
  Injectable,
  type NestInterceptor,
  PayloadTooLargeException,
} from "@nestjs/common";
import { ExpressAdapter } from "@nestjs/platform-express";
import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * A LEGAL TEXT IS LONGER THAN THE API'S DEFAULT REQUEST (card eeb2e07f). Nest's JSON parser stops at 100 kB, before the controller: a save of a text the DTO allows
 * (`LEGAL_TEXT_MAX`, 200 000 characters) came back as a bare 413. Measured 2026-12-29 on the test OS: 95 000 characters refused, while a document of today's shop is
 * 100 145 characters, 111 850 bytes. On the opening day the confirmation letters would have waited for a text nobody could save.
 *
 * THE LARGE BODY IS READ ONLY AFTER THE GUARDS. The parser runs before them, so a higher limit there would let anyone, signed in or not, have a megabyte parsed.
 * Therefore the two halves: the middleware hides a JSON save's content type, so the default parser passes it on unread; the interceptor, which Nest runs after every
 * guard, gives it back and reads the body. The rest of the API keeps the default, several callers size their requests by it.
 *
 * 1 MB: 200 000 characters of three bytes (the „ quote, the – dash) are 600 kB, and a line break is two bytes in JSON.
 */
export const LEGAL_BODY_PATH = "/settings/webshop-legal";
export const LEGAL_BODY_LIMIT = "1mb";
export const LEGAL_TOO_LONG =
  "A szöveg túl hosszú, ezért nem mentettük el: egy dokumentum legfeljebb 200 000 karakter lehet. A korábban mentett szöveg megmaradt.";

const HELD = Symbol("legal body's content type");
type HeldRequest = IncomingMessage & { [HELD]?: string };

export function holdLegalBodies(app: INestApplication): void {
  app.use(
    LEGAL_BODY_PATH,
    (request: HeldRequest, _response: ServerResponse, next: () => void) => {
      const type = request.headers["content-type"];
      if (request.method === "PUT" && type) {
        request[HELD] = type;
        delete request.headers["content-type"];
      }
      next();
    },
  );
}

@Injectable()
export class LegalBodyInterceptor implements NestInterceptor {
  private readonly parser: ExpressAdapter;

  constructor() {
    this.parser = new ExpressAdapter();
    this.parser.disable("x-powered-by");
    this.parser.useBodyParser("json", false, { limit: LEGAL_BODY_LIMIT });
  }

  async intercept(context: ExecutionContext, next: CallHandler) {
    const http = context.switchToHttp();
    const request = http.getRequest<HeldRequest>();
    const type = request[HELD];
    if (type) {
      delete request[HELD];
      request.headers["content-type"] = type;
      await new Promise<void>((resolve, reject) => {
        const read = this.parser.getInstance() as (
          request: IncomingMessage,
          response: ServerResponse,
          done: (error?: { status?: number }) => void,
        ) => void;
        read(request, http.getResponse<ServerResponse>(), (error) => {
          if (!error) resolve();
          else if (error.status === 413)
            reject(new PayloadTooLargeException(LEGAL_TOO_LONG));
          else reject(new BadRequestException("A kérés törzse nem olvasható."));
        });
      });
    }
    return next.handle();
  }
}
