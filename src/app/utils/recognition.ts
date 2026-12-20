import type { Recognition } from "../../types/tech-node";

/**
 * Combines Airtable's "Recognition" (a multi-select of prizes, landmarks, etc.)
 * with "Recognition year" (free text) into one entry per prize.
 *
 * "Recognition year" comes in three shapes:
 *   - "1986"                          one prize, one year
 *   - "1918, 1931"                    one prize, awarded more than once
 *   - "1909 (Franklin Institute Award), 1911 (Nobel Prize in Chemistry)"
 *                                     several prizes, each year labelled
 *
 * Entries are ordered by their earliest year. A prize with no year found
 * is kept, with an empty year list, after the dated ones.
 */
export function parseRecognition(
  prizes: string[],
  yearText: string
): Recognition[] {
  const names = prizes.map((p) => p.trim()).filter(Boolean);
  const text = yearText.trim();
  const byName = new Map<string, number[]>(names.map((n) => [n, []]));

  if (text.includes("(")) {
    for (const match of text.matchAll(/(\d{3,4})\s*\(([^)]+)\)/g)) {
      const name = match[2].trim();
      const years = byName.get(name) ?? [];
      years.push(Number(match[1]));
      byName.set(name, years);
    }
  } else if (text) {
    const years = text
      .split(",")
      .map((y) => Number(y.trim()))
      .filter((y) => y && !isNaN(y));
    // Unlabelled years only make sense for a single prize; if there are
    // several anyway, give each of them the years rather than guess.
    for (const name of names) byName.set(name, [...years]);
  }

  return Array.from(byName, ([name, years]) => ({
    name,
    years: Array.from(new Set(years)).sort((a, b) => a - b),
  })).sort(
    (a, b) => (a.years[0] ?? Infinity) - (b.years[0] ?? Infinity)
  );
}

/** "Nobel Prize in Physics (1956), IEEE Medal of Honor (1971, 1980)" */
export function formatRecognition(recognition: Recognition[]): string {
  return recognition
    .map(({ name, years }) =>
      years.length ? `${name} (${years.join(", ")})` : name
    )
    .join(", ");
}
