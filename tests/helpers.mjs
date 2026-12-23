// A stand-in for the Claude API that speaks its streaming format, so the real SDK and
// the real phone kit run in every test. It also checks each request the way the API does.
import Anthropic from "@anthropic-ai/sdk";
import { createServer } from "node:http";
import { startLine } from "../src/server.js";
import { PretendTwilio, SimulatedCall } from "../tools/twilio-sim.mjs";

// Every test starts its own line, and each one listens for the program being stopped.
process.setMaxListeners(50);

const DOMAIN = "line.example.com";
Object.assign(process.env, {
  TWILIO_ACCOUNT_SID: `AC${"0".repeat(32)}`, TWILIO_AUTH_TOKEN: "test-token-for-a-pretend-account", TWILIO_API_KEY: `SK${"0".repeat(32)}`, TWILIO_API_SECRET: "not-real",
  TWILIO_PHONE_NUMBER: "+12025550123", TWILIO_VOICE_PUBLIC_DOMAIN: DOMAIN, TAC_ANALYTICS_DISABLED: "true", TWILIO_LOG_LEVEL: "silent",
});
delete process.env.TWILIO_CONVERSATION_CONFIGURATION_ID;

function checkRequest(body, earlier) {
  const problems = [];
  const asText = (m) => JSON.stringify(m);
  if (earlier && !earlier.messages.every((m, i) => asText(m) === asText(body.messages[i]))) problems.push("an earlier message was changed");
  if (earlier && (asText(earlier.system) !== asText(body.system) || asText(earlier.tools) !== asText(body.tools))) problems.push("the prompt or tools changed");
  if (body.messages.at(-1).role !== "user") problems.push("the last message is not from the user");
  // The API joins neighbours with the same role before it checks tool results.
  const joined = [];
  for (const m of body.messages) {
    const content = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
    if (!content.length) problems.push("an empty message");
    if (joined.at(-1)?.role === m.role) joined.at(-1).content.push(...content);
    else joined.push({ role: m.role, content: [...content] });
  }
  joined.forEach((m, i) => {
    const asked = m.content.filter((b) => b.type === "tool_use").map((b) => b.id);
    const answered = (joined[i + 1]?.content ?? []).slice(0, asked.length).map((b) => b.tool_use_id);
    if (asked.join() !== answered.join()) problems.push("a tool call has no result right after it");
  });
  for (const field of ["temperature", "tool_choice"]) if (field in body) problems.push(`${field} is not allowed`);
  return problems;
}

/**
 * Start a pretend Claude.
 *
 * :param script: Called with {body, last, results, turn} for each request. Returns blocks
 *   {say} or {tool, input}, or {status}, {stall: true}, {stop}.
 */
export async function fakeClaude(script) {
  const requests = [];
  const problems = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    // Several conversations can run at once. Each is known by its first message and prompt.
    const own = (r) => JSON.stringify(r.messages[0]) === JSON.stringify(body.messages[0]) && r.system === body.system;
    problems.push(...checkRequest(body, requests.findLast(own)));
    requests.push(body);
    const last = body.messages.at(-1).content;
    const results = last.filter((b) => b.type === "tool_result").map((b) => JSON.parse(b.content));
    const answer = await script({ body, last: last.filter((b) => b.type === "text").map((b) => b.text).join("\n"), results, turn: requests.length });
    if (answer.status) {
      res.writeHead(answer.status, { "content-type": "application/json", "x-should-retry": "false" }).end(JSON.stringify({ type: "error", error: { type: "api_error", message: "pretend failure" } }));
      return;
    }
    const blocks = Array.isArray(answer) ? answer : answer.blocks ?? [];
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    send("message_start", { message: { id: `msg_${requests.length}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage } });
    let index = 0;
    // Thinking always comes first on this model, and must come back unchanged.
    send("content_block_start", { index, content_block: { type: "thinking", thinking: "", signature: "" } });
    send("content_block_delta", { index, delta: { type: "signature_delta", signature: `sig-${requests.length}` } });
    send("content_block_stop", { index });
    for (const block of blocks) {
      index += 1;
      if (block.wait) await new Promise((r) => { setTimeout(r, block.wait); });
      if (block.tool) {
        send("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${requests.length}_${index}`, name: block.tool, input: {} } });
        send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input ?? {}) } });
      } else {
        send("content_block_start", { index, content_block: { type: "text", text: "" } });
        for (const word of block.say.match(/\S+\s*/g) ?? []) {
          if (block.slow) await new Promise((r) => { setTimeout(r, block.slow); });
          send("content_block_delta", { index, delta: { type: "text_delta", text: word } });
        }
      }
      send("content_block_stop", { index });
    }
    if (answer.stall) return;
    send("message_delta", { delta: { stop_reason: answer.stop ?? (blocks.some((b) => b.tool) ? "tool_use" : "end_turn"), stop_sequence: null }, usage });
    send("message_stop", {});
    res.end();
  });
  await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  const client = new Anthropic({ apiKey: "pretend", authToken: null, baseURL: `http://127.0.0.1:${server.address().port}`, maxRetries: 0, timeout: 5000 });
  return { client, requests, problems, close: () => { server.closeAllConnections(); server.close(); } };
}

const freePort = () => new Promise((resolve) => {
  const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

export const FAST = { fillerMs: 400, stuckMs: 1200, keypadMs: 250, idleMs: 60_000, callMs: 600_000, liveCalls: 5, callsPerDay: 100, checksPerDay: 10, checksPerOffice: 2, checksPerCaller: 3, callDelayMs: 10, retryMs: 40, callbackCountries: ["+91", "+1"] };

/** Start a line for one test, with a pretend Claude if a script is given. */
export async function testLine(t, script, options = {}) {
  const claude = script ? await fakeClaude(script) : null;
  const port = await freePort();
  const logs = [];
  const line = await startLine({ client: claude?.client ?? null, port, host: "127.0.0.1", today: () => "2026-12-23", log: (what, data) => logs.push({ what, ...data }), ...options, limits: { ...FAST, ...options.limits } });
  const open = [];
  const twilio = new PretendTwilio(line.voiceChannel, { port, domain: DOMAIN, authToken: process.env.TWILIO_AUTH_TOKEN, accountSid: process.env.TWILIO_ACCOUNT_SID });
  const call = (more = {}) => {
    const c = new SimulatedCall({ port, domain: DOMAIN, authToken: process.env.TWILIO_AUTH_TOKEN, accountSid: process.env.TWILIO_ACCOUNT_SID, ...more });
    open.push(c);
    return c;
  };
  t.after(async () => {
    for (const c of [...open, ...twilio.placed]) c.ws?.terminate();
    await line.stop();
    claude?.close();
  });
  return { ...line, call, claude, logs, port, twilio };
}
