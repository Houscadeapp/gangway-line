// Call the line from this computer, with no Twilio account and no phone: type what the
// caller says, or keys such as 162077#. It starts a private copy of the line for itself.
// If you ask it to phone an agency's office, you play the office too. Say you were
// contacted by "Blue Harbour Test Agency", a pretend agency that only exists for tests.
import Anthropic from "@anthropic-ai/sdk";
import { createInterface } from "node:readline";
import { LIMITS } from "../src/line.js";
import { officesFrom } from "../src/offices.js";
import { startLine } from "../src/server.js";
import { PretendTwilio, SimulatedCall } from "./twilio-sim.mjs";

const PORT = 8123;
const DOMAIN = "line.example.com";
const OFFICE = "+12025550199";
// Pretend details, so a real account is never touched from here.
Object.assign(process.env, {
  TWILIO_ACCOUNT_SID: `AC${"0".repeat(32)}`, TWILIO_AUTH_TOKEN: "pretend", TWILIO_API_KEY: `SK${"0".repeat(32)}`, TWILIO_API_SECRET: "pretend",
  TWILIO_PHONE_NUMBER: "+12025550123", TWILIO_VOICE_PUBLIC_DOMAIN: DOMAIN, TWILIO_LOG_LEVEL: "silent", TAC_ANALYTICS_DISABLED: "true",
});
const hasKey = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
const line = await startLine({
  client: hasKey ? new Anthropic({ maxRetries: 1, timeout: 20_000 }) : null,
  model: process.env.LINE_MODEL || undefined,
  port: PORT,
  host: "127.0.0.1",
  site: `localhost:${PORT}`,
  offices: officesFrom(`TEST=${OFFICE}`),
  limits: { ...LIMITS, callDelayMs: 500 },
  log: (what, data) => { if (what === "trouble") console.log(`   [${data.error}]`); },
});
const details = { port: PORT, domain: DOMAIN, authToken: process.env.TWILIO_AUTH_TOKEN, accountSid: process.env.TWILIO_ACCOUNT_SID };
const twilio = new PretendTwilio(line.voiceChannel, details);
const input = createInterface({ input: process.stdin });
let current = null;

async function finish() {
  input.close();
  current?.ws.close();
  await line.stop();
  process.exit(0);
}

/** Put a call in front of the person typing, until it ends. */
function onThePhone(call, who, greeting) {
  current = call;
  console.log(`\nLine: ${greeting}\n`);
  console.log(`(You are ${who}. Type what you say, or keys such as ${who === "the seafarer" ? "162077#" : "1"}. Type bye to hang up.)\n`);
  call.onSpeech = ({ text, firstMs }) => console.log(`\nLine (${(firstMs / 1000).toFixed(1)} s): ${text}\n`);
  call.ws.on("close", async () => {
    console.log("(The call is over.)");
    current = null;
    // Give the line a moment to agree that a check is due.
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    if (!line.line.checks.running.size) return finish();
    const next = await twilio.next(10_000);
    const office = next.params.to === OFFICE;
    console.log(office ? "\n*** The line is now phoning the agency's office. ***" : "\n*** The line is now calling the seafarer back. ***");
    return onThePhone(next, office ? "the agency's office" : "the seafarer", await twilio.pickUp(next));
  });
}

const call = new SimulatedCall(details);
const settings = await call.dial();
if (!hasKey) console.log("\n(No ANTHROPIC_API_KEY, so only the keypad works. Try 162077# or 0#)");
console.log(`(Complaints can be read at http://localhost:${PORT})`);
onThePhone(call, "the seafarer", settings.welcomeGreeting);

input.on("line", (typed) => {
  const words = typed.trim();
  if (!words || !current) return;
  if (words === "bye") current.ws.close();
  else if (/^[\d*]*#?$/.test(words)) current.press(words);
  else current.send({ type: "prompt", voicePrompt: words, lang: "multi", last: true });
});
input.on("close", () => setTimeout(finish, 300));
