// The parts that decide, without a phone: matching heard names, the case sheet, the
// "never say safe" guard and the complaint codes.
import assert from "node:assert/strict";
import test from "node:test";
import { CaseSheet } from "../src/case-sheet.js";
import { Complaints } from "../src/complaints.js";
import { claimsSafety, guarded } from "../src/guard.js";
import { keypadAnswer, phrase, sayAndHangUp } from "../src/phrases.js";
import { ROWS } from "../src/register-data.js";
import { findByName, findByNumber } from "../src/register.js";
import { digitsIn, languageOf, sayLicence, sayName, soundKey } from "../src/spoken.js";

const TODAY = "2026-12-23";
const sheet = () => new CaseSheet({ today: TODAY });
const names = (heard) => findByName(heard, TODAY).matches.map((m) => m.say_name);
const collect = async (chunks, language = "en") => {
  const out = [];
  for await (const s of guarded((async function* g() { yield* chunks; }()), language)) out.push(s);
  return out;
};

test("a name the speech engine spelled its own way still finds the agency", () => {
  for (const [heard, real] of [["cinergy marine", "Synergy"], ["a polo crew management", "Apollo Crew Management"], ["burn hard shulty", "Bernhard Schulte"], ["will hellmson ship management", "Wilhelmsen"], ["flit management", "Fleet Management"], ["four matic shipping", "4 Matic Shipping"]]) {
    assert.ok(names(heard).some((n) => n.startsWith(real)), `${heard} gave ${names(heard)}`);
  }
});

test("a name that only sounds alike is offered, never reported as found", () => {
  const found = findByName("cinergy marine", TODAY);
  assert.equal(found.exact, false);
  const s = sheet();
  const result = s.update({ agent_name: "cinergy marine" });
  assert.equal(result.agency, null);
  assert.equal(result.verdict, "not_enough_yet");
  assert.match(result.ask_next, /which one/);
});

test("every agency on the list is found by its own name, and never as the wrong one", () => {
  const wrong = [];
  for (const [key, , name] of ROWS) {
    const { exact, matches, vague } = findByName(name, TODAY, 50);
    if (vague) continue;
    if (exact && !matches.some((m) => m.key === key)) wrong.push(name);
    if (!matches.length) wrong.push(name);
  }
  assert.deepEqual(wrong, []);
});

test("an old company with no licence is not mixed up with a licensed one of nearly the same name", () => {
  const found = findByName("fleet management", TODAY);
  assert.equal(found.exact, false);
  assert.ok(found.matches.some((m) => m.standing === "valid") && found.matches.some((m) => m.standing === "invalid"));
});

test("words that fit hundreds of agencies are not read out", () => {
  for (const heard of ["marine services", "shipping company"]) {
    const found = findByName(heard, TODAY);
    assert.ok(found.vague);
    assert.deepEqual(found.matches, []);
  }
});

test("a made-up name is not matched to anyone", () => {
  for (const heard of ["blue dolphin crewing", "quick visa overseas jobs", "zanzibar pearl recruiters"]) assert.deepEqual(names(heard), [], heard);
});

test("digits are understood in English and Hindi", () => {
  assert.equal(digitsIn("one six two zero double seven"), "162077");
  assert.equal(digitsIn("एक छह दो शून्य सात सात"), "162077");
  assert.equal(digitsIn("16 20 77"), "162077");
  assert.equal(findByNumber("RPSL Mumbai 162077", TODAY).matches[0].key, "MUM-162077");
  assert.equal(findByNumber("my name is Ravi", TODAY).unreadable, true);
});

test("names and numbers are written the way a voice should say them", () => {
  assert.equal(sayLicence("MUM-162077"), "R P S L, Mumbai, 1 6 2 0 7 7");
  assert.equal(sayName("M/S BSM INDIA PVT. LTD."), "BSM India");
  assert.equal(soundKey("CINERGY"), soundKey("SYNERGY"));
  assert.equal(languageOf("mujhe paisa maang raha hai"), "hi");
  assert.equal(languageOf("send me the money"), "en");
});

test("a valid licence is never enough on its own", () => {
  const s = sheet();
  const first = s.update({ licence_number: "MUM 162077" });
  assert.equal(first.agency.standing, "valid");
  assert.equal(first.verdict, "not_enough_yet");
  assert.match(first.must_say, /does not prove/);
  assert.equal(s.update({ money_asked: "yes", money_for: "visa_or_ticket" }).verdict, "stop");
  // Nothing said later takes the stop away.
  assert.equal(s.update({ papers_asked: "none", rushed: false }).verdict, "stop");
});

test("the best answer is that no warning signs were found", () => {
  const s = sheet();
  const result = s.update({ licence_number: "MUM 162077", money_asked: "no", papers_asked: "copies" });
  assert.equal(result.verdict, "no_warning_signs");
  assert.match(result.ask_next, /official list/);
});

test("a number that was heard may be wrong, so only a typed one is a stop", () => {
  const heard = sheet().update({ licence_number: "9999999" });
  assert.equal(heard.verdict, "be_careful");
  assert.match(heard.ask_next, /keypad/);
  assert.equal(sheet().update({ licence_number: "9999999" }, { typed: true }).verdict, "stop");
});

test("a licence that ended, was suspended or is invalid is a stop", () => {
  const standings = new Set(ROWS.map((r) => r[6]));
  assert.ok(standings.has("invalid") && standings.has("blocked"));
  for (const standing of ["invalid", "blocked"]) {
    assert.equal(sheet().update({ licence_number: ROWS.find((r) => r[6] === standing)[0] }).verdict, "stop", standing);
  }
  // The same licence, looked at after its last day.
  const later = new CaseSheet({ today: "2031-12-03" }).update({ licence_number: "MUM 162077" });
  assert.equal(later.agency.standing, "ended");
  assert.equal(later.verdict, "stop");
});

test("a licence that belongs to another name is pointed out", () => {
  const result = sheet().update({ agent_name: "Blue Dolphin Crewing", licence_number: "MUM 162077" });
  assert.ok(result.warning_signs.some((s) => s.id === "other-name"));
});

test("costs that can be the seafarer's own are not called a stop", () => {
  assert.equal(sheet().update({ money_asked: "yes", money_for: "medical_cdc_or_passport" }).verdict, "be_careful");
});

test("facts outside the form are refused", () => {
  for (const bad of [{}, null, [], { verdict: "clear" }, { money_asked: "maybe" }, { already_paid: "yes" }, { agent_name: "x".repeat(200) }]) assert.equal(sheet().update(bad).ok, false, JSON.stringify(bad));
});

test("a sentence that calls an agent safe is swapped, once, and honest ones pass", async () => {
  for (const bad of ["This agent is safe.", "They are a genuine company.", "यह एजेंट सुरक्षित है।", "It is not a scam."]) assert.ok(claimsSafety(bad), bad);
  for (const fine of ["I cannot say an agent is safe.", "This does not prove they are genuine.", "यह साबित नहीं होता कि एजेंट असली है।", "The licence is valid until 2031."]) assert.ok(!claimsSafety(fine), fine);
  const out = await collect(["The licence is ", "valid. This agent ", "is safe. They are trusted. ", "What did they ask for?"]);
  assert.equal(out.join(""), "The licence is valid. I cannot tell you that an agent is safe. I can only say what the official list shows. What did they ask for?");
});

test("marks a voice would read out are removed", async () => {
  assert.equal((await collect(["**St", "op.** It ended on day ", "12. ", "\n", "- Do not ", "pay.\nCall `e-Navik`"])).join("").replace(/\s+/g, " ").trim(), "Stop. It ended on day 12. Do not pay. Call e-Navik");
});

test("the keypad answer follows the whole case, not only the licence", () => {
  const s = sheet();
  const valid = s.update({ licence_number: "162077" }, { typed: true });
  assert.match(keypadAnswer(s, valid, "en"), /does not prove.*asked you for money/);
  const stop = s.update({ money_asked: "yes", money_for: "deposit" });
  assert.match(keypadAnswer(s, stop, "en"), /But stop.*do not pay/);
  assert.match(keypadAnswer(s, stop, "hi"), /लेकिन रुकिए/);
  // With no model to hear the answer, the line gives every agency's standing and asks nothing.
  const many = sheet();
  const six = many.update({ licence_number: "6" }, { typed: true });
  assert.match(keypadAnswer(many, six, "en", true), /Which one is it\?/);
  assert.doesNotMatch(keypadAnswer(many, six, "en", false), /\?/);
});

test("every fixed phrase exists in both languages and is safe inside a phone answer", () => {
  for (const name of ["moment", "slow", "noModel", "cleared", "typeHelp", "helpline", "idle", "tooLong", "busy", "broken"]) {
    assert.ok(phrase(name, "en") && /[\u0900-\u097F]/.test(phrase(name, "hi")), name);
  }
  for (const lang of ["en", "hi"]) assert.match(phrase("helpline", lang), /1 8 0 0, 8 8 9, 7 7 6 8/);
  assert.equal((sayAndHangUp("broken").match(/<Say /g) ?? []).length, 2);
});

test("a complaint holds only what the caller said, with blanks for the rest", () => {
  const s = sheet();
  s.update({ agent_name: "Blue Dolphin Crewing", money_asked: "yes", money_for: "job_or_processing" });
  const text = s.complaint({ what_happened: "They asked me for money on WhatsApp." });
  assert.match(text, /Agency or person: Blue Dolphin Crewing/);
  assert.match(text, /Money paid: \[amount, or none\]/);
  assert.match(text, /Licence number they gave: \[number, or none\]/);
});

test("a complaint code works for a day, and guessing is slowed down", () => {
  let now = 0;
  const kept = new Complaints({ site: "line.example.com", now: () => now });
  const { code, say_code: said, say_site: site } = kept.save("my complaint");
  assert.match(code, /^\d{9}$/);
  assert.equal(said.replace(/\D/g, ""), code);
  assert.equal(site, "line dot example dot com");
  assert.equal(kept.read(`${code.slice(0, 3)} ${code.slice(3)}`).text, "my complaint");
  for (let i = 0; i < 10; i += 1) assert.ok(kept.read("123").missing);
  assert.ok(kept.read(code).wait);
  now += 61_000;
  assert.equal(kept.read(code).text, "my complaint");
  now += 24 * 60 * 60 * 1000;
  assert.ok(kept.read(code).missing);
});
