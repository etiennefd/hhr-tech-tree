export interface FilterState {
  fields: Set<string>;
  subfields: Set<string>; // New filter type for subfields
  countries: Set<string>;
  cities: Set<string>;
  recognition: Set<string>; // Prize/award/landmark names, e.g. "Nobel Prize in Physics"
}
