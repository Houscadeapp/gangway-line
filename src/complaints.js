// Keeps complaint drafts for a day, in memory only, so a caller can read theirs on our
// website with the code they were given. Nothing is sent to anyone.
import { randomInt } from "node:crypto";
import { sayDigits } from "./spoken.js";

const DAY = 24 * 60 * 60 * 1000;
const MOST_KEPT = 500;
const WRONG_PER_MINUTE = 10;

export class Complaints {
  constructor({ site, now = Date.now }) {
    this.site = site;
    this.now = now;
    this.drafts = new Map();
    this.wrong = [];
  }

  clean() {
    for (const [code, draft] of this.drafts) if (draft.until <= this.now()) this.drafts.delete(code);
    while (this.drafts.size >= MOST_KEPT) this.drafts.delete(this.drafts.keys().next().value);
  }

  /** Keep a draft and return its code, in a form that can be said aloud. */
  save(text) {
    this.clean();
    let code;
    do code = String(randomInt(100_000_000, 1_000_000_000)); while (this.drafts.has(code));
    this.drafts.set(code, { text, until: this.now() + DAY });
    return {
      code,
      say_code: code.match(/.{3}/g).map(sayDigits).join(", "),
      say_site: this.site.replace(/:\d+$/, "").replace(/\./g, " dot ").replace(/-/g, " dash "),
      note: "Nothing was sent to anyone. For 24 hours they can open the site, type the code, fill in the blanks and email the text to e-Navik. The address is on that page. Say the site and the code slowly, and offer to repeat them.",
    };
  }

  /** :return: {text}, {missing: true} or {wait: true} when too many wrong codes came in. */
  read(raw) {
    this.clean();
    const minuteAgo = this.now() - 60_000;
    this.wrong = this.wrong.filter((t) => t > minuteAgo);
    if (this.wrong.length >= WRONG_PER_MINUTE) return { wait: true };
    const draft = this.drafts.get(String(raw ?? "").replace(/\D/g, ""));
    if (draft) return { text: draft.text };
    this.wrong.push(this.now());
    return { missing: true };
  }
}
