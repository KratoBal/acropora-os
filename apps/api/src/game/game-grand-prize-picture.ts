import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The public route of the grand prize's picture, as the studio's view of the Christmas draw names it. */
export const GAME_GRAND_PRIZE_PICTURE_PATH = "/jatek/nyeremeny-kep/fodij";

const HERE = dirname(fileURLToPath(import.meta.url));
// our own shop's product picture of `GAME_GRAND_PRIZE_NAME` (SKU Aquaforest_nano_tank); change the two together
const FILE = join("assets", "game", "grand-prize.jpg");

let picture: Buffer | null = null;

/** Found by walking up, as the logo and the fonts are: `dist/`, `test-dist/` and `src/` sit at different depths. */
export function grandPrizePicture(): Buffer {
  if (picture) return picture;
  let directory = HERE;
  while (!existsSync(join(directory, FILE))) {
    const parent = dirname(directory);
    if (parent === directory)
      throw new Error(`Missing asset of the giveaway: ${FILE}`);
    directory = parent;
  }
  return (picture = readFileSync(join(directory, FILE)));
}
