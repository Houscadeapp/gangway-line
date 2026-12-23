// Turns a saved copy of the official licence list into src/register-data.js.
//
//   node tools/build-register.mjs <saved page.html> <YYYY-MM-DD>
//
// Open https://dgma.gov.in/crew-division/list-of-valid-invalid-temporarily-suspended-rpsl,
// show all entries on every tab, save the page, and give the date you saved it.
// Phone numbers, street addresses and full email addresses are left out. Only the company
// part of an address, such as "example.com", is kept, to compare with an offer's sender.
import { readFileSync, writeFileSync } from "node:fs";
import { REGIONS, licenceKey } from "../src/licence.js";

const [file, copyDate] = process.argv.slice(2);
if (!file || !/^\d{4}-\d{2}-\d{2}$/.test(copyDate ?? "")) {
  console.error("Usage: node tools/build-register.mjs <saved page.html> <YYYY-MM-DD>");
  process.exit(2);
}

export const FREE_MAIL = /^(gmail|googlemail|yahoo|ymail|rocketmail|hotmail|outlook|live|msn|rediffmail|rediff|icloud|aol|proton|protonmail|zoho|vsnl|bsnl|mtnl|sify|eth|dataone|indiatimes|satyam|airtelmail)\.|^(vsnl|bsnl|mtnl|sify)/;
const STATUS = { APPROVED: "valid", VALID: "valid", BLOCKED: "blocked", INVALID: "invalid" };
const RANK = { valid: 3, blocked: 2, invalid: 1 };

const clean = (cell) => cell
  .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/\s+/g, " ").trim();
const isoDate = (raw) => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};
const title = (raw) => raw.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

const best = new Map();
for (const tr of readFileSync(file, "utf8").matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
  const c = [...tr[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) => clean(m[1]));
  if (c.length !== 14) continue;
  const status = STATUS[c[13].toUpperCase()];
  const key = licenceKey(c[2]);
  if (!status || !key || !c[1]) continue;
  const printed = /([A-Z]{3})\W*(?:RPSL\W*)?(\d{1,7})/.exec(c[2].toUpperCase().replace(/_/g, "-").replace(/^\d+\s*\/?\s*(?=R)/, ""));
  const number = printed && REGIONS.includes(printed[1]) ? `RPSL-${printed[1]}-${printed[2]}` : c[2];
  const name = c[1].replace(/^\s*M\s*\/\s*S\s*\.?\s*/i, "").replace(/^\s*MS\s+/i, "").replace(/[\s.,]+$/, "");
  const place = [...new Set([c[8] || c[7], c[9]].filter((p) => p && p.toLowerCase() !== "null").map(title))].join(", ");
  const domains = [...new Set((c[12].toLowerCase().match(/@([a-z0-9-]+(?:\.[a-z0-9-]+)+)/g) ?? []).map((d) => d.slice(1)))]
    .filter((d) => !FREE_MAIL.test(d));
  const row = [key, number, name, place, isoDate(c[4]), isoDate(c[5]), status, domains];
  const had = best.get(key);
  if (!had || RANK[status] > RANK[had[6]] || (RANK[status] === RANK[had[6]] && (row[5] ?? "") > (had[5] ?? ""))) best.set(key, row);
}
const rows = [...best.values()].sort((a, b) => a[2].localeCompare(b[2]));
if (rows.length < 500) {
  console.error(`Only ${rows.length} licences read. The page layout may have changed, so nothing was written.`);
  process.exit(1);
}
const count = (s) => rows.filter((r) => r[6] === s).length;
writeFileSync(new URL("../src/register-data.js", import.meta.url), `// Made by tools/build-register.mjs from the official list. Do not edit by hand.
// Each row: key, licence number, agency, place, issued, valid to, status, company email domains.
export const COPY_DATE = "${copyDate}";
export const SOURCE_URL = "https://dgma.gov.in/crew-division/list-of-valid-invalid-temporarily-suspended-rpsl";
export const ROWS = [
${rows.map((r) => JSON.stringify(r)).join(",\n")},
];
`);
console.log(`${rows.length} licences: ${count("valid")} valid, ${count("blocked")} blocked, ${count("invalid")} invalid. With a company email domain: ${rows.filter((r) => r[7].length).length}.`);
