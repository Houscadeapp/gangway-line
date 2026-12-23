// Plays Twilio's side of a call against a running line: signs requests the way Twilio
// does, opens the live connection and sends what the caller says and types.
import twilio from "twilio";
import WebSocket from "ws";

const newSid = () => `CA${[...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
const unescape = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

export class SimulatedCall {
  constructor({ port, domain, authToken, accountSid, from = "+919800000001", to = "+12025550123", direction = "inbound" }) {
    Object.assign(this, { port, domain, authToken, accountSid, from, to, direction });
    this.callSid = newSid();
    this.spoken = []; // {text, at, ms}: each finished piece of speech
    this.current = "";
    this.ended = null;
    this.waiters = [];
    this.onSpeech = () => {};
  }

  headers(url, params = {}) {
    return { "x-forwarded-host": this.domain, "x-forwarded-proto": "https", "x-twilio-signature": twilio.getExpectedTwilioSignature(this.authToken, url, params) };
  }

  /** Post a signed form, as Twilio does, and return the answer. */
  async post(path, extra = {}) {
    const params = { CallSid: this.callSid, AccountSid: this.accountSid, From: this.from, To: this.to, Direction: this.direction, ...extra };
    const response = await fetch(`http://127.0.0.1:${this.port}${path}`, { method: "POST", headers: this.headers(`https://${this.domain}${path}`, params), body: new URLSearchParams(params) });
    return { status: response.status, body: await response.text() };
  }

  /** Ring the line. Returns the settings Twilio was given. */
  async dial() {
    const { status, body } = await this.post("/twiml");
    if (status !== 200) throw new Error(`The line answered ${status}: ${body}`);
    return this.connect(body);
  }

  /** Follow the line's instructions for the call. Returns null if there is no live connection. */
  async connect(twiml) {
    this.twiml = twiml;
    const tag = /<ConversationRelay\s([^>]*)>/.exec(twiml);
    if (!tag) return null;
    const customParameters = Object.fromEntries([...twiml.matchAll(/<Parameter name="([^"]*)" value="([^"]*)"/g)].map((m) => [unescape(m[1]), unescape(m[2])]));
    this.settings = Object.fromEntries([...tag[1].matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], unescape(m[2])]));
    const { pathname } = new URL(this.settings.url);
    this.ws = new WebSocket(`ws://127.0.0.1:${this.port}${pathname}`, { headers: this.headers(`wss://${this.domain}${pathname}`) });
    this.ws.on("message", (raw) => this.receive(JSON.parse(raw)));
    this.ws.on("close", () => { this.closed = true; this.wake(); });
    await new Promise((resolve, reject) => { this.ws.once("open", resolve); this.ws.once("error", reject); });
    this.send({ type: "setup", sessionId: "VX0", callSid: this.callSid, accountSid: this.accountSid, from: this.from, to: this.to, direction: this.direction, callType: "PSTN", callStatus: "RINGING", customParameters });
    return this.settings;
  }

  send(message) {
    this.lastSent = performance.now();
    this.firstWord = null;
    this.ws.send(JSON.stringify(message));
  }

  receive(message) {
    if (message.type === "text") {
      if (message.token && this.firstWord === null) this.firstWord = Math.round(performance.now() - this.lastSent);
      this.current += message.token;
      if (message.last) {
        if (this.current.trim()) {
          const piece = { text: this.current.trim(), firstMs: this.firstWord };
          this.spoken.push(piece);
          this.onSpeech(piece);
        }
        this.current = "";
      }
    } else if (message.type === "end") {
      this.ended = message;
      this.ws.close();
    }
    this.wake();
  }

  wake() {
    for (const check of [...this.waiters]) check();
  }

  /** Wait until something is true, checked each time the line sends a message. */
  until(test, ms = 5000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { finish(); reject(new Error(`Nothing after ${ms} ms. Heard so far: ${JSON.stringify([...this.spoken.map((s) => s.text), this.current])}`)); }, ms);
      const finish = () => { clearTimeout(timer); this.waiters = this.waiters.filter((w) => w !== check); };
      const check = () => { const got = test(); if (got) { finish(); resolve(got); } };
      this.waiters.push(check);
      check();
    });
  }

  /** The caller speaks. Resolves with what the line answers. */
  async say(words, ms) {
    const before = this.spoken.length;
    this.send({ type: "prompt", voicePrompt: words, lang: "multi", last: true });
    return (await this.until(() => this.spoken[before], ms)).text;
  }

  /** The caller presses keys. */
  press(keys) {
    for (const digit of keys) this.send({ type: "dtmf", digit });
  }

  async type(keys, ms) {
    const before = this.spoken.length;
    this.press(keys);
    return (await this.until(() => this.spoken[before], ms)).text;
  }

  /** The caller talks over the line, having heard only part of its words. */
  interrupt(heard) {
    this.send({ type: "interrupt", utteranceUntilInterrupt: heard, durationUntilInterruptMs: heard.length * 60 });
  }

  async hangUp() {
    this.ws?.close();
    await this.until(() => this.closed);
  }
}

/** Stands in for Twilio's service that places calls, so no real phone ever rings. */
export class PretendTwilio {
  constructor(voiceChannel, details) {
    this.details = details;
    this.placed = [];
    this.waiting = [];
    this.fail = null;
    const calls = (sid) => ({ update: async () => { this.placed.find((p) => p.callSid === sid)?.ws?.close(); return {}; } });
    calls.create = async (params) => {
      if (this.fail) throw Object.assign(new Error(this.fail), { status: 400 });
      const call = new SimulatedCall({ ...this.details, from: params.from, to: params.to, direction: "outbound-api" });
      call.params = params;
      this.placed.push(call);
      this.waiting.shift()?.(call);
      return { sid: call.callSid };
    };
    voiceChannel.getTwilioClient = () => ({ calls });
  }

  /** The next call the line makes, once it makes it. */
  async next(ms = 3000) {
    const at = this.taken ?? 0;
    this.taken = at + 1;
    if (this.placed[at]) return this.placed[at];
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("The line made no call")), ms);
      this.waiting.push((call) => { clearTimeout(timer); resolve(call); });
    });
  }

  /** Someone picks up. Returns the greeting they hear. */
  async pickUp(call) {
    await call.connect(call.params.twiml);
    return call.settings.welcomeGreeting;
  }

  /** Tell the line how a call went: "completed", "no-answer", "busy" or "failed". */
  report(call, status) {
    return call.post(new URL(call.params.statusCallback).pathname, { CallStatus: status });
  }

  answeringMachine(call) {
    return call.post(new URL(call.params.asyncAmdStatusCallback).pathname, { AnsweredBy: "machine_start" });
  }
}
