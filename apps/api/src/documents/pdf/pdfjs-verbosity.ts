/**
 * A PDF-OLVASÓ (pdf.js) FIGYELMEZTETÉSEI NEM MENNEK A NAPLÓBA (acrobot 63991, 2026-12-01). A pdf.js alapból `WARNINGS` szinten fut, és minden hibás betűtípus-tábla, hiányzó
 * hivatkozás-tábla vagy ismeretlen TrueType-utasítás egy `Warning: ...` sort ír a folyamat kimenetére (`Incorrect 'loca' table length -- attempting to fix it.`, `TT: undefined function: 32`,
 * `Indexing all PDF objects`): egy bejövő számla PDF-nek egyetlen perc alatt harminc ilyen sora lehet, és az eles napló végéről eltűnnek a valódi sorok (a Foxpost megfigyelő órás összesítője is).
 *
 * `0` = `VerbosityLevel.ERRORS`: csak a valódi hibák maradnak. A figyelmeztetések a dokumentum olvasását nem érintik (a pdf.js ugyanúgy javít és megy tovább), csak a kiírásuk marad el.
 *
 * MINDEN `getDocument` HÍVÁS EZT KAPJA (a `pdfjs-verbosity.spec.ts` a forrást végigjárja): a pdf.js a szintet a folyamatra állítja be, tehát egyetlen kihagyott hívás is visszakapcsolná.
 */
export const PDFJS_VERBOSITY_ERRORS_ONLY = 0;
