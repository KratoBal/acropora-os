/** Egy UNAS-vevő a pontegyenlegével; `balance` `null`, ha a UNAS nem adja. */
export interface UnasPointsAccount {
  externalId: string;
  balance: number | null;
}

/**
 * A BOLTI PONT ÚTJA A UNAS-BA (c6607f50). Port, hogy a szabály adatbázis és UNAS nélkül mérhető legyen; az élő kötés a
 * `pos-loyalty-unas.unas.ts`. Az írás abszolút érték (a UNAS `setCustomer`), a hívó megnevezi, mire hivatkozva ír.
 */
export interface UnasPointsPort {
  /** A UNAS-vevők ezzel az e-mail-címmel (kettő is lehet: azt a hívó nem dönti el). */
  find(email: string): Promise<UnasPointsAccount[]>;
  /** A vevő egyenlege ennyi lesz. */
  write(externalId: string, balance: number, approval: string): Promise<void>;
}

export const UNAS_POINTS_PORT = Symbol("UNAS_POINTS_PORT");
