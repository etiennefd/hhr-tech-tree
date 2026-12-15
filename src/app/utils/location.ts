const cleanList = (str: string): string[] =>
  str
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

// Modern entries that say nothing a reader can place on a map today
const isVagueModern = (country: string) =>
  country === "unknown" || / \(unspecified\)$/.test(country);

// Parts of the UK that readers already place in the UK
const UK_CONSTITUENTS = new Set(["England", "Scotland", "Wales", "Great Britain"]);

/**
 * Whether the historical name already tells the reader where it is today, so
 * "(now X)" would only repeat it: "Ancient Egypt" -> Egypt, "West Germany" ->
 * Germany, "England" -> UK. Only a trailing match counts, so "Sweden–Norway"
 * still gets "(now Norway)".
 */
const impliesModern = (historical: string, modern: string) =>
  historical === modern ||
  historical.endsWith(` ${modern}`) ||
  (modern === "UK" && UK_CONSTITUENTS.has(historical));

/**
 * Adds "(now X)" after historical countries whose modern equivalent differs,
 * e.g. "Prussia" + "Germany" -> "Prussia (now Germany)".
 *
 * The two Airtable lists usually line up one to one, so they are paired by
 * position. A historical name that also appears among the modern ones is left
 * as is, which keeps reordered lists ("USA, UK" / "UK, USA") from being
 * crossed. Nothing is added where the historical name already implies the
 * modern one (see impliesModern). When the lists differ in length there is no
 * pairing to trust, so the modern countries not already named go in one note
 * at the end.
 */
export const withModernCountries = (
  historical: string[],
  modern: string[]
): { countries: string[]; trailingNote: string } => {
  const modernSet = new Set(modern);
  const historicalSet = new Set(historical);

  if (historical.length === modern.length) {
    return {
      countries: historical.map((country, i) => {
        const now = modern[i];
        if (modernSet.has(country) || isVagueModern(now) || impliesModern(country, now)) {
          return country;
        }
        return `${country} (now ${now})`;
      }),
      trailingNote: "",
    };
  }

  // Leave the note out only when every modern country goes without saying
  const extra = modern.filter((c) => !historicalSet.has(c) && !isVagueModern(c));
  const needsNote = extra.some((c) => !historical.some((h) => impliesModern(h, c)));
  return {
    countries: historical,
    trailingNote: needsNote ? ` (now ${extra.join(", ")})` : "",
  };
};

/**
 * Formats location data according to these rules:
 * 1. Single country: Show all cities with country: "London, Cambridge, UK"
 * 2. Multiple countries: Only show countries: "UK; Sweden"
 * 3. Single city and country: Standard format: "London, UK"
 *
 * When modern countries are given, historical ones that differ get a
 * "(now X)" note: "Berlin, Prussia (now Germany)".
 *
 * @param cities - Comma-separated string of cities
 * @param countries - Comma-separated string of historical countries
 * @param modernCountries - Comma-separated string of modern countries
 * @returns Formatted location string
 */
export const formatLocation = (
  cities: string,
  countries: string,
  modernCountries = ""
): string => {
  const cityList = cleanList(cities);
  const historical = cleanList(countries);
  const modern = cleanList(modernCountries);

  if (!cityList.length && !historical.length) {
    return "";
  }

  const { countries: shown, trailingNote } = modern.length
    ? withModernCountries(historical, modern)
    : { countries: historical, trailingNote: "" };

  // Cities are only shown when they all sit in one country
  if (cityList.length && shown.length === 1) {
    return `${cityList.join(", ")}, ${shown[0]}${trailingNote}`;
  }

  return shown.join("; ") + trailingNote;
};

/**
 * Cleans up a comma-separated list by trimming whitespace and ensuring proper spacing
 * @param value - Raw comma-separated string
 * @returns Cleaned string with proper spacing
 */
export const cleanCommaList = (value: string): string => {
  return cleanList(value).join(", ");
};
