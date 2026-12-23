// Runs the phone calls: joins Twilio's voice channel to the case sheet, the conversation
// and, when a seafarer asks for it, the call to an agency's office and the call back.
import { Conversation, seafarerBrain } from "./agent.js";
import { CaseSheet } from "./case-sheet.js";
import { Desk, deskBrain, keyAnswer } from "./desk.js";
import { OfficeChecks } from "./office-checks.js";
import { callbackGreeting, keypadAnswer, officeAnswer, phrase } from "./phrases.js";
import { todayInIndia } from "./register.js";

export const LIMITS = {
  fillerMs: 1300, // silence before "One moment"
  stuckMs: 15_000, // no words from the model for this long is a failure
  keypadMs: 4000, // no more digits for this long means the number is finished
  idleMs: 45_000, // no caller for this long, after the line stops speaking, ends the call
  callMs: 10 * 60_000,
  liveCalls: 5,
  callsPerDay: 40, // at 10 minutes each, about $31 of Twilio time
  checksPerDay: 10, // calls to agency offices
  checksPerOffice: 2,
  checksPerCaller: 3,
  callDelayMs: 3000, // between one call of a check and the next
  retryMs: 5 * 60_000, // before calling a seafarer back a second time
  // A caller can fake their number, so the line never calls back to a costly country.
  callbackCountries: ["+91", "+1"],
};
const OFFICE_CALL_SECONDS = 240;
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
export function attachLine({ tac, voiceChannel, client, model, complaints, liveNow, offices = new Map(), officeOpen, officeEndUrl, limits = LIMITS, today = todayInIndia, log = () => {} }) {
  const calls = new Map();
  const callers = new Map(); // call to phone number, until the caller first speaks
  const legs = new Map(); // calls the line made itself, to {kind, check}
  const checks = new OfficeChecks({ offices, place, limits, today, log, ...(officeOpen ? { isOpen: officeOpen } : {}) });
  const callLimits = new CallLimits({ ...limits, liveNow, today });

  function talk(brain) {
    const conversation = new Conversation({ client, model, brain, today: today(), log: (what, data) => log(what, { call: conversation.call.id, ...data }) });
    return conversation;
  }

  /** A seafarer's case. It outlives the call when the line has to call them back. */
  function newCase() {
    const sheet = new CaseSheet({ today: today(), canPhone: (key) => checks.available(key) });
    const conversation = talk(seafarerBrain({
      sheet,
      saveComplaint: (text) => complaints.save(text),
      phoneOffice: ({ person, job }) => {
        const { call } = conversation;
        const asked = checks.request({ caller: call.caller, agency: sheet.agency, person, job, sheet, conversation });
        if (asked.ok) call.check = asked.check;
        return asked;
      },
    }));
    return { sheet, conversation };
  }

  function callFor(id) {
    let call = calls.get(id);
    if (!call) {
      const { kind, check } = legs.get(id) ?? {};
      call = {
        id, digits: "", failures: 0, started: Date.now(), controller: null, keypadTimer: null, idleTimer: null,
        caller: check?.caller ?? callers.get(id), desk: null, toTell: null, check: null,
        ...(kind === "office" ? { desk: check.desk, conversation: talk(deskBrain(check.desk)) } : {}),
        ...(kind === "callback" ? { toTell: check, sheet: check.sheet, conversation: check.conversation } : {}),
        ...(kind ? {} : newCase()),
      };
      if (kind === "office") call.conversation.note(`the line opened the call with: "${check.desk.greeting()}"`);
      call.conversation.call = call;
      callers.delete(id);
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
    const { language } = call.conversation;
    const goodbye = call.desk ? Desk.idle(language ?? "en") : phrase("idle", language);
    call.idleTimer = setTimeout(() => void say(call, goodbye, { hangUp: true }), spokenLength * MS_PER_LETTER + limits.idleMs);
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

  /** What the line says when the model cannot help: it always leaves a way to go on by keypad. */
  const withoutModel = (call) => (call.desk ? call.desk.ask(call.conversation.language ?? "en") : phrase("noModel", call.conversation.language));

  /** The seafarer picked up the call back, so give them the office's answer. */
  async function tell(call) {
    const { toTell: check, sheet, conversation } = call;
    call.toTell = null;
    const judgement = sheet.judge();
    const text = officeAnswer(sheet, judgement, conversation.language);
    if (/^(?:Stop|रुकिए)/.test(text) || judgement.verdict === "stop") sheet.saidStop = true;
    conversation.note(`the first call ended. The line then phoned the agency's office, and has now called the seafarer back. The case sheet now says: ${JSON.stringify(judgement)}. The line already said: "${text}"`);
    checks.told(check);
    return say(call, text);
  }

  /** Someone at the office pressed a key. */
  async function officeKey(call, digit) {
    const { desk, conversation } = call;
    const lang = conversation.language ?? "en";
    const pressed = keyAnswer(digit);
    if (!pressed || !desk.question) return say(call, desk.question ? desk.ask(lang) : Desk.idle(lang), { hangUp: !desk.question });
    const { question } = desk;
    const text = desk.note({ [question]: pressed }, lang);
    conversation.note(`they pressed ${digit}, so the answer to ${question} is ${pressed}. The line already said: "${text}"`);
    return say(call, text, { hangUp: !desk.question });
  }

  async function answer(call, words, outerSignal) {
    heardFrom(call);
    call.digits = "";
    const { conversation } = call;
    conversation.hears(words);
    if (call.toTell) return tell(call);
    if (call.desk && !call.desk.question) return say(call, Desk.idle(conversation.language), { hangUp: true });
    if (Date.now() - call.started > limits.callMs) return say(call, phrase("tooLong", conversation.language), { hangUp: true });
    if (!canTalk(call)) return say(call, withoutModel(call));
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
      return say(call, call.failures >= 2 ? withoutModel(call) : phrase("slow", conversation.language));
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
    if (call.toTell) await tell(call);
    else if (call.desk) await officeKey(call, digit);
    else if (digit === "*") {
      call.digits = "";
      await say(call, phrase("cleared", call.conversation.language));
    } else if (digit === "#") {
      await numberTyped(call);
    } else if (/^\d$/.test(digit)) {
      if (call.digits.length < MOST_DIGITS) call.digits += digit;
      call.keypadTimer = setTimeout(() => void numberTyped(call), limits.keypadMs);
    }
  });

  /** Make one of the two calls of an office check. */
  async function place(kind, check) {
    const office = kind === "office";
    const seconds = office ? OFFICE_CALL_SECONDS : Math.max(60, Math.round(limits.callMs / 1000) + 60);
    const { callSid } = await voiceChannel.initiateOutboundConversation({
      to: office ? check.office.phone : check.caller,
      twimlOptions: {
        welcomeGreeting: office ? check.desk.greeting() : callbackGreeting(check.language),
        // An office must hear that an AI is calling, even if they talk over it.
        ...(office ? { welcomeGreetingInterruptible: "none", actionUrl: officeEndUrl } : {}),
        customParameters: { leg: kind, check: check.id },
      },
      callOptions: {
        timeout: 30,
        timeLimit: seconds,
        ...(office ? { machineDetection: "Enable", asyncAmd: "true" } : {}),
      },
    });
    legs.set(callSid, { kind, check });
    // If Twilio's report of how the call went is lost, the check still moves on.
    setTimeout(() => legDone(callSid), (seconds + 60) * 1000).unref?.();
    log("office-check", { check: check.id, state: `calling ${kind}`, call: callSid });
  }

  /** One of those calls is over. Twilio can report this more than once. */
  function legDone(callSid) {
    const leg = legs.get(callSid);
    if (!leg) return;
    legs.delete(callSid);
    if (leg.kind === "office") checks.officeDone(leg.check);
    else checks.callbackDone(leg.check);
  }

  voiceChannel.onCallStatus(({ callSid, callStatus, isUnreached }) => {
    if (isUnreached || callStatus === "completed") legDone(callSid);
  });

  voiceChannel.onAmd(async ({ callSid, isMachine }) => {
    const leg = legs.get(callSid);
    // A person who has already answered a question is not an answering machine.
    if (!isMachine || leg?.kind !== "office" || Object.keys(leg.check.desk.answers).length) return;
    log("office-check", { check: leg.check.id, state: "answering machine" });
    await voiceChannel.endCall(callSid);
    legDone(callSid);
  });

  const silent = new Map();
  voiceChannel.on("setup", ({ callSid, from, customParameters }) => {
    callLimits.started();
    log("start", { call: callSid });
    const check = checks.running.get(customParameters?.check);
    if (check) legs.set(callSid, { kind: customParameters.leg, check });
    else callers.set(callSid, from);
    // Until the caller speaks there is nobody to talk to, so a silent call is hung up.
    const timer = setTimeout(() => {
      silent.delete(callSid);
      callers.delete(callSid);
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
    if (call.check) checks.begin(call.check);
    legDone(call.id);
  });

  return { calls, callLimits, checks, legs, silent };
}
