// Runs a check from start to finish: the seafarer hangs up, the line phones the agency's
// office, then calls the seafarer back with the answer.
import { randomUUID } from "node:crypto";
import { Desk } from "./desk.js";

const PHONE = /^\+[1-9]\d{7,14}$/;
// Twilio spells ANONYMOUS, RESTRICTED or UNAVAILABLE on the keypad when a number is hidden.
const HIDDEN = new Set(["+266696687", "+7378742833", "+86282452253"]);

/** Whether offices in India are likely to be open: Monday to Saturday, 10 am to 6 pm. */
export function officeHours(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", weekday: "short", hour: "2-digit", hourCycle: "h23" }).formatToParts(now).map((p) => [p.type, p.value]));
  return parts.weekday !== "Sun" && Number(parts.hour) >= 10 && Number(parts.hour) < 18;
}

/** Words a stranger will hear on the phone: short, and only letters, digits and simple marks. */
function plainWords(raw, mostWords) {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!text || text.length > 80 || text.split(" ").length > mostWords) return null;
  if (!/^[\p{L}\p{M}\d .,'&-]+$/u.test(text) || /\d{5}/.test(text.replace(/[ .,-]/g, ""))) return null;
  return text.replace(/[.,]+$/, "");
}

export class OfficeChecks {
  /**
   * :param offices: Map from licence key to {phone, test}.
   * :param place: Called with ("office" or "callback", check) to make a phone call.
   */
  constructor({ offices, place, limits, today, isOpen = officeHours, log = () => {} }) {
    Object.assign(this, { offices, place, limits, today, isOpen, log });
    this.running = new Map();
    this.refused = new Set();
    this.day = "";
    this.counts = new Map();
  }

  available(key) {
    return this.offices.has(key) && !this.refused.has(key);
  }

  counted(name) {
    if (this.day !== this.today()) {
      this.day = this.today();
      this.counts.clear();
    }
    return this.counts.get(name) ?? 0;
  }

  /**
   * Agree to a check. The office is phoned after the seafarer's call ends.
   *
   * :return: {ok: true, check} or {ok: false, reason}, where reason is for the model.
   */
  request({ caller, agency, person, job, sheet, conversation }) {
    const no = (reason) => ({ ok: false, reason });
    if (!agency) return no("No agency has been found yet. Find it on the list first.");
    if (sheet.standing() !== "valid") return no("This agency has no valid licence, so there is nothing to ask. The answer is already stop.");
    const office = this.offices.get(agency.key);
    if (!office || this.refused.has(agency.key)) return no("This line cannot phone that agency. Tell the caller to phone the office themself, on the number on the official list, never on a number the agent gave.");
    if (!PHONE.test(caller ?? "") || HIDDEN.has(caller)) return no("The caller's number is hidden, so the line cannot call them back. They can call again with their number showing.");
    if (!this.limits.callbackCountries.some((code) => caller.startsWith(code))) return no("The line cannot call back to that country.");
    const who = plainWords(person, 5);
    if (!who) return no("person_name must be a short name of a person, in letters only.");
    const what = plainWords(job, 12);
    if (!what) return no("job must be a few plain words, such as: second officer on an oil tanker.");
    if (!office.test && !this.isOpen()) return no("The office is likely closed. The line phones offices Monday to Saturday, 10 am to 6 pm India time. Ask the caller to call again then.");
    if ([...this.running.values()].some((c) => c.caller === caller)) return no("A check for this caller is already on its way.");
    if (this.counted("all") >= this.limits.checksPerDay || this.counted(caller) >= this.limits.checksPerCaller || (!office.test && this.counted(agency.key) >= this.limits.checksPerOffice)) {
      return no("The line has made all the office calls it may make today. They can phone the office themself, on the number on the official list.");
    }
    for (const name of ["all", caller, agency.key]) this.counts.set(name, this.counted(name) + 1);
    const check = {
      id: randomUUID(), key: agency.key, office, caller, sheet, conversation, language: conversation.language,
      desk: new Desk({ agency: agency.agency, person: who, job: what }), state: "waiting", tries: 0,
    };
    this.running.set(check.id, check);
    this.log("office-check", { check: check.id, state: "agreed" });
    return { ok: true, check };
  }

  later(ms, work) {
    setTimeout(() => void work().catch((error) => this.log("trouble", { error: error.message })), ms).unref?.();
  }

  /** The seafarer's call is over, so phone the office. */
  begin(check) {
    if (check.state !== "waiting") return;
    check.state = "office";
    this.later(this.limits.callDelayMs, async () => {
      try {
        await this.place("office", check);
      } catch (error) {
        this.log("trouble", { check: check.id, error: error.message, status: error.status });
        this.officeDone(check);
      }
    });
  }

  /** The office call is over, however it went. Safe to call more than once. */
  officeDone(check) {
    if (check.state !== "office") return;
    check.state = "callback";
    if (check.desk.doNotCall) {
      this.refused.add(check.key);
      this.log("do-not-call", { licence: check.key });
    }
    const { outcome, person } = check.desk;
    check.sheet.officeSaid({ key: check.key, outcome, person });
    this.log("office-check", { check: check.id, state: "answered", outcome });
    this.callBack(check, this.limits.callDelayMs);
  }

  callBack(check, delay) {
    check.tries += 1;
    this.later(delay, async () => {
      try {
        await this.place("callback", check);
      } catch (error) {
        this.log("trouble", { check: check.id, error: error.message, status: error.status });
        this.callbackDone(check);
      }
    });
  }

  /** The seafarer has heard the answer, so their number is no longer needed. */
  told(check) {
    this.running.delete(check.id);
    this.log("office-check", { check: check.id, state: "told" });
  }

  /** The call back is over. If the seafarer did not hear the answer, try once more. */
  callbackDone(check) {
    if (!this.running.has(check.id)) return;
    if (check.tries >= 2) {
      this.running.delete(check.id);
      this.log("office-check", { check: check.id, state: "not reached" });
    } else {
      this.callBack(check, this.limits.retryMs);
    }
  }
}
