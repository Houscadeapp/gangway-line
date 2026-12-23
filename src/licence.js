// Reads and compares RPSL licence numbers and agency names.
// RPSL: Recruitment and Placement Services Licence, which India's shipping directorate
// gives to agencies that may place seafarers. Pure functions: no page, no clock.

export const REGIONS = ["MUM", "CHN", "KOL", "DEL", "KOC", "VIZ", "GOA", "KDL", "TUT", "PBL"];

/**
 * Reduce a licence number to a key. The official list writes numbers many ways, such as
 * "RPSL/CHN/010", "RPSL-MUM -116" and "397/RPSL-MUM-397".
 *
 * :param raw: Any text that may hold a licence number.
 * :return: A key such as "MUM-116", or null.
 */
export function licenceKey(raw) {
  const text = String(raw ?? "").toUpperCase().replace(/_/g, "-");
  const found = /\b(?:R[PO][SL][SL]\W*|PRSL\W*)?([A-Z]{3})\W*(?:RPSL\W*)?(\d{1,7})/.exec(text);
  if (!found || !REGIONS.includes(found[1])) return null;
  const number = Number.parseInt(found[2], 10);
  return number > 0 ? `${found[1]}-${number}` : null;
}

/**
 * Find every licence number in a message. Unlike licenceKey, it needs the word RPSL
 * beside the number, so "MUM 2 posts" is not read as a licence.
 *
 * :param text: The message.
 * :return: A list of {key, quote}, without repeats.
 */
export function licencesIn(text) {
  const pattern = /\b(?:RPSL|RPS|RPLS)\b[\s\w.:#/\\()-]{0,24}?\b(MUM|CHN|KOL|DEL|KOC|VIZ|GOA|KDL|TUT|PBL)\W{0,4}(\d{1,7})\b|\b(MUM|CHN|KOL|DEL|KOC|VIZ|GOA|KDL|TUT|PBL)\W{0,3}RPSL\W{0,3}(\d{1,7})\b/gi;
  const out = new Map();
  for (const m of String(text ?? "").replace(/_/g, "-").matchAll(pattern)) {
    const key = `${(m[1] || m[3]).toUpperCase()}-${Number.parseInt(m[2] || m[4], 10)}`;
    if (!out.has(key)) out.set(key, { key, quote: m[0].trim() });
  }
  return [...out.values()];
}

const LEGAL = /\b(PRIVATE|PVT|LIMITED|LTD|LLP|LLC|INC|CO|COMPANY|CORPORATION|CORP|OPC|P)\b/g;

/** A name in capitals, with "M/S", punctuation and "Pvt Ltd" words removed. */
export function plainName(raw) {
  return String(raw ?? "")
    .toUpperCase()
    .replace(/\bM\s*\/\s*S\b\.?/g, " ")
    .replace(/&/g, " AND ")
    .replace(/[^A-Z0-9 ]+/g, " ")
    .replace(LEGAL, " ")
    .replace(/\s+/g, " ")
    .trim();
}
