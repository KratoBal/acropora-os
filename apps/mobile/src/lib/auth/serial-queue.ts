/**
 * SOROS LÁNC: a beküldött műveletek egymás után futnak, a beküldés sorrendjében, és egy elbukott nem állítja meg a következőt.
 *
 * MIÉRT KELL (barracuda 63950, a #3088 review-ja): a lejárat frissítése OLVAS, dönt, aztán ÍR. Ha a kettő közé egy kilépés vagy egy új belépés
 * írja a tárat, a frissítés a RÉGI tokenes munkamenetet írná vissza. A tároló minden írása (mentés, törlés, frissítés) ezen a láncon megy, így
 * egy olvasás-utáni-írás közé más írás nem fér be.
 */
export function createSerialQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>) => {
    const run = tail.then(task, task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}
