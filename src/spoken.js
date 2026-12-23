// Helps with words that were heard, not typed: names a speech engine spelled its own way,
// digits read out one by one, and licence numbers a voice has to say clearly.
import { plainName } from "./licence.js";

const NUMBER_WORDS = {
  ZERO: "0", ONE: "1", TWO: "2", THREE: "3", FOUR: "4", FIVE: "5", SIX: "6", SEVEN: "7", EIGHT: "8", NINE: "9", TEN: "10",
};
const SPOKEN_DIGITS = {
  ...NUMBER_WORDS, OH: "0", O: "0", TEN: undefined,
  "शून्य": "0", "ज़ीरो": "0", "जीरो": "0", "एक": "1", "दो": "2", "तीन": "3", "चार": "4", "पांच": "5", "पाँच": "5",
  "छह": "6", "छः": "6", "छे": "6", "सात": "7", "आठ": "8", "नौ": "9",
};
const PLACES = {
  MUM: "Mumbai", CHN: "Chennai", KOL: "Kolkata", DEL: "Delhi", KOC: "Kochi",
  VIZ: "Vizag", GOA: "Goa", KDL: "Kandla", TUT: "Tuticorin", PBL: "Port Blair",
};

/** "hi" when the caller is speaking Hindi, in either script. Otherwise "en". */
export function languageOf(text) {
  if (/[\u0900-\u097F]/.test(text)) return "hi";
  const hits = String(text).toLowerCase().match(/\b(?:hai|hain|nahi|nahin|kya|mujhe|mera|mere|paisa|paise|bhai|unhone|usne|bola|maang|maanga|kaise|karo|chahiye|hoon)\b/g);
  return (hits?.length ?? 0) >= 2 ? "hi" : "en";
}

/** Digits said one at a time, such as "one six two double zero", as "16200". */
export function digitsIn(text) {
  const words = String(text ?? "")
    .replace(/[\u0966-\u096F]/g, (d) => String(d.charCodeAt(0) - 0x0966))
    .toUpperCase()
    .split(/[^A-Z0-9\u0900-\u097F]+/);
  let out = "";
  let times = 1;
  for (const word of words) {
    if (word === "DOUBLE" || word === "TRIPLE") {
      times = word === "DOUBLE" ? 2 : 3;
      continue;
    }
    const digits = /^\d+$/.test(word) ? word : SPOKEN_DIGITS[word];
    if (digits) out += digits.repeat(times);
    times = 1;
  }
  return out;
}

/** A name as separate words, written one way however it was heard. */
export function nameWords(raw) {
  const words = plainName(raw).replace(/(\d)([A-Z])/g, "$1 $2").split(" ").map((w) => NUMBER_WORDS[w] ?? w).filter(Boolean);
  const out = [];
  let letters = "";
  for (const word of [...words, ""]) {
    // Letters spelled out, "B S M", are one word.
    if (/^[A-Z]$/.test(word)) {
      letters += word;
      continue;
    }
    if (letters) out.push(letters);
    letters = "";
    if (word) out.push(word);
  }
  return out;
}

/** What a word sounds like, roughly, so "cinergy" meets "SYNERGY". */
export function soundKey(word) {
  if (/\d/.test(word)) return word;
  const w = word
    .replace(/^KN/, "N").replace(/^WR/, "R").replace(/PH/g, "F").replace(/SCH/g, "S").replace(/TCH|CH/g, "X")
    .replace(/SH/g, "S").replace(/CK/g, "K").replace(/QU?/g, "K").replace(/(?<!^)X(?=[AEIOU]|$)/g, "KS")
    .replace(/C(?=[EIY])/g, "S").replace(/C/g, "K").replace(/G(?=[EIY])/g, "J").replace(/Z/g, "S").replace(/W/g, "V")
    .replace(/(?<=[BDGKT])H/g, "").replace(/(?!^)H/g, "");
  const first = /^[AEIOUY]/.test(w) ? "A" : "";
  return first + w.replace(/[AEIOUY]/g, "").replace(/(.)\1+/g, "$1");
}

/** How alike two strings are, from 0 to 1, by the edits needed to turn one into the other. */
export function closeness(a, b) {
  if (a === b) return 1;
  const longest = Math.max(a.length, b.length);
  if (!a.length || !b.length || Math.abs(a.length - b.length) > longest / 2) return 0;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return 1 - row[b.length] / longest;
}

/** Digits with a space between, so a voice reads each one. */
export const sayDigits = (digits) => String(digits).split("").join(" ");

/** "MUM-162077" as a voice should say it. */
export function sayLicence(key) {
  const [region, number] = String(key).split("-");
  return `R P S L, ${PLACES[region] ?? sayDigits(region)}, ${sayDigits(number)}`;
}

const SHORT_WORDS = new Set(["SEA", "AND", "THE", "OF", "FOR", "AIR", "BAY", "SUN", "SKY", "ACE", "NEW", "ALL", "ONE", "RED", "ICE"]);

/** An agency's name as a voice should say it: no "Pvt Ltd", and initials left as letters. */
export function sayName(raw) {
  return String(raw ?? "").toUpperCase()
    .replace(/\bM\s*\/\s*S\b\.?/g, " ").replace(/&/g, " AND ")
    .replace(/\b(?:PRIVATELTD|PRIVATE|PVT|LIMITED|LTD|LLP|OPC)\b\.?/g, " ")
    .replace(/[^A-Z0-9 ]+/g, " ").trim().split(/\s+/)
    .map((w) => {
      if (SHORT_WORDS.has(w)) return w.toLowerCase().replace(/^(?!and$|of$|for$|the$)./, (c) => c.toUpperCase());
      return w.length <= 3 || !/[AEIOUY]/.test(w) ? w : w[0] + w.slice(1).toLowerCase();
    })
    .join(" ");
}
