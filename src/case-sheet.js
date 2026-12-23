// What the caller has said so far, and what it means. Fixed rules decide here, not the
// model: the model only fills in the sheet, and the same sheet always gives the same answer.
import { COPY, agentByKey, describe, findByName, findByNumber, longDate, soundsLike, standingOf } from "./register.js";
import { sayDigits } from "./spoken.js";

/** The facts the model may write down. Each value outside these lists is refused. */
export const FIELDS = {
  agent_name: { type: "string", description: "The agency's name as the caller said it. Leave out words such as private limited." },
  licence_number: { type: "string", description: "The RPSL licence number, in digits, with the region if they said it: \"MUM 162077\" or \"162077\". Also use it to pick one of the matches after the caller confirms: send that match's licence." },
  gave_no_licence: { type: "boolean", description: "true if the agent refused to give a licence number, or said none is needed." },
  money_asked: { type: "string", enum: ["yes", "no"], description: "Has the agent asked the caller to pay anything?" },
  money_for: { type: "string", enum: ["job_or_processing", "visa_or_ticket", "deposit", "training_course", "medical_cdc_or_passport", "other"], description: "What the agent said the money is for." },
  amount: { type: "string", description: "The amount with its currency, such as \"50,000 rupees\"." },
  pay_to: { type: "string", enum: ["personal_account_or_upi", "company_account", "cash"], description: "Where the agent wants the money sent." },
  already_paid: { type: "boolean", description: "true if the caller has already paid something." },
  papers_asked: { type: "string", enum: ["none", "copies", "originals"], description: "Which papers the agent asked for: passport, CDC or certificates." },
  offers_false_papers: { type: "boolean", description: "true if the agent offers to arrange certificates, a CDC or sea time the caller has not earned." },
  no_interview: { type: "boolean", description: "true if the job is promised without an interview." },
  rushed: { type: "boolean", description: "true if the agent says to pay or decide today, or that few seats are left." },
  visit_visa: { type: "boolean", description: "true if the agent wants the caller to travel on a tourist or visit visa." },
};

const PAY_REASON = "Seafarers do not pay to be recruited or placed, under the Maritime Labour Convention. The shipowner pays for visas. Only the caller's own medical certificate, CDC and passport can be their cost.";

export const VERDICT_LINES = {
  en: {
    stop: "Stop. Do not pay, and do not send your passport or C D C.",
    paid: "Stop. Do not pay anything more, and do not send your passport or C D C.",
  },
  hi: {
    stop: "रुकिए। पैसे मत दीजिए, और अपना पासपोर्ट या सी डी सी मत भेजिए।",
    paid: "रुकिए। अब और पैसे मत दीजिए, और अपना पासपोर्ट या सी डी सी मत भेजिए।",
  },
};

export class CaseSheet {
  /**
   * :param canPhone: Whether the line may phone the office of a licence, given its key.
   */
  constructor({ today, canPhone = () => false }) {
    this.today = today;
    this.canPhone = canPhone;
    this.office = null;
    this.facts = {};
    this.agency = null;
    this.matches = [];
    this.lookup = null;
    this.saidStop = false;
  }

  /** Why these facts cannot be written down, or null. */
  static refuse(facts) {
    if (!facts || typeof facts !== "object" || Array.isArray(facts)) return "Send an object of facts.";
    for (const [name, value] of Object.entries(facts)) {
      const field = FIELDS[name];
      if (!field) return `There is no field called ${name}.`;
      if (typeof value !== field.type) return `${name} must be a ${field.type}.`;
      if (field.enum && !field.enum.includes(value)) return `${name} must be one of: ${field.enum.join(", ")}.`;
      if (typeof value === "string" && value.length > 160) return `${name} is too long.`;
    }
    return Object.keys(facts).length ? null : "Send at least one fact.";
  }

  /**
   * Write down new facts and judge the whole sheet again.
   *
   * :param typed: true when the number came from the keypad, so it cannot be misheard.
   */
  update(facts, { typed = false } = {}) {
    const reason = CaseSheet.refuse(facts);
    if (reason) return { ok: false, reason };
    Object.assign(this.facts, facts);
    if (facts.licence_number) this.lookUpNumber(facts.licence_number, typed);
    else if (facts.agent_name) this.lookUpName(facts.agent_name);
    return this.judge();
  }

  lookUpNumber(raw, typed) {
    const found = findByNumber(raw, this.today);
    this.matches = found.matches;
    this.agency = found.matches.length === 1 ? agentByKey(found.matches[0].key) : null;
    this.lookup = { by: "number", typed, digits: found.digits, unreadable: Boolean(found.unreadable), found: found.matches.length, more: found.more };
  }

  lookUpName(name) {
    // A confirmed licence stays unless the new name is clearly another agency.
    if (this.agency && this.lookup?.by === "number" && soundsLike(name, this.agency)) return;
    const found = findByName(name, this.today);
    this.matches = found.matches;
    this.agency = found.exact && found.matches.length === 1 ? agentByKey(found.matches[0].key) : null;
    this.lookup = { by: "name", vague: Boolean(found.vague), found: found.matches.length, more: found.more };
  }

  /** Where the agency's licence stands today, or null before one is found. */
  standing() {
    return this.agency ? standingOf(this.agency, this.today) : null;
  }

  /** The line phoned the agency's office, and this is what came of it. */
  officeSaid({ key, outcome, person }) {
    this.office = { key, outcome, person };
  }

  signs() {
    const f = this.facts;
    const out = [];
    const add = (level, id, why) => out.push({ level, id, why });
    if (this.agency) {
      const standing = standingOf(this.agency, this.today);
      const { say_name: name, say_status: status } = describe(this.agency, this.today);
      if (standing !== "valid") add("stop", `licence-${standing}`, `The official list shows ${name}'s licence as ${status}.`);
      if (f.agent_name && this.lookup?.by === "number" && !soundsLike(f.agent_name, this.agency)) {
        add("care", "other-name", `That licence number belongs to ${name}, not to the name the agent gave. Ask the agent why.`);
      }
    } else if (this.lookup?.by === "number" && !this.lookup.unreadable && !this.lookup.found) {
      // A number that was heard may have been misheard, so only a typed one is a stop.
      add(this.lookup.typed ? "stop" : "care", "licence-not-found", `Licence number ${sayDigits(this.lookup.digits)} is not in our copy of the official list.`);
    } else if (this.lookup?.by === "name" && !this.lookup.vague && !this.lookup.found) {
      add("care", "name-not-found", "No agency with that name is in our copy of the official list. The name may have been misheard, so ask for the licence number.");
    }
    if (this.office && this.office.key === this.agency?.key) {
      const { say_name: name } = describe(this.agency, this.today);
      const { outcome, person } = this.office;
      if (outcome === "person_unknown") add("stop", "office-person", `We phoned the office of ${name}. They said nobody called ${person} works there.`);
      if (outcome === "job_not_theirs") add("stop", "office-job", `We phoned the office of ${name}. They said this job is not theirs.`);
      if (outcome === "not_sure" || outcome === "no_answer") add("care", "office-unclear", `We phoned the office of ${name} and did not get a clear answer.`);
    }
    if (f.gave_no_licence) add("care", "no-licence", "An agency needs a licence, called an RPSL, to recruit seafarers in India. The one exception is the owner of an Indian ship hiring for its own ship.");
    if (f.money_asked === "yes") {
      if (f.money_for === "medical_cdc_or_passport") add("care", "own-costs", "A medical certificate, CDC and passport can be the caller's own cost. Pay the doctor or the government office directly, not the agent.");
      else if (f.money_for === "training_course") add("care", "course-fee", "Pay a training institute directly, never through the agent, and only for a course the caller chose.");
      else add("stop", "asks-money", PAY_REASON);
    }
    if (f.pay_to === "personal_account_or_upi") add("stop", "personal-payment", "The agent wants money in a personal account or by UPI. That money is hard to get back.");
    if (f.offers_false_papers) add("stop", "false-papers", "Certificates or sea time the caller did not earn are false papers, and the caller would be the one holding them.");
    if (f.papers_asked === "originals") add("care", "original-papers", "Show original papers in person only, and take them back the same day.");
    if (f.no_interview) add("care", "no-interview", "Shipowners check papers and experience before someone joins. A sure job with no interview is a common hook.");
    if (f.rushed) add("care", "rushed", "Pressure stops people checking.");
    if (f.visit_visa) add("care", "visit-visa", "Ask in writing which ship, which port and what visa.");
    return out.sort((a, b) => (a.level === b.level ? 0 : a.level === "stop" ? -1 : 1));
  }

  /** What to ask next, in the order that matters most. */
  nextQuestion() {
    const f = this.facts;
    if (!this.agency) {
      if (this.matches.length > 1) return "Read out the names in matches and ask which one it is. Then send that match's licence as licence_number.";
      if (this.matches.length === 1) return `Ask if they mean ${this.matches[0].say_name}, ${this.matches[0].say_licence}. If yes, send that licence as licence_number.`;
      if (this.lookup?.vague) return "Many agencies have a name like that. Ask for the full name, or the licence number typed on the keypad and then the hash key.";
      if (this.lookup?.unreadable) return "The number was not clear. Ask them to type only the digits on the keypad, then press the hash key.";
      if (this.lookup?.by === "number" && !this.lookup.found && !this.lookup.typed) return "Say the digits you heard, one by one, and ask them to type the number on the keypad and press the hash key, to be sure.";
      if (!f.gave_no_licence && !this.lookup?.typed) return "Ask for the agent's licence number. They can type the digits on the keypad and press the hash key.";
    }
    if (!f.money_asked) return "Ask if the agent has asked for any money.";
    if (f.money_asked === "yes" && !f.money_for) return "Ask what the agent said the money is for.";
    if (!f.papers_asked) return "Ask which papers the agent wants, and whether they are copies or originals.";
    if (f.already_paid === undefined && f.money_asked === "yes") return "Ask if they have already paid.";
    return null;
  }

  /** The answer for the whole sheet, for the model to put into words. */
  judge() {
    const signs = this.signs();
    const next = this.nextQuestion();
    let verdict = "not_enough_yet";
    if (signs.some((s) => s.level === "stop")) verdict = "stop";
    else if (signs.length) verdict = "be_careful";
    else if (this.agency && !next) verdict = "no_warning_signs";
    return {
      ok: true,
      verdict,
      agency: this.agency ? describe(this.agency, this.today) : null,
      ...(this.agency ? {} : { matches: this.matches, ...(this.lookup?.more ? { more_matches: this.lookup.more } : {}) }),
      warning_signs: signs,
      ask_next: next ?? (verdict === "stop"
        ? "Offer to write a complaint they can send to the government helpline."
        : this.agency && !this.office && this.canPhone(this.agency.key)
          ? "Offer to phone the agency's office, ask if this person works there and if the job is theirs, and call the caller back. If they agree, ask for the person's name and the job, then use phone_office."
          : "Tell them to contact the agency with the details on the official list, and to get the ship's name and the agreement in writing."),
      ...(this.agency && standingOf(this.agency, this.today) === "valid"
        ? { must_say: this.mustSay() } : {}),
      list_date: COPY.dateText,
    };
  }

  mustSay() {
    const test = this.agency.test ? "This is a pretend agency for testing. It is not on the official list. " : "";
    return test + (this.office?.key === this.agency.key && this.office.outcome === "confirmed"
      ? `The office said ${this.office.person} works there and the job is theirs. That is one person's word on the phone, so they still should not pay anyone for the job.`
      : "A valid licence does not prove that the person who contacted them works there.");
  }

  /** The verdict in the line's own words, the first time the answer is stop. Otherwise null. */
  verdictLine(judgement, language) {
    if (judgement.verdict !== "stop" || this.saidStop) return null;
    this.saidStop = true;
    return VERDICT_LINES[language][this.facts.already_paid ? "paid" : "stop"];
  }

  /** A complaint the caller can send. Only what they said goes in. */
  complaint({ what_happened: what, when, contact }) {
    const f = this.facts;
    const agency = this.agency ? describe(this.agency, this.today) : null;
    const lines = [
      "Subject: Complaint about recruitment of a seafarer", "",
      "To the e-Navik grievance team,", "",
      "I want to report the recruitment described below.", "",
      `Agency or person: ${f.agent_name || "[name]"}`,
      `Licence number they gave: ${f.licence_number || (f.gave_no_licence ? "they gave none" : "[number, or none]")}`,
    ];
    if (agency?.test) lines.push(`This is a test: ${agency.agency} is a pretend agency`);
    else if (agency) lines.push(`On the official list (copy of ${COPY.dateText}): ${agency.agency}, ${agency.licence}, ${agency.say_status}`);
    else if (this.lookup?.by === "number" && !this.lookup.found && !this.lookup.unreadable) lines.push(`On the official list (copy of ${COPY.dateText}): not found`);
    if (["person_unknown", "job_not_theirs"].includes(this.office?.outcome)) {
      lines.push(`The agency's office, asked by phone on ${longDate(this.today)}: ${this.office.outcome === "person_unknown" ? `nobody called ${this.office.person} works there` : "this job is not theirs"}`);
    }
    lines.push(
      `Date: ${when || "[date]"}`,
      `Money asked for: ${f.money_asked === "no" ? "none" : f.amount || (f.money_asked === "yes" ? "yes, amount [amount]" : "[amount, or none]")}`,
      `Money paid: ${f.already_paid === true ? "yes, amount [amount]" : f.already_paid === false ? "none" : "[amount, or none]"}`,
      `How they contacted me: ${contact || "[phone number, email or app]"}`, "",
      "What happened:", what, "",
      "I can send the messages and payment receipts I have.", "",
      "Name: [your name]", "Phone: [your number]", "CDC or INDoS number, if you have one: [number]",
    );
    return lines.join("\n");
  }
}
