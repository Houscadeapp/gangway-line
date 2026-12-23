// Runs a phone call: joins Twilio's voice channel to the case sheet and the conversation.
import { CaseSheet } from "./case-sheet.js";
import { Conversation } from "./agent.js";
import { keypadAnswer, phrase } from "./phrases.js";
import { todayInIndia } from "./register.js";
import { languageOf } from "./spoken.js";

export const LIMITS = {
  fillerMs: 1300, // silence before "One moment"
  stuckMs: 15_000, // no words from the model for this long is a failure
  keypadMs: 4000, // no more digits for this long means the number is finished
  idleMs: 45_000, // no caller for this long, after the line stops speaking, ends the call
  callMs: 10 * 60_000,
  liveCalls: 5,
  callsPerDay: 40, // at 10 minutes each, about $31 of Twilio time
};
const MOST_DIGITS = 7;
const MS_PER_LETTER = 70;

/** Pass speech on, with a filler if it starts late and an error if it stops coming. */
export async function* patient(source, { filler, fillerMs, stuckMs, onStuck }) {
  const it = source[Symbol.asyncIterator]();
  const LATE = Symbol("late");
  const within = async (promise, ms) => {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, ms, LATE); });
    try {
      return await Promise.race([promise, late]);
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    for (let first = true; ; first = false) {
      const next = it.next();
      let got = await within(next, first ? fillerMs : stuckMs);
      if (got === LATE && first) {
        yield filler;
        got = await within(next, stuckMs);
      }
      if (got === LATE) {
        next.catch(() => {});
        onStuck();
        throw new Error("The model stopped answering");
      }
      if (got.done) return;
      yield got.value;
    }
  } finally {
    void it.return?.()?.catch?.(() => {});
  }
}

/** Counts calls, so a busy day cannot run up an open-ended bill. */
export class CallLimits {
  constructor({ liveCalls, callsPerDay, liveNow, today = todayInIndia }) {
    Object.assign(this, { liveCalls, callsPerDay, liveNow, today, day: "", count: 0 });
  }

  full() {
    if (this.day !== this.today()) Object.assign(this, { day: this.today(), count: 0 });
    return this.liveNow() >= this.liveCalls || this.count >= this.callsPerDay;
  }

  started() {
    this.full();
    this.count += 1;
  }
}

/** Attach the phone line to a Twilio Agent Connect voice channel. */
export function attachLine({ tac, voiceChannel, client, model, complaints, liveNow, limits = LIMITS, today = todayInIndia, log = () => {} }) {
  const calls = new Map();
  const callLimits = new CallLimits({ ...limits, liveNow, today });

  function callFor(id) {
    let call = calls.get(id);
    if (!call) {
      const sheet = new CaseSheet({ today: today() });
      call = {
        id, sheet, digits: "", failures: 0, started: Date.now(), controller: null, keypadTimer: null, idleTimer: null,
        conversation: new Conversation({ client, model, sheet, saveComplaint: (text) => complaints.save(text), log: (what, data) => log(what, { call: id, ...data }) }),
      };
      calls.set(id, call);
    }
    return call;
  }

  // After two failures in a row the line stops trying the model for this call.
  const canTalk = (call) => Boolean(client) && call.failures < 2;

  /** The caller did something, so stop talking and stop waiting. */
  function heardFrom(call) {
    clearTimeout(call.idleTimer);
    clearTimeout(call.keypadTimer);
    call.controller?.abort();
    call.controller = null;
  }

  function waitForCaller(call, spokenLength) {
    clearTimeout(call.idleTimer);
    call.idleTimer = setTimeout(() => void say(call, phrase("idle", call.conversation.language), { hangUp: true }), spokenLength * MS_PER_LETTER + limits.idleMs);
    call.idleTimer.unref?.();
  }

  // The kit sends this "end" message after the words that are on their way.
  function hangUpAfterWords(call, why) {
    const session = voiceChannel.getConversationSession(call.id);
    if (session) session.pendingHandoffData = { type: "end", handoffData: JSON.stringify({ reason: why }) };
  }

  async function say(call, text, { hangUp = false } = {}) {
    if (!calls.has(call.id)) return;
    if (hangUp) hangUpAfterWords(call, "line");
    try {
      await voiceChannel.sendResponse(call.id, text);
      if (!hangUp) waitForCaller(call, text.length);
    } catch {
      log("gone", { call: call.id });
    }
  }

  async function answer(call, words, outerSignal) {
    heardFrom(call);
    call.digits = "";
    const { conversation } = call;
    if (Date.now() - call.started > limits.callMs) return say(call, phrase("tooLong", conversation.language), { hangUp: true });
    conversation.language = languageOf(words);
    if (!canTalk(call)) return say(call, phrase("noModel", conversation.language));
    const controller = new AbortController();
    call.controller = controller;
    const signal = outerSignal ? AbortSignal.any([outerSignal, controller.signal]) : controller.signal;
    const speech = conversation.reply(words, signal);
    const heard = performance.now();
    let firstMs = null;
    async function* withGoodbye() {
      const steady = patient(speech, {
        filler: phrase("moment", conversation.language ?? "en"), fillerMs: limits.fillerMs, stuckMs: limits.stuckMs, onStuck: () => controller.abort(),
      });
      for await (const chunk of steady) {
        firstMs ??= Math.round(performance.now() - heard);
        yield chunk;
      }
      if (conversation.wantsToEnd && !signal.aborted) hangUpAfterWords(call, "caller");
    }
    try {
      const spoken = await voiceChannel.sendStreamingResponse(call.id, withGoodbye(), { signal });
      if (signal.aborted) return undefined;
      log("turn", { call: call.id, first_words_ms: firstMs });
      if (!spoken.trim()) throw new Error("The model said nothing");
      call.failures = 0;
      if (!conversation.wantsToEnd) waitForCaller(call, spoken.length);
    } catch (error) {
      if (outerSignal?.aborted) return undefined;
      call.failures += 1;
      log("trouble", { call: call.id, error: error.message, status: error.status });
      return say(call, phrase(call.failures >= 2 ? "noModel" : "slow", conversation.language));
    }
    return undefined;
  }

  async function numberTyped(call) {
    clearTimeout(call.keypadTimer);
    const { digits, conversation, sheet } = call;
    call.digits = "";
    if (!digits) return say(call, phrase("typeHelp", conversation.language));
    if (/^0+$/.test(digits)) {
      conversation.note("the caller pressed 0 and hash, and the line read out the government helpline number.");
      return say(call, phrase("helpline", conversation.language));
    }
    const judgement = sheet.update({ licence_number: digits }, { typed: true });
    const text = keypadAnswer(sheet, judgement, conversation.language, canTalk(call));
    // The fixed words above already say "stop" when the sheet does.
    if (judgement.verdict === "stop") sheet.saidStop = true;
    log("keypad", { call: call.id, found: judgement.matches ? judgement.matches.length : 1 });
    conversation.note(`the caller typed ${digits} on the keypad. The case sheet now says: ${JSON.stringify(judgement)}. The line already said: "${text}"`);
    return say(call, text);
  }

  tac.onMessageReady(async ({ conversationId, message, abortSignal }) => {
    await answer(callFor(conversationId), message, abortSignal);
  });

  tac.onInterrupt(({ conversationId, utteranceUntilInterrupt }) => {
    const call = callFor(conversationId);
    call.controller?.abort();
    call.conversation.cutShort(utteranceUntilInterrupt);
  });

  voiceChannel.onDtmf(async ({ conversationId, digit }) => {
    if (!conversationId) return;
    const call = callFor(conversationId);
    heardFrom(call);
    if (digit === "*") {
      call.digits = "";
      await say(call, phrase("cleared", call.conversation.language));
    } else if (digit === "#") {
      await numberTyped(call);
    } else if (/^\d$/.test(digit)) {
      if (call.digits.length < MOST_DIGITS) call.digits += digit;
      call.keypadTimer = setTimeout(() => void numberTyped(call), limits.keypadMs);
    }
  });

  const silent = new Map();
  voiceChannel.on("setup", ({ callSid }) => {
    callLimits.started();
    log("start", { call: callSid });
    // Until the caller speaks there is nobody to talk to, so a silent call is hung up.
    const timer = setTimeout(() => {
      silent.delete(callSid);
      void voiceChannel.endCall(callSid);
    }, limits.idleMs * 2);
    timer.unref?.();
    silent.set(callSid, timer);
  });
  voiceChannel.on("webSocketConnected", ({ conversationId }) => {
    clearTimeout(silent.get(conversationId));
    silent.delete(conversationId);
  });

  voiceChannel.onCallEnded((session) => {
    const call = calls.get(session.conversationId);
    if (!call) return;
    heardFrom(call);
    calls.delete(call.id);
    log("end", { call: call.id, seconds: Math.round((Date.now() - call.started) / 1000) });
  });

  return { calls, callLimits, silent };
}
