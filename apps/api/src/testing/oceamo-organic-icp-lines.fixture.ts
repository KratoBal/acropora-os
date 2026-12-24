/**
 * AN OCEAMO ORGANIC ANALYSIS AS TEXT LINES, the way `pdfTextLines` gives them (card d9f9761f). SYNTHETIC: the structure is the real
 * report's (measured on one sample of 2026-12-24: the groups, the header, the three shapes of the ideal, a name that wraps, a number
 * inside a name, pages running on without a second header) and the customer, the analysis number and the values are invented. The
 * sample PDF is not in the repo.
 */
const header = (title: string) => [
  title,
  "Parameter | Measured Value | Ideal Value | Rating",
];
/** `count` rows nothing was found in, named after their group. */
const none = (name: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${name} ${i + 1} | n.n. | n.n.`);

export const OCEAMO_ORGANIC_LINES: readonly string[] = [
  "Oceamo e.U.",
  "Analysis Report",
  "Date of Analysis: | 12.11.2026 | Customer: | Teszt Tulajdonos",
  "Analysis No: | OMS000001 | Customer ID: | 1",
  "Date of Sampling: | 02.11.2026 | – | 08:00 | Tank: | Próba",
  "Targeted Analysis",
  "U | nderlined parameters contain | links for further information | about the substance",
  ...header("Pesticides"),
  ...none("Pesticide", 40),
  "(E) | - | Invented | n.n. | n.n.",
  "ABC | - | 264 | n.n. | n.n.",
  "Advanced Reef Chemistry | – | Made in Austria | 1",
  "=== oldal vege ===",
  ...none("Carried over", 20),
  ...header("Herbicides/Pesticides"),
  ...none("Herbicide", 30),
  ...header("Vitamines"),
  "Folic acid | n.n. | μg/l",
  "Riboflavin | n.n. | 0.3 | μg/l",
  "Nicotinamide | 0.02 | μg/l | μg/l",
  "Thiamine | n.b | μg/l",
  ...header("Amino Acids"),
  "Alanine | 0.1 | μg/l | 0.45 | μg/l",
  "Glutamic acid | 1.8 | μg/l | 0.74 | μg/l",
  ...none("Plain", 10),
  ...header("Plasticisers/Plastic additives"),
  "Dimethylphthalate | 0.15 | μg/l | n.n.",
  ...header("Other"),
  "Dimethylsulfopropionate | n.n. | 1 | μg/l",
  "(DMSP)",
  "Untargeted Analysis",
  "Non-Targeted Screening",
  "Substance | Structure | Messwert | Rating",
  "Invented substance",
  "1000.5 | counts",
  "No action required | n.n | Not found",
];
