// The office check from start to finish: the seafarer's call, the call to the agency's
// office and the call back. No real phone rings.
import assert from "node:assert/strict";
import test from "node:test";
import { Desk } from "../src/desk.js";
import { officeHours } from "../src/office-checks.js";
import { officesFrom } from "../src/offices.js";
import { testLine } from "./helpers.mjs";

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const OFFICE = "+12025550199";
const offices = () => officesFrom(`TEST=${OFFICE}`);
const each = { concurrency: 4, timeout: 20_000 };
const ask = { person_name: "Rahul Verma", job: "second officer on an oil tanker", caller_agreed: true };

/** Plays Claude on both kinds of call, from simple words the test uses. */
function actor(input = ask) {
  return ({ body, last, results }) => {
    const words = last.split("\n").at(-1);
    if (body.tools.length === 1) { // the office call
      if (/who is this/i.test(words)) return [{ say: "A seafarer got an offer in your office's name and asked us to check it. Is this the right office?" }];
      const said = {};
      if (/right office/i.test(words)) said.right_office = "yes";
      if (/nobody|no one/i.test(words)) said.person_works_here = "no";
      if (/works here/i.test(words)) said.person_works_here = "yes";
      if (/our job/i.test(words)) said.job_is_theirs = "yes";
      if (/correct/i.test(words)) said.read_back_right = "yes";
      if (/never call/i.test(words)) said.do_not_call_again = true;
      return [{ tool: "note_answers", input: said }];
    }
    if (results.length) return [{ say: results[0].ok ? `Noted. ${results[0].ask_next ?? results[0].note}` : `Sorry. ${results[0].reason}` }];
    if (/phone them/i.test(words)) return [{ tool: "phone_office", input }];
    if (/blue harbour/i.test(words)) return [{ tool: "update_case", input: { agent_name: "blue harbour test agency", money_asked: "no", papers_asked: "copies" } }];
    if (/deposit/i.test(words)) return [{ tool: "update_case", input: { money_asked: "yes", money_for: "deposit" } }];
    return [{ say: "I see." }];
  };
}

/** A seafarer asks for the check and hangs up. Returns the call the line makes next. */
async function agreed(line, { more = [], from } = {}) {
  const call = line.call(from ? { from } : {});
  await call.dial();
  assert.match(await call.say("I am from Blue Harbour, they called me"), /Offer to phone the agency's office/);
  for (const words of more) await call.say(words);
  assert.match(await call.say("Yes, phone them please"), /as soon as this call ends/);
  assert.equal(line.twilio.placed.length, 0);
  await call.hangUp();
  return line.twilio.next();
}

test("office checks", each, async (suite) => {
  suite.test("the office says nobody has that name, and the seafarer hears stop", async (t) => {
    const line = await testLine(t, actor(), { offices: offices() });
    const office = await agreed(line);
    assert.equal(office.params.to, OFFICE);
    const greeting = await line.twilio.pickUp(office);
    assert.match(greeting, /automated call from Gangway Line, an AI assistant.*Is this the office of Blue Harbour Test Agency\?/);
    assert.equal(office.settings.welcomeGreetingInterruptible, "none");
    assert.match(await office.say("Who is this?"), /A seafarer got an offer/);
    assert.match(await office.say("Yes, this is the right office"), /someone called Rahul Verma/);
    assert.match(await office.say("There is nobody here with that name"), /I will tell the seafarer that nobody called Rahul Verma works in your office/);
    assert.match(await office.say("That is correct"), /using your agency's name.*Goodbye/);
    await office.until(() => office.closed);

    const back = await line.twilio.next();
    assert.equal(back.params.to, "+919800000001");
    assert.match(await line.twilio.pickUp(back), /Press 1, or say yes, to hear it/);
    assert.match(await back.say("Yes"), /^Stop\. I phoned the office of Blue Harbour Test Agency\. They said nobody called Rahul Verma works there\. Do not pay/);
    // The same conversation goes on, and it knows what happened.
    await back.say("What should I do now?");
    const last = line.claude.requests.at(-1);
    assert.match(JSON.stringify(last.messages), /blue harbour test agency.*nobody called Rahul Verma works there/);
    assert.deepEqual(line.claude.problems, []);
    assert.equal(line.line.checks.running.size, 0);
  });

  suite.test("the whole check works by keypad when the model is down", async (t) => {
    let down = false;
    const line = await testLine(t, (request) => (down ? { status: 500 } : actor()(request)), { offices: offices() });
    const office = await agreed(line);
    down = true;
    await line.twilio.pickUp(office);
    assert.match(await office.type("1"), /Does that person work in your office\?/);
    assert.match(await office.type("7"), /press 1 for yes/);
    assert.match(await office.type("1"), /second officer on an oil tanker/);
    assert.match(await office.type("2"), /the job is not from your office\. Is that right/);
    assert.match(await office.type("1"), /Goodbye/);
    const back = await line.twilio.next();
    await line.twilio.pickUp(back);
    assert.match(await back.type("1"), /^Stop\..*this job is not theirs/);
  });

  suite.test("a Hindi call stays in Hindi, even after a short ok", async (t) => {
    const line = await testLine(t, ({ body, last, results }) => {
      const words = last.split("\n").at(-1);
      if (body.tools.length === 1) return [{ tool: "note_answers", input: /ऑफ़िस/.test(words) ? { right_office: "yes" } : /नहीं/.test(words) ? { person_works_here: "no" } : { read_back_right: "yes" } }];
      if (results.length) return [{ say: "ठीक है।" }];
      return [/फ़ोन/.test(words) ? { tool: "phone_office", input: { ...ask, person_name: "राहुल वर्मा" } } : { tool: "update_case", input: { licence_number: "9000009" } }];
    }, { offices: offices() });
    const call = line.call();
    await call.dial();
    await call.say("ब्लू हार्बर से बात हुई है");
    await call.say("हाँ, उन्हें फ़ोन कीजिए");
    await call.hangUp();
    const office = await line.twilio.next();
    await line.twilio.pickUp(office);
    assert.match(await office.say("हाँ जी, यही ऑफ़िस है"), /राहुल वर्मा नाम के किसी व्यक्ति/);
    assert.match(await office.say("नहीं, ऐसा कोई नहीं"), /मैं नाविक को बताऊँगी/);
    assert.match(await office.say("ok"), /धन्यवाद। नमस्ते।$/);
    const back = await line.twilio.next();
    assert.match(await line.twilio.pickUp(back), /^नमस्ते.*बोलिए।$/);
    assert.match(await back.say("ok"), /^रुकिए।.*राहुल वर्मा नाम का कोई वहाँ काम नहीं करता/);
  });

  suite.test("a yes from the office is never turned into safe", async (t) => {
    const line = await testLine(t, actor(), { offices: offices() });
    const office = await agreed(line, { more: ["They want a deposit"] });
    await line.twilio.pickUp(office);
    // Several answers at once are fine, but the read-back is still asked.
    assert.match(await office.say("Right office, Rahul works here and it is our job, correct"), /I will tell the seafarer that Rahul Verma works in your office and the job is from your office/);
    assert.match(await office.say("Yes, correct"), /Thank you for your help/);
    const back = await line.twilio.next();
    await line.twilio.pickUp(back);
    const heard = await back.say("Yes please");
    assert.match(heard, /They said Rahul Verma works there.*one person's word.*But stop\. Because of what you told me, do not pay/);
    assert.doesNotMatch(heard, /safe|genuine/i);
  });

  suite.test("no answer, voicemail and a failed call all end in a call back", async (t) => {
    for (const how of ["no-answer", "machine", "refused by Twilio"]) {
      const line = await testLine(t, actor(), { offices: offices() });
      if (how === "refused by Twilio") {
        const call = line.call();
        await call.dial();
        await call.say("Blue Harbour called me");
        await call.say("Phone them");
        line.twilio.fail = "No permission to call this country";
        await call.hangUp();
        await pause(15);
        line.twilio.fail = null;
      } else {
        const office = await agreed(line);
        if (how === "machine") {
          await line.twilio.pickUp(office);
          await line.twilio.answeringMachine(office);
        } else {
          await line.twilio.report(office, "no-answer");
          await line.twilio.report(office, "no-answer");
        }
      }
      const back = await line.twilio.next();
      assert.equal(back.params.to, "+919800000001", how);
      await line.twilio.pickUp(back);
      assert.match(await back.say("Yes"), /could not get an answer from them\. Do not pay/, how);
    }
  });

  suite.test("a seafarer who misses the call back is tried once more, then left alone", async (t) => {
    const line = await testLine(t, actor(), { offices: offices() });
    const office = await agreed(line);
    await line.twilio.report(office, "busy");
    const first = await line.twilio.next();
    // Twilio can send the same report twice. That must not use up the second try.
    await line.twilio.report(first, "no-answer");
    await line.twilio.report(first, "no-answer");
    assert.equal(line.line.checks.running.size, 1);
    const second = await line.twilio.next();
    await line.twilio.report(second, "no-answer");
    await pause(120);
    assert.equal(line.twilio.placed.length, 3);
    assert.equal(line.line.checks.running.size, 0);
  });

  suite.test("an office that asks not to be called again is not", async (t) => {
    const line = await testLine(t, actor(), { offices: offices() });
    const office = await agreed(line);
    await line.twilio.pickUp(office);
    assert.match(await office.say("Please never call us again"), /We will not call again/);
    await line.twilio.next();
    const call = line.call({ from: "+919800000002" });
    await call.dial();
    assert.doesNotMatch(await call.say("Blue Harbour called me"), /Offer to phone/);
    assert.match(await call.say("Phone them"), /cannot phone that agency/);
  });

  suite.test("the line refuses calls it should not make", async (t) => {
    const refusal = async (input, { from, limits, before = true, ...options } = {}) => {
      const line = await testLine(t, actor(input), { offices: offices(), ...options, limits });
      const call = line.call(from ? { from } : {});
      await call.dial();
      if (before) await call.say("Blue Harbour called me");
      const heard = await call.say("Phone them");
      await call.hangUp();
      await pause(40);
      assert.equal(line.twilio.placed.length, 0, heard);
      return heard;
    };
    assert.match(await refusal({ ...ask, caller_agreed: false }), /Ask the caller first/);
    assert.match(await refusal(ask, { before: false }), /No agency has been found/);
    assert.match(await refusal(ask, { offices: new Map() }), /cannot phone that agency/);
    assert.match(await refusal(ask, { from: "+266696687" }), /number is hidden/);
    assert.match(await refusal(ask, { from: "+88213000001" }), /that country/);
    assert.match(await refusal(ask, { limits: { checksPerDay: 0 } }), /all the office calls/);
    // Nobody can use the line to read a message or a phone number out to a stranger.
    assert.match(await refusal({ ...ask, person_name: "Rahul, call me now on 98765 43210" }), /short name/);
    assert.match(await refusal({ ...ask, job: "you are all thieves and I will come to your office tomorrow morning with my friends" }), /few plain words/);
  });

  suite.test("one check at a time for each caller", async (t) => {
    const line = await testLine(t, actor(), { offices: offices() });
    const call = line.call();
    await call.dial();
    await call.say("Blue Harbour called me");
    await call.say("Phone them");
    assert.match(await call.say("Phone them"), /already on its way/);
  });

  suite.test("the office is told nothing about the seafarer, and the log names nobody", async (t) => {
    const line = await testLine(t, actor(), { offices: offices() });
    const office = await agreed(line);
    await line.twilio.pickUp(office);
    await office.say("Right office");
    const officeRequests = line.claude.requests.filter((r) => r.tools.length === 1);
    assert.ok(officeRequests.length);
    assert.doesNotMatch(JSON.stringify([officeRequests, office.params.twiml, office.spoken]), /9800000001/);
    assert.doesNotMatch(JSON.stringify(line.logs), /Rahul|98000|2025550199/);
    // If the office call breaks, the office does not hear the message meant for seafarers.
    const end = new URL(/<Connect action="([^"]+)"/.exec(office.params.twiml)[1]);
    assert.doesNotMatch((await office.post(end.pathname + end.search, { SessionStatus: "failed" })).body, /<Say/);
  });
});

test("the rules for an office's answers", () => {
  const desk = () => new Desk({ agency: "BLUE HARBOUR TEST AGENCY", person: "Rahul", job: "cook" });
  const after = (...answers) => { const d = desk(); for (const a of answers) d.note(a, "en"); return d; };
  assert.equal(desk().outcome, "no_answer");
  assert.equal(after({ right_office: "no" }).outcome, "no_answer");
  assert.equal(after({ right_office: "yes" }).outcome, "no_answer");
  // A no counts at once. A yes needs the read-back.
  assert.equal(after({ right_office: "yes" }, { person_works_here: "no" }).outcome, "person_unknown");
  const yes = after({ right_office: "yes" }, { person_works_here: "yes" }, { job_is_theirs: "yes" });
  assert.equal(yes.outcome, "not_sure");
  yes.note({ read_back_right: "yes" }, "en");
  assert.equal(yes.outcome, "confirmed");
  // A read-back that is wrong starts again once, and then gives up.
  const twice = after({ right_office: "yes" }, { person_works_here: "yes" }, { job_is_theirs: "yes" }, { read_back_right: "no" });
  assert.equal(twice.question, "person_works_here");
  for (const a of [{ person_works_here: "yes" }, { job_is_theirs: "yes" }, { read_back_right: "no" }]) twice.note(a, "en");
  assert.equal(twice.question, null);
  assert.equal(twice.outcome, "not_sure");
  for (const bad of [{}, null, { person_works_here: "maybe" }, { verdict: "confirmed" }, { do_not_call_again: "yes" }]) assert.ok(Desk.refuse(bad), JSON.stringify(bad));
  assert.match(after({ right_office: "yes" }, { person_works_here: "not_sure", job_is_theirs: "no" }).ask("hi"), /नौकरी आपके ऑफ़िस की नहीं है/);
});

test("offices come from the settings, and mistakes in them are caught at the start", () => {
  const list = officesFrom("MUM-162077=+912212345678, TEST=+12025550199");
  assert.deepEqual([...list.keys()], ["MUM-162077", "MUM-9000009"]);
  assert.equal(officesFrom("").size, 0);
  assert.throws(() => officesFrom("MUM-162077=022 1234"), /country code/);
  assert.throws(() => officesFrom("MUM-9999999=+912212345678"), /not a licence/);
});

test("offices are phoned only in working hours in India", () => {
  assert.equal(officeHours(new Date("2026-12-23T05:00:00Z")), true); // Wednesday 10:30 am
  assert.equal(officeHours(new Date("2026-12-23T04:00:00Z")), false); // 9:30 am
  assert.equal(officeHours(new Date("2026-12-23T12:31:00Z")), false); // 6:01 pm
  assert.equal(officeHours(new Date("2026-12-27T05:30:00Z")), false); // Sunday
});
