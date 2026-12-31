import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";

import { UnasApiClient } from "../imports/unas/unas-api.client.js";
import { UnasAuthService } from "../imports/unas/unas-auth.service.js";
import { assertUnasImportOn } from "../imports/unas/unas-import-switch.js";
import { CustomersRepository } from "./customers.repository.js";

/**
 * A VEVŐ PONTEGYENLEGE EGY VEVŐRE, KÉRÉSRE (kártya 5cb844bf; acrobot 65361: a lista a szinkron mentett értékét mutatja, az adatlapon
 * egy Frissítés gomb kérdez rá egy vevőre). Csak OLVAS a UNAS-ból (ugyanaz a `getCustomer` e-mail szerint, mint a kasszáé), és a
 * tükröt írja az OS-ben (egyenleg és olvasás ideje); a UNAS-ba nem ír.
 *
 * Melyik UNAS-vevő: ha a vevőt a szinkron kötötte (UNAS-azonosító), az, akár több fiók is áll a címen; különben csak akkor, ha a
 * címen pontosan egy van. Hiba: 404 (nincs vevő), 400 (nincs e-mail), 409 (nincs vagy nem egyértelmű a UNAS-vevő, vagy nincs
 * egyenleg a válaszban), 503 (a UNAS nem válaszol).
 */
@Injectable()
export class CustomerUnasPointsService {
  constructor(
    private readonly customers: CustomersRepository,
    private readonly api: UnasApiClient,
    private readonly auth: UnasAuthService,
  ) {}

  async refresh(
    customerId: string,
    now: Date = new Date(),
  ): Promise<{ balance: number; readAt: string }> {
    // a UNAS -> OS write (the balance mirror): UNAS_IMPORT=off refuses with its sentence before the UNAS login (T7, barracuda 77229)
    assertUnasImportOn();
    const target = await this.customers.unasPointsTarget(customerId);
    if (!target) throw new NotFoundException("Nincs ilyen vevő.");
    if (!target.email)
      throw new BadRequestException(
        "A vevőnek nincs e-mail-címe: a UNAS-ban cím szerint keressük.",
      );
    let accounts: Awaited<ReturnType<UnasApiClient["getCustomersByEmail"]>>;
    try {
      accounts = await this.api.getCustomersByEmail(
        await this.auth.getToken(),
        target.email,
      );
    } catch {
      throw new ServiceUnavailableException(
        "A UNAS most nem válaszol, próbáld újra később.",
      );
    }
    const matching = target.unasExternalId
      ? accounts.filter(
          (account) => account.externalId === target.unasExternalId,
        )
      : accounts;
    if (matching.length === 0)
      throw new ConflictException(
        "A UNAS-ban nincs ilyen vevő ezzel a címmel.",
      );
    if (matching.length > 1)
      throw new ConflictException(
        "A UNAS-ban több vevő is van ezzel a címmel: nem dönthető el, melyiké az egyenleg.",
      );
    const balance = matching[0]!.pointsBalance;
    if (balance === null)
      throw new ConflictException("A UNAS nem adta meg a vevő pontegyenlegét.");
    await this.customers.saveUnasPoints(customerId, balance, now);
    return { balance, readAt: now.toISOString() };
  }
}
