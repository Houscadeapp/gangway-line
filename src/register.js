// Answers "is this agency on the official licence list?" for a name or number that was
// spoken. A name that only sounds alike is never reported as found: the caller is asked.
import { COPY_DATE, ROWS, SOURCE_URL } from "./register-data.js";
import { REGIONS, licenceKey } from "./licence.js";
import { closeness, digitsIn, nameWords, sayDigits, sayLicence, sayName, soundKey } from "./spoken.js";

/** Today's date in India, as YYYY-MM-DD. */
export function todayInIndia() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
}

/** "2026-12-22" as "22 December 2026". */
export function longDate(iso) {
  if (!iso) return "not given";
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
}

function agentFrom([key, licence, agency, place, issued, validTo, status]) {
  const words = nameWords(agency);
  return { key, licence, agency, place, issued, validTo, status, words, joined: words.join("") };
}

const AGENTS = ROWS.map(agentFrom);
const BY_KEY = new Map(AGENTS.map((a) => [a.key, a]));

// "MARINE" is in hundreds of names and says little. Each word counts for more the fewer
// names it is in.
const SEEN = new Map();
for (const a of AGENTS) for (const w of new Set(a.words)) SEEN.set(w, (SEEN.get(w) ?? 0) + 1);
const SOUNDS = new Map([...SEEN.keys()].map((w) => [w, soundKey(w)]));
const weight = (word) => Math.log(1 + AGENTS.length / (SEEN.get(word) ?? 1));

/** A pretend agency, for trying the office call without troubling a real one. */
export const TEST_KEY = "MUM-9000009";
export function addTestAgency() {
  if (BY_KEY.has(TEST_KEY)) return;
  const agent = { ...agentFrom([TEST_KEY, "TEST 9000009", "BLUE HARBOUR TEST AGENCY", "Mumbai", "2026-12-01", "2027-12-31", "valid"]), test: true };
  AGENTS.push(agent);
  BY_KEY.set(TEST_KEY, agent);
  for (const w of new Set(agent.words)) {
    SEEN.set(w, (SEEN.get(w) ?? 0) + 1);
    SOUNDS.set(w, soundKey(w));
  }
}

export const COPY = { date: COPY_DATE, dateText: longDate(COPY_DATE), source: SOURCE_URL, total: AGENTS.length };

/** Where an agency stands on a date: "valid", "ended", "blocked" or "invalid". */
export function standingOf(agent, today) {
  return agent.status === "valid" && agent.validTo && agent.validTo < today ? "ended" : agent.status;
}

const MEANING = {
  valid: (a) => `valid until ${longDate(a.validTo)}`,
  ended: (a) => `listed as valid, but its licence period ended on ${longDate(a.validTo)}`,
  blocked: () => "suspended",
  invalid: () => "no longer valid",
};

/** One agency as plain data, with the words a voice should use. */
export function describe(agent, today) {
  const standing = standingOf(agent, today);
  return {
    licence: agent.licence, key: agent.key, agency: agent.agency, place: agent.place, standing,
    say_name: sayName(agent.agency), say_licence: agent.test ? `test number ${sayDigits(agent.key.split("-")[1])}` : sayLicence(agent.key), say_status: MEANING[standing](agent),
    ...(agent.test ? { test: true } : {}),
  };
}

export const agentByKey = (key) => BY_KEY.get(key) ?? null;

/** How well a heard word fits a word on the list, from 0 to 1. */
function wordMatch(word, sound, listed) {
  const spelled = closeness(word, listed);
  if (spelled === 1) return 1;
  if (/\d/.test(word) || /\d/.test(listed)) return 0;
  let best = word.length >= 4 && spelled >= 0.75 ? spelled * 0.95 : 0;
  if (sound.length >= 2) {
    const heard = closeness(sound, SOUNDS.get(listed));
    if (heard === 1) best = Math.max(best, 0.9);
    else if (sound.length >= 4 && heard >= 0.75) best = Math.max(best, heard * 0.85);
  }
  return best;
}

/** For each word heard, the words on the list it could be, with how well each fits. */
function candidates(words) {
  return words.map((word) => {
    const sound = soundKey(word);
    const fits = new Map();
    for (const listed of SOUNDS.keys()) {
      const fit = wordMatch(word, sound, listed);
      if (fit > 0) fits.set(listed, fit);
    }
    return { weight: weight(word), fits };
  });
}

const total = (heard) => heard.reduce((sum, h) => sum + h.weight, 0);
const fit = (heard, agent) => heard.reduce((sum, h) => sum + h.weight * Math.max(0, ...agent.words.map((w) => h.fits.get(w) ?? 0)), 0);

function scoreAll(words) {
  const joined = words.join("");
  const heard = candidates(words);
  const most = total(heard);
  const scored = [];
  for (const agent of AGENTS) {
    if (agent.joined === joined) {
      scored.push({ agent, score: 2 });
      continue;
    }
    // A speech engine may split or join words: "ocean sparkle", "oceansparkle".
    const whole = joined.length >= 6 ? closeness(joined, agent.joined) : 0;
    const score = Math.max(fit(heard, agent) / most, whole >= 0.85 ? whole : 0);
    if (score >= 0.72) scored.push({ agent, score: score - agent.words.length * 0.004 });
  }
  return scored;
}

/**
 * Find agencies by the name a caller said.
 *
 * :return: {exact, matches, more}. exact is true only when every word is the same, and
 *   false when that agency has no valid licence but one with nearly the same name does. vague is true when
 *   the words fit too many agencies to read out.
 */
export function findByName(name, today, limit = 3) {
  const words = nameWords(name).filter((w) => w !== "AND");
  if (words.join("").replace(/[^A-Z]/g, "").length < 3) return { exact: false, matches: [], more: 0, vague: true };
  let scored = scoreAll(words);
  if (!scored.some((s) => s.score >= 0.9)) {
    // One word may have been heard as two: "a polo", "burn hard".
    for (let i = 0; i + 1 < words.length && i < 5; i += 1) {
      const merged = scoreAll([...words.slice(0, i), words[i] + words[i + 1], ...words.slice(i + 2)]);
      // Joining words is a guess, so it can never count as the same name.
      for (const m of merged) scored.push({ agent: m.agent, score: Math.min(m.score, 0.95) });
    }
    const best = new Map();
    for (const s of scored) if (!(best.get(s.agent)?.score >= s.score)) best.set(s.agent, s);
    scored = [...best.values()];
  }
  if (!scored.length) return { exact: false, matches: [], more: 0 };
  const rank = { valid: 0, ended: 1, blocked: 2, invalid: 3 };
  scored.sort((a, b) => b.score - a.score || rank[standingOf(a.agent, today)] - rank[standingOf(b.agent, today)]);
  let exact = scored[0].score === 2;
  let kept = exact ? scored.filter((s) => s.score === 2) : scored.filter((s) => s.score >= scored[0].score - 0.12);
  // An old company with no valid licence may have a valid one with nearly the same name.
  if (exact && standingOf(scored[0].agent, today) !== "valid") {
    const own = scored[0].agent;
    const twins = scored.filter((s) => s.score < 2 && standingOf(s.agent, today) === "valid"
      && ` ${s.agent.words.join(" ")} `.includes(` ${own.words.join(" ")} `));
    if (twins.length) {
      exact = false;
      kept = [scored[0], ...twins];
    }
  }
  if (!exact && kept.length > 6) return { exact: false, matches: [], more: kept.length, vague: true };
  return { exact, matches: kept.slice(0, limit).map((s) => describe(s.agent, today)), more: Math.max(0, kept.length - limit) };
}

/** Find agencies by a licence number, typed on a keypad or said aloud. */
export function findByNumber(raw, today, limit = 3) {
  const key = licenceKey(String(raw ?? "").replace(/mumbai/i, "MUM").replace(/chennai/i, "CHN").replace(/kolkata/i, "KOL")
    .replace(/delhi/i, "DEL").replace(/kochi|cochin/i, "KOC").replace(/vizag|visakhapatnam/i, "VIZ").replace(/kandla/i, "KDL").replace(/tuticorin/i, "TUT"));
  if (key) {
    const agent = BY_KEY.get(key);
    return { digits: key.split("-")[1], matches: agent ? [describe(agent, today)] : [], more: 0 };
  }
  const digits = digitsIn(raw);
  if (!digits || digits.length > 7) return { digits, matches: [], more: 0, unreadable: true };
  const hits = REGIONS.map((r) => BY_KEY.get(`${r}-${Number(digits)}`)).filter(Boolean);
  return { digits, matches: hits.slice(0, limit).map((a) => describe(a, today)), more: Math.max(0, hits.length - limit) };
}

/** Whether a name a caller gave could be this agency's. */
export function soundsLike(name, agent) {
  const words = nameWords(name).filter((w) => w !== "AND");
  if (!words.length) return true;
  const heard = candidates(words);
  return fit(heard, agent) / total(heard) >= 0.45;
}
