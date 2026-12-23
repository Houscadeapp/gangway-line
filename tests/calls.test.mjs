// Whole phone calls, through the real Twilio kit and the real Claude library, with
// Twilio's side and Claude's answers played by the test.
import assert from "node:assert/strict";
import test from "node:test";
import { testLine } from "./helpers.mjs";

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const money = { tool: "update_case", input: { agent_name: "cinergy marine", money_asked: "yes", money_for: "job_or_processing", amount: "50,000 rupees" } };
const each = { concurrency: 4, timeout: 20_000 };

test("phone calls", each, async (suite) => {
  suite.test("a caller asked for money hears stop first, then the reason", async (t) => {
    const line = await testLine(t, ({ results }) => (results.length ? [{ say: "Seafarers do not pay to be placed." }] : [money]));
    const call = line.call();
    const settings = await call.dial();
    assert.equal(settings.language, "multi");
    assert.equal(settings.dtmfDetection, "true");
    assert.match(settings.welcomeGreeting, /AI assistant.*हिंदी/);
    const heard = await call.say("Cinergy Marine wants 50,000 rupees");
    assert.match(heard, /^Stop\. Do not pay.*Seafarers do not pay to be placed\.$/);
    // The model was told those words were already said.
    const sent = line.claude.requests[1].messages.at(-1).content[0].content;
    assert.match(JSON.parse(sent).already_said, /^Stop/);
    assert.deepEqual(line.claude.problems, []);
  });

  suite.test("a Hindi caller is answered in Hindi", async (t) => {
    const line = await testLine(t, ({ results }) => (results.length ? [{ say: "नौकरी के लिए पैसे नहीं लगते।" }] : [money]));
    const call = line.call();
    await call.dial();
    assert.match(await call.say("सिनर्जी मरीन पचास हज़ार मांग रहा है"), /^रुकिए। पैसे मत दीजिए.*नौकरी के लिए/);
    assert.match(await call.type("162077#"), /लेकिन रुकिए/);
  });

  suite.test("a typed number is answered without the model, and the model is told", async (t) => {
    const line = await testLine(t, () => [{ say: "Which papers did they ask for?" }]);
    const call = line.call();
    await call.dial();
    const heard = await call.type("162077#");
    assert.match(heard, /7 Star Ship Management has a licence valid until.*मान्य है/);
    assert.equal(line.claude.requests.length, 0);
    await call.say("No, nobody asked for money");
    assert.match(line.claude.requests[0].messages[0].content.map((b) => b.text).join("\n"), /typed 162077 on the keypad/);
  });

  suite.test("typing without the hash key works, and star starts again", async (t) => {
    const line = await testLine(t, () => [{ say: "Hello." }]);
    const call = line.call();
    await call.dial();
    assert.match(await call.type("99*"), /^Cleared/);
    assert.match(await call.type("162077"), /7 Star Ship Management/);
    assert.match(await call.type("0#"), /1 8 0 0, 8 8 9, 7 7 6 8/);
    assert.match(await call.type("#"), /Type only the digits/);
  });

  suite.test("when the caller cuts in, the line stops and the model learns what was heard", async (t) => {
    const long = "First sentence here. Second sentence here. Third sentence here. Fourth sentence here. Fifth sentence here.";
    const line = await testLine(t, ({ turn }) => (turn === 1 ? [{ say: long, slow: 40 }] : [{ say: "Sure." }]));
    const call = line.call();
    await call.dial();
    call.send({ type: "prompt", voicePrompt: "Tell me the rules", last: true });
    await call.until(() => call.current.includes("Second sentence"));
    call.interrupt("First sentence here.");
    await call.until(() => call.spoken.length === 1);
    assert.doesNotMatch(call.spoken[0].text, /Fifth/);
    const after = call.spoken[0].text.length;
    await pause(300);
    assert.equal(call.spoken[0].text.length + call.current.length, after);
    assert.equal(await call.say("Wait, a question"), "Sure.");
    const asked = line.claude.requests[1].messages.map((m) => m.content.map((b) => b.text).join("\n")).join("\n");
    assert.match(asked, /cut in\. The last thing they heard you say was: "First sentence here\."/);
    assert.deepEqual(line.claude.problems, []);
  });

  suite.test("a stop the caller talked over is said again", async (t) => {
    const line = await testLine(t, ({ results }) => (results.length ? [{ say: "Here is why, and it takes a while to say.", slow: 60 }] : [money]));
    const call = line.call();
    await call.dial();
    call.send({ type: "prompt", voicePrompt: "Cinergy wants 50,000 rupees", last: true });
    await call.until(() => call.current.includes("Stop."));
    call.interrupt("");
    await call.until(() => call.spoken.length === 1);
    assert.match(await call.say("They want 50,000 rupees"), /^Stop\./);
    assert.deepEqual(line.claude.problems, []);
  });

  suite.test("a slow answer gets a filler, not silence", async (t) => {
    const line = await testLine(t, () => [{ say: "Here is the answer.", wait: 700 }]);
    const call = line.call();
    await call.dial();
    assert.equal(await call.say("Hello"), "One moment. Here is the answer.");
  });

  suite.test("if the model fails twice, the keypad check still works", async (t) => {
    const line = await testLine(t, () => ({ status: 500 }));
    const call = line.call();
    await call.dial();
    assert.match(await call.say("Hello"), /say that again/);
    assert.match(await call.say("Hello again"), /Type the digits/);
    const asked = line.claude.requests.length;
    assert.match(await call.say("Are you there"), /Type the digits/);
    assert.equal(line.claude.requests.length, asked);
    assert.match(await call.type("162077#"), /7 Star Ship Management.*Do not pay anyone/);
  });

  suite.test("an answer that stops halfway does not leave the caller waiting", async (t) => {
    const line = await testLine(t, ({ turn }) => (turn === 1 ? { blocks: [{ say: "Let me see. " }], stall: true } : [{ say: "I am back." }]));
    const call = line.call();
    await call.dial();
    assert.match(await call.say("Hello"), /Let me see\..*say that again/);
    assert.equal(await call.say("Hello again"), "I am back.");
    assert.deepEqual(line.claude.problems, []);
  });

  suite.test("a declined or cut-off turn never runs a half-finished tool call", async (t) => {
    const line = await testLine(t, ({ turn }) => ({ blocks: [money], stop: turn === 1 ? "max_tokens" : "refusal" }));
    const call = line.call();
    await call.dial();
    assert.match(await call.say("They want money"), /say that again/);
    assert.deepEqual([...line.line.calls.values()][0].sheet.facts, {});
    await call.say("They want money");
    assert.deepEqual(line.claude.problems, []);
  });

  suite.test("a bad fact is refused and the model can correct it", async (t) => {
    const line = await testLine(t, ({ results }) => {
      if (!results.length) return [{ tool: "update_case", input: { money_asked: "perhaps" } }];
      return results[0].ok ? [{ say: "Thank you." }] : [{ tool: "update_case", input: { money_asked: "no" } }];
    });
    const call = line.call();
    await call.dial();
    assert.equal(await call.say("No money"), "Thank you.");
    assert.equal(line.claude.requests[1].messages.at(-1).content[0].is_error, true);
  });

  suite.test("a goodbye is spoken before the call ends", async (t) => {
    const line = await testLine(t, () => [{ say: "Take care. Goodbye." }, { tool: "end_call" }]);
    const call = line.call();
    await call.dial();
    assert.equal(await call.say("That is all, thank you"), "Take care. Goodbye.");
    await call.until(() => call.closed);
    assert.equal(call.ended.type, "end");
    await pause(50);
    assert.equal(line.line.calls.size, 0);
    assert.match((await call.post("/call-over", { SessionStatus: "ended" })).body, /<Hangup\/>/);
    assert.match((await call.post("/call-over", { SessionStatus: "failed" })).body, /1 8 0 0, 8 8 9/);
  });

  suite.test("a complaint can be read on the website with its code, and nowhere else", async (t) => {
    const line = await testLine(t, ({ results }) => (results.length
      ? [{ say: `Your code is ${results[0].say_code}.` }]
      : [{ tool: "write_complaint", input: { what_happened: "They asked me for <b>money</b> on WhatsApp.", contact: "WhatsApp" } }]));
    const call = line.call();
    await call.dial();
    const code = (await call.say("Yes, write a complaint")).replace(/\D/g, "");
    assert.equal(code.length, 9);
    const site = `http://127.0.0.1:${line.port}`;
    const read = (c) => fetch(`${site}/complaint`, { method: "POST", body: new URLSearchParams({ code: c }) });
    const page = await (await read(code)).text();
    assert.match(page, /&lt;b&gt;money&lt;\/b&gt; on WhatsApp/);
    assert.match(page, /Nothing has been sent/);
    assert.equal((await read("111111111")).status, 404);
    assert.match(await (await fetch(site)).text(), /not run by the government/);
  });

  suite.test("a silent caller and an endless call are both ended", async (t) => {
    const line = await testLine(t, () => [{ say: "Hi." }], { limits: { idleMs: 150, callMs: 5000 } });
    const call = line.call();
    await call.dial();
    await call.say("Hello");
    await call.until(() => call.closed);
    assert.match(call.spoken.at(-1).text, /cannot hear you/);
    const long = await testLine(t, () => [{ say: "Hi." }], { limits: { callMs: -1 } });
    const second = long.call();
    await second.dial();
    assert.match(await second.say("Hello"), /time limit/);
    await second.until(() => second.closed);
  });

  suite.test("a caller who never makes a sound is hung up through Twilio", async (t) => {
    const line = await testLine(t, () => [{ say: "Hi." }], { limits: { idleMs: 100 } });
    const ended = [];
    line.voiceChannel.endCall = async (sid) => { ended.push(sid); return true; };
    const silent = line.call();
    await silent.dial();
    const talking = line.call();
    await talking.dial();
    await talking.say("Hello");
    await pause(300);
    assert.deepEqual(ended, [silent.callSid]);
    assert.equal(line.line.silent.has(talking.callSid), false);
  });

  suite.test("extra calls hear a busy message instead of adding to the bill", async (t) => {
    const line = await testLine(t, () => [{ say: "Hi." }], { limits: { liveCalls: 1 } });
    await line.call().dial();
    const second = line.call();
    assert.equal(await second.dial(), null);
    assert.match(second.twiml, /lines are busy.*<Hangup\/>/);
    const few = await testLine(t, () => [{ say: "Hi." }], { limits: { callsPerDay: 1 } });
    const first = few.call();
    await first.dial();
    await pause(30);
    await first.hangUp();
    assert.equal(await few.call().dial(), null);
  });

  suite.test("a caller that is not Twilio is turned away", async (t) => {
    const line = await testLine(t, () => [{ say: "Hi." }]);
    await assert.rejects(line.call({ authToken: "wrong" }).dial(), /403/);
    const call = line.call();
    call.headers = (url, params) => (url.startsWith("wss") ? {} : Object.getPrototypeOf(call).headers.call(call, url, params));
    await assert.rejects(call.dial(), /403/);
  });

  suite.test("two callers at once never see each other's case", async (t) => {
    const line = await testLine(t, ({ last, results }) => {
      if (results.length) return [{ say: `Noted ${results[0].agency?.say_name ?? "nobody"}.` }];
      return [{ tool: "update_case", input: { licence_number: /first/.test(last) ? "MUM 162077" : "CHN 6" } }];
    });
    const [a, b] = [line.call(), line.call({ from: "+919800000002" })];
    await Promise.all([a.dial(), b.dial()]);
    // The pretend Claude checks one conversation at a time, so only the answers matter here.
    const [one, two] = await Promise.all([a.say("I am first"), b.say("I am second")]);
    assert.match(one, /7 Star Ship Management/);
    assert.match(two, /Arch Shipping/);
  });

  suite.test("the log holds no phone number and none of the caller's words", async (t) => {
    const line = await testLine(t, ({ results }) => (results.length ? [{ say: "Noted." }] : [money]));
    const call = line.call();
    await call.dial();
    await call.say("Cinergy wants 50,000 rupees");
    await call.hangUp();
    const text = JSON.stringify(line.logs);
    assert.doesNotMatch(text, /98000|inergy|50,000|rupees/i);
  });
});
