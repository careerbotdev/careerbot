import { countryCode, countryName, countryNameList, type Place } from "./limitBuckets";
import { SETUP_LABELS, type Setup } from "./roleDetails";

// The Roles page's location filter: what a place someone types or picks means, and whether a role is there. A place is
// a US state (by name or code), a country (by name or code), or any other words (a city, a region), in any mix:
// "Texas", "TX", "Austin, TX", "United States", "London, UK". A role is there when it's in every state and country the
// place names, and one of its locations has the other words, in that state when both are named. Austin, TX is in Texas
// and in the United States; a well-known city named without its state is placed in it.

export const US_STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia",
  FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine",
  MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada",
  NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon",
  PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia",
  WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};
const STATE_BY_NAME: Record<string, string> = Object.fromEntries(Object.entries(US_STATES).map(([code, name]) => [name.toLowerCase(), code]));
// Well-known US cities often listed without their state.
const CITY_STATES: Record<string, string> = {
  "new york city": "NY", nyc: "NY", manhattan: "NY", brooklyn: "NY", "san francisco": "CA", sf: "CA", "los angeles": "CA", "san diego": "CA", "san jose": "CA",
  "palo alto": "CA", "mountain view": "CA", "santa clara": "CA", sunnyvale: "CA", "menlo park": "CA", "el segundo": "CA", hawthorne: "CA", irvine: "CA",
  oakland: "CA", seattle: "WA", redmond: "WA", bellevue: "WA", austin: "TX", dallas: "TX", houston: "TX", "san antonio": "TX", boston: "MA", cambridge: "MA",
  chicago: "IL", denver: "CO", boulder: "CO", atlanta: "GA", miami: "FL", phoenix: "AZ", philadelphia: "PA", pittsburgh: "PA", raleigh: "NC",
  nashville: "TN", "salt lake city": "UT", minneapolis: "MN", detroit: "MI", huntsville: "AL", reston: "VA", mclean: "VA", "washington dc": "DC", "washington d.c.": "DC", "d.c.": "DC",
};

const lower = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
// A place's parts: "Austin, TX 78701" → austin, tx 78701; "US-TX-Austin" → us, tx, austin; "Winston-Salem" stays whole.
const partsOf = (place: string) =>
  lower(place)
    .split(/[,;/|()]|\s[-–]\s|(?<=(?:^|[^a-z])[a-z]{2})-|-(?=[a-z]{2}(?:[^a-z]|$))/)
    .map((s) => s.trim())
    .filter(Boolean);
// A part that names a US state: its code (with a ZIP code after it or not), its name, or a well-known city in it.
const stateOf = (part: string): string | undefined => {
  const code = part.match(/^([a-z]{2})(?: \d{5})?$/)?.[1]?.toUpperCase();
  if (code && US_STATES[code]) return code;
  return STATE_BY_NAME[part] ?? CITY_STATES[part];
};

// The states a place names. "Washington, DC" is DC, not the state.
function statesIn(place: string) {
  const parts = partsOf(place);
  const states = new Set(parts.flatMap((p) => stateOf(p) ?? []));
  if (states.has("DC")) states.delete("WA");
  return states;
}

// Strong signs (a country or a well-known city) win over a region code, which may also name a country.
const CITIES: Record<string, string> = {
  bengaluru: "IN", bangalore: "IN", hyderabad: "IN", pune: "IN", mumbai: "IN", delhi: "IN", gurgaon: "IN", gurugram: "IN", noida: "IN", chennai: "IN",
  london: "GB", manchester: "GB", edinburgh: "GB", cambridge: "GB", paris: "FR", berlin: "DE", munich: "DE", hamburg: "DE", jakarta: "ID", singapore: "SG",
  toronto: "CA", vancouver: "CA", montreal: "CA", ottawa: "CA", dublin: "IE", tokyo: "JP", sydney: "AU", melbourne: "AU", "tel aviv": "IL", amsterdam: "NL",
  zurich: "CH", "sao paulo": "BR", "são paulo": "BR", "mexico city": "MX", seoul: "KR", warsaw: "PL", krakow: "PL", bucharest: "RO", madrid: "ES", barcelona: "ES",
  stockholm: "SE", copenhagen: "DK", oslo: "NO", helsinki: "FI", lisbon: "PT", prague: "CZ", "buenos aires": "AR", bogota: "CO", manila: "PH", "ho chi minh": "VN",
  dubai: "AE", "abu dhabi": "AE", riyadh: "SA", shanghai: "CN", beijing: "CN", shenzhen: "CN", taipei: "TW", "hong kong": "HK", "kuala lumpur": "MY", bangkok: "TH",
};
const NOT_COUNTRIES: Record<string, true> = { georgia: true, jordan: true, chad: true, niger: true, america: true };
const countryPatterns = countryNameList()
  .filter(([name]) => name.length > 3 && !NOT_COUNTRIES[name])
  .map(([name, code]) => [new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"), code] as const);
const cityPatterns = Object.entries(CITIES).map(([name, code]) => [new RegExp(`\\b${name}\\b`, "i"), code] as const);

export function jobCountries(place: string) {
  const found = new Set<string>();
  for (const [re, code] of countryPatterns) if (re.test(place)) found.add(code);
  if (/\b(uk|england|scotland|wales)\b/i.test(place)) found.add("GB");
  if (/\b(usa|u\.s\.a?\.?|us)\b/i.test(place)) found.add("US");
  if (!found.size) {
    // Workday/Oracle-style leading uppercase ISO country prefix ("PH, Taguig", "PL - Warsaw"), skipping US state codes.
    const prefix = place.trim().match(/^([A-Z]{2})(?:[,/-]\s*|\s+-\s+)/)?.[1];
    if (prefix && !US_STATES[prefix]) {
      const code = countryCode(prefix);
      if (code) found.add(code);
    }
  }
  if (!found.size) {
    for (const [re, code] of cityPatterns) if (re.test(place)) found.add(code);
    if (!found.size && (statesIn(place).size || /\b(portland|columbus|arlington|washington,? d\.?c)\b/i.test(place))) found.add("US");
  }
  return [...found];
}

// What a typed or picked place names: US states, countries, and other words (a city or region).
export function parsePlace(term: string) {
  const states: string[] = [];
  const countries: string[] = [];
  const words: string[] = [];
  for (const part of partsOf(term)) {
    // A city is words to find, never a state to require: Cambridge is also in England.
    const state = CITY_STATES[part] ? undefined : stateOf(part);
    const country = state ? undefined : countryCode(part);
    if (state) states.push(state);
    else if (country) countries.push(country);
    else words.push(part);
  }
  return { states, countries, words };
}

// Whether a role is in a place. `places`: its locations (any case); `countries`: the countries they name (ISO codes).
// A role outside the US doesn't count as in a state because of a code like "DE" (Berlin, DE is Germany).
export function inPlace(term: string, role: { places: string[]; countries: string[] }) {
  const want = parsePlace(term);
  if (!want.states.length && !want.countries.length && !want.words.length) return true;
  const places = role.places.map(lower);
  const us = !role.countries.length || role.countries.includes("US");
  const statesByPlace = places.map((p) => (us ? statesIn(p) : new Set<string>()));
  const roleStates = new Set(statesByPlace.flatMap((s) => [...s]));
  const roleCountries = new Set([...role.countries, ...(roleStates.size ? ["US"] : [])]);
  if (!want.countries.every((c) => roleCountries.has(c))) return false;
  if (!want.words.length) return want.states.every((s) => roleStates.has(s));
  // The words and the states in one location ("Austin, TX" isn't Austin in one place and Texas in another); a location
  // that names no state takes the role's.
  return places.some((p, i) => {
    const states = statesByPlace[i].size ? statesByPlace[i] : roleStates;
    return want.words.every((w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`).test(p)) && want.states.every((s) => states.has(s));
  });
}

// The states and countries a place is in. `countries`: those it names, when known (ISO codes).
function regionOf(place: string, countries: string[]) {
  const states = !countries.length || countries.includes("US") ? statesIn(place) : new Set<string>();
  return { states, countries: new Set([...countries, ...(states.size ? ["US"] : [])]) };
}
const disjoint = (a: Set<string>, b: Set<string>) => ![...a].some((x) => b.has(x));

// Whether a role's place is one they'll work in: "in" when it's there (a city named without its state counts when the
// role's place names no state), "out" when it's in another state or country, else "unknown" (another city in the same
// state: how far it is isn't known).
type JobPlace = Place & { countries: string[] };
function placeVerdict(allowed: Place, job: JobPlace): "in" | "out" | "unknown" {
  if (allowed.miles && allowed.lat !== undefined && allowed.lng !== undefined && job.lat !== undefined && job.lng !== undefined) {
    const rad = Math.PI / 180;
    const h = Math.sin(((job.lat - allowed.lat) * rad) / 2) ** 2 + Math.cos(allowed.lat * rad) * Math.cos(job.lat * rad) * Math.sin(((job.lng - allowed.lng) * rad) / 2) ** 2;
    return 2 * 3958.8 * Math.asin(Math.sqrt(h)) <= allowed.miles ? "in" : "out";
  }
  const role = { places: [job.place], countries: job.countries };
  const want = parsePlace(allowed.place);
  const theirs = regionOf(allowed.place, want.countries);
  const its = regionOf(job.place, job.countries);
  if (theirs.countries.size && its.countries.size && disjoint(theirs.countries, its.countries)) return "out";
  if (inPlace(allowed.place, role)) return "in";
  if (want.words.length && !its.states.size && inPlace(want.words.join(", "), role)) return "in";
  if (theirs.states.size && its.states.size) return disjoint(theirs.states, its.states) ? "out" : "unknown";
  return "unknown";
}

const COUNTRY_WORDS: Record<string, string> = { US: "the US", GB: "the UK" };
const countryWords = (codes: string[]) => codes.map((c) => COUNTRY_WORDS[c] ?? countryName(c)).join(" or ");
// A place by its first part: "San Francisco, CA" → San Francisco.
const short = (place: string) => {
  const first = place.split(",")[0].trim();
  return first.length > 2 ? first : place.trim();
};

// A single viable place suffices. An ambiguous alternative is not evidence every location fails.
// A remote option bypasses distance, never a country restriction.
export function checkLocation(rule: Record<string, unknown>, setups: Setup[], places: JobPlace[]) {
  const modes = rule.modes as Setup[] | undefined;
  const countries = (rule.countries as string[] | undefined) ?? [];
  const near = (rule.places as Place[] | undefined) ?? [];
  const options = setups.filter((s) => !modes || modes.includes(s));
  const remote = options.includes("remote");
  const remoteAllowed = !modes || modes.includes("remote");
  const modeConflict = !!setups.length && !options.length;
  const needsSetup = !setups.length && (modes || near.length);
  const locations = places.map((p) => {
    if (countries.length && p.countries.length && !p.countries.some((c) => countries.includes(c))) return "out";
    if (near.length && !remote && !remoteAllowed) {
      const matches = near.map((a) => placeVerdict(a, p));
      if (!matches.includes("in") && !matches.includes("unknown")) return "out";
    }
    if (needsSetup || (countries.length && !p.countries.length)) return "unknown";
    if (remote || !near.length) return "in";
    const matches = near.map((a) => placeVerdict(a, p));
    return matches.includes("in") ? "in" : matches.includes("unknown") ? "unknown" : "out";
  });
  if (!modeConflict && !(locations.length && locations.every((x) => x === "out"))) {
    if (needsSetup) return { verdict: "unknown", reason: "Work setup isn’t stated" } as const;
    if ((countries.length || (near.length && !remote)) && !locations.includes("in"))
      return { verdict: "unknown", reason: `Check whether you can work ${near.length && !remote ? `near ${near.map((p) => short(p.place)).join(" or ")}` : `in ${countryWords(countries)}`}` } as const;
    return { verdict: "pass", reason: "Location fits" } as const;
  }
  const actual = [...new Set(places.flatMap((p) => p.countries))];
  const abroad = countries.length && actual.length && !actual.some((c) => countries.includes(c));
  const where = places.length ? ` in ${short(places[0].place)}${places.length > 1 ? ` +${places.length - 1}` : ""}` : "";
  const what = abroad ? `${remote ? "Remote in" : "In"} ${countryWords(actual)}` : setups.length ? setups.map((s) => SETUP_LABELS[s]).join(" or ") + where : `In ${short(places[0].place)}${places.length > 1 ? ` +${places.length - 1}` : ""}`;
  const local = (modes ?? ["hybrid", "onsite"]).filter((m) => m !== "remote");
  const from = near.length ? `from ${near.map((p) => short(p.place)).join(" or ")}` : countries.length ? `in ${countryWords(countries)}` : "";
  const how = modes && (local.length === 1 || !from) ? local.map((m) => SETUP_LABELS[m].toLowerCase()).join(" or ") : "";
  const ways = [local.length && [how, from].filter(Boolean).join(" "), (!modes || modes.includes("remote")) && `remote${abroad ? ` in ${countryWords(countries)}` : ""}`].filter(Boolean);
  return { verdict: "fail", reason: `${what}; you work ${ways.join(" or ")}` } as const;
}

export type PlaceOption = { value: string; label: string; keywords?: string[] };

// A place as it was read, in lower case, shown in title case: "austin, tx" → "Austin, TX".
export function showPlace(place: string) {
  return lower(place)
    .split(/(\s+|,|-|\/|\(|\))/)
    .map((w) => (/^[a-z]{2}$/.test(w) && (US_STATES[w.toUpperCase()] || countryName(w.toUpperCase()) !== w.toUpperCase()) ? w.toUpperCase() : w.replace(/^[a-zà-ÿ]/, (c) => c.toUpperCase())))
    .join("");
}

// What the location filter suggests: the places in their roles (most common first, not "Remote"), then the states and
// countries they're in, then every other US state and country. Each state and country can be found by its code.
export function placeOptions(rolePlaces: string[], roleCountries: string[], cap = 200): PlaceOption[] {
  const counts = new Map<string, number>();
  for (const p of rolePlaces) {
    const key = lower(p).replace(/^(hybrid|on-?site|in office)\s*[-–:]\s*/, "");
    if (key && !/remote|anywhere|multiple|various|locations?$/.test(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const seenStates = new Set([...counts.keys()].flatMap((p) => [...statesIn(p)]));
  const seenCountries = new Set([...roleCountries, ...(seenStates.size ? ["US"] : [])]);
  const state = (code: string): PlaceOption => ({ value: US_STATES[code], label: US_STATES[code], keywords: [code] });
  const country = (code: string): PlaceOption => ({ value: countryName(code), label: countryName(code), keywords: code === "US" ? ["US", "USA", "America"] : code === "GB" ? ["UK", "GB"] : [code] });
  const countries = [...new Set(countryNameList().map(([, code]) => code))];
  const out: PlaceOption[] = [
    ...[...seenCountries].map(country),
    ...[...seenStates].sort().map(state),
    ...[...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, cap).map(([p]) => ({ value: showPlace(p), label: showPlace(p) })),
    ...Object.keys(US_STATES).filter((c) => !seenStates.has(c)).map(state),
    ...countries.filter((c) => !seenCountries.has(c)).map(country).sort((a, b) => a.label.localeCompare(b.label)),
  ];
  const seen = new Set<string>();
  return out.filter((o) => !seen.has(o.label.toLowerCase()) && !!seen.add(o.label.toLowerCase()));
}
