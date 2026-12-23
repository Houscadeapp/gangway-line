// Call the line from this computer, with no Twilio account and no phone: type what the
// caller says, or keys such as 162077#. It starts a private copy of the line for itself.
import Anthropic from "@anthropic-ai/sdk";
import { createInterface } from "node:readline";
import { startLine } from "../src/server.js";
import { SimulatedCall } from "./twilio-sim.mjs";

const PORT = 8123;
const DOMAIN = "line.example.com";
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
  log: (what, data) => { if (what === "trouble") console.log(`   [${data.error}]`); },
});
const call = new SimulatedCall({ port: PORT, domain: DOMAIN, authToken: process.env.TWILIO_AUTH_TOKEN, accountSid: process.env.TWILIO_ACCOUNT_SID });
call.onSpeech = ({ text, firstMs }) => console.log(`\nLine (${(firstMs / 1000).toFixed(1)} s): ${text}\n`);
const settings = await call.dial();
console.log(`\nLine: ${settings.welcomeGreeting}\n`);
if (!hasKey) console.log("(No ANTHROPIC_API_KEY, so only the keypad works. Try 162077# or 0#)\n");
console.log(`Type what the caller says, or keys ending in #. Ctrl+C hangs up. Complaints: http://localhost:${PORT}\n`);

const input = createInterface({ input: process.stdin });
input.on("line", (words) => {
  if (/^[\d*]*#?$/.test(words.trim()) && words.trim()) call.press(words.trim());
  else if (words.trim()) call.send({ type: "prompt", voicePrompt: words.trim(), lang: "multi", last: true });
});
const finish = async () => {
  input.close();
  call.ws.close();
  await line.stop();
  process.exit(0);
};
input.on("close", () => setTimeout(finish, 300));
call.ws.on("close", () => { console.log("(The line hung up.)"); void finish(); });
