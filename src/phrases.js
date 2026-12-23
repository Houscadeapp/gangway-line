// Words the line says by itself, without the model: the greeting, keypad answers and
// what to say when something breaks. They keep working if the model is down.
import { COPY, agentByKey } from "./register.js";
import { sayDigits } from "./spoken.js";

export const GREETING = "Gangway Line. I am an AI assistant for seafarers. Before you pay an agent, tell me the agent's name, or type their licence number and press hash. आप हिंदी में भी बात कर सकते हैं।";

const hindiDate = (iso) => new Intl.DateTimeFormat("hi-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));

const STATUS_HI = { ended: "खत्म हो चुका है", blocked: "निलंबित है", invalid: "अब मान्य नहीं है" };

// What a keypad lookup found. "valid" never stands alone: it always comes with the reason
// it is not enough, and with what the caller should do.
const FOUND = {
  en: {
    status: (a, m) => (m.standing === "valid" ? `${m.say_name} has a licence ${m.say_status}.` : `The official list shows the licence of ${m.say_name} as ${m.say_status}.`),
    notProof: "This does not prove the person who contacted you works there.",
    askMoney: "Has anyone asked you for money?",
    neverPay: "Do not pay anyone to get you a job at sea.",
    stop: "Stop.",
    dont: "Do not pay, and do not send your passport or C D C.",
    stillStop: "But stop. Because of what you told me, do not pay, and do not send your passport or C D C.",
  },
  hi: {
    status: (a, m) => (m.standing === "valid" ? `${m.say_name} का लाइसेंस ${hindiDate(a.validTo)} तक मान्य है।` : `सरकारी सूची में ${m.say_name} का लाइसेंस ${STATUS_HI[m.standing]}।`),
    notProof: "इससे यह साबित नहीं होता कि आपसे बात करने वाला वहीं काम करता है।",
    askMoney: "क्या किसी ने आपसे पैसे मांगे हैं?",
    neverPay: "जहाज़ पर नौकरी के लिए किसी को पैसे मत दीजिए।",
    stop: "रुकिए।",
    dont: "पैसे मत दीजिए, और अपना पासपोर्ट या सी डी सी मत भेजिए।",
    stillStop: "लेकिन रुकिए। आपने जो बताया, उसके कारण पैसे मत दीजिए, और अपना पासपोर्ट या सी डी सी मत भेजिए।",
  },
};

const TEXT = {
  en: {
    moment: "One moment. ",
    slow: "Sorry, I am having trouble. Please say that again.",
    noModel: "Sorry, I cannot talk freely right now, but I can still check a licence. Type the digits of the licence number and press hash. For the government's seafarer helpline number, press 0 and then hash.",
    cleared: "Cleared. Type the digits again, then press hash.",
    typeHelp: "Type only the digits of the licence number, then press hash. For the government's seafarer helpline number, press 0 and then hash.",
    helpline: "The government's 24 hour seafarer helpline is free in India. The number is 1 8 0 0, 8 8 9, 7 7 6 8. Again, 1 8 0 0, 8 8 9, 7 7 6 8.",
    notFound: (digits) => `Stop. Licence number ${sayDigits(digits)} is not in our copy of the official list, from ${COPY.dateText}. Check the digits with the agent. Until then, do not pay, and do not send your passport or C D C.`,
    several: (matches) => `More than one agency has that number. ${matches.map((m) => `${m.say_name}, ${m.place || m.say_licence}`).join(". ")}. Which one is it?`,
    idle: "I cannot hear you, so I will hang up now. Call again any time before you pay an agent.",
    tooLong: "We have reached the time limit for one call. Please call again if you need more. Do not pay an agent before you check.",
    busy: "Sorry, all lines are busy. Please call again in a few minutes. Do not pay an agent before you check.",
    broken: "Sorry, the line has a problem. For help now, call the government's free seafarer helpline on 1 8 0 0, 8 8 9, 7 7 6 8.",
  },
  hi: {
    moment: "एक पल रुकिए। ",
    slow: "माफ़ कीजिए, मुझे सुनने में दिक्कत हुई। कृपया फिर से बोलिए।",
    noModel: "माफ़ कीजिए, अभी मैं खुलकर बात नहीं कर सकती, लेकिन लाइसेंस देख सकती हूँ। लाइसेंस नंबर के अंक दबाइए और फिर हैश दबाइए। सरकारी हेल्पलाइन का नंबर सुनने के लिए ज़ीरो और फिर हैश दबाइए।",
    cleared: "मिटा दिया। अंक फिर से दबाइए, फिर हैश दबाइए।",
    typeHelp: "सिर्फ़ लाइसेंस नंबर के अंक दबाइए, फिर हैश दबाइए। सरकारी हेल्पलाइन का नंबर सुनने के लिए ज़ीरो और फिर हैश दबाइए।",
    helpline: "नाविकों के लिए सरकार की 24 घंटे की हेल्पलाइन भारत में मुफ़्त है। नंबर है 1 8 0 0, 8 8 9, 7 7 6 8। फिर से, 1 8 0 0, 8 8 9, 7 7 6 8।",
    notFound: (digits) => `रुकिए। लाइसेंस नंबर ${sayDigits(digits)} सरकारी सूची की हमारी कॉपी में नहीं है, जो ${hindiDate(COPY.date)} की है। एजेंट से अंक फिर से पूछिए। तब तक पैसे मत दीजिए, और अपना पासपोर्ट या सी डी सी मत भेजिए।`,
    several: (matches) => `इस नंबर की एक से ज़्यादा एजेंसियां हैं। ${matches.map((m) => `${m.say_name}, ${m.place || m.say_licence}`).join("। ")}। इनमें से कौन सी?`,
    idle: "मुझे आपकी आवाज़ नहीं आ रही, इसलिए मैं फ़ोन रख रही हूँ। एजेंट को पैसे देने से पहले कभी भी फिर से फ़ोन कीजिए।",
    tooLong: "एक कॉल का समय पूरा हो गया है। ज़रूरत हो तो फिर से फ़ोन कीजिए। जांच से पहले एजेंट को पैसे मत दीजिए।",
    busy: "माफ़ कीजिए, सभी लाइनें व्यस्त हैं। कुछ मिनट बाद फिर से फ़ोन कीजिए। जांच से पहले एजेंट को पैसे मत दीजिए।",
    broken: "माफ़ कीजिए, लाइन में दिक्कत है। मदद के लिए सरकार की मुफ़्त हेल्पलाइन पर फ़ोन कीजिए, 1 8 0 0, 8 8 9, 7 7 6 8।",
  },
};

/** A fixed phrase. Before the caller has spoken, the language is null and both are said. */
export function phrase(name, language, ...args) {
  const say = (lang) => (typeof TEXT[lang][name] === "function" ? TEXT[lang][name](...args) : TEXT[lang][name]);
  return language ? say(language) : `${say("en").trim()} ${say("hi").trim()}`;
}

/**
 * What the keypad lookup found, as fixed words.
 *
 * :param canTalk: false when the model is not there to hear an answer, so nothing is asked.
 */
export function keypadAnswer(sheet, judgement, language, canTalk = true) {
  const { agency, matches } = judgement;
  if (!agency && !matches.length) return phrase("notFound", language, sheet.lookup.digits);
  if (!agency && canTalk) return phrase("several", language, matches);
  const say = (lang) => {
    const w = FOUND[lang];
    if (!agency) return [...matches.map((m) => w.status(agentByKey(m.key), m)), w.notProof, w.neverPay].join(" ");
    const status = w.status(sheet.agency, agency);
    if (agency.standing !== "valid") return [w.stop, status, w.dont].join(" ");
    if (judgement.verdict === "stop") return [status, w.stillStop].join(" ");
    return [status, w.notProof, canTalk && !sheet.facts.money_asked ? w.askMoney : w.neverPay].join(" ");
  };
  return language ? say(language) : `${say("en")} ${say("hi")}`;
}

const xml = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A phone answer that needs no live connection: says a phrase in both languages and hangs up. */
export const sayAndHangUp = (name) => `<?xml version="1.0" encoding="UTF-8"?><Response>${["en", "hi"].map((l) => `<Say voice="Polly.Aditi" language="${l}-IN">${xml(TEXT[l][name])}</Say>`).join("")}<Hangup/></Response>`;
export const HANG_UP = '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>';
