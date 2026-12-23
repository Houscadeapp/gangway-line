// The last check before words become speech. The line may never call an agent safe or
// genuine: people copy the names of real agencies, and a caller could lose money.
const CLAIM = /\b(?:safe|genuine|legit|legitimate|trustworthy|trusted|reliable|authentic|not a scam|no scam)\b|सुरक्षित|असली|भरोसेमंद|विश्वसनीय/i;
const DENIAL = /\b(?:not|never|no one|cannot|can't|don't|doesn't|isn't|won't|whether|if|nobody|unless|until)\b|नहीं|मत|कि क्या/i;
const REPLACEMENT = {
  en: "I cannot tell you that an agent is safe. I can only say what the official list shows. ",
  hi: "मैं यह नहीं कह सकती कि कोई एजेंट सुरक्षित है। मैं सिर्फ़ यह बता सकती हूँ कि सरकारी सूची में क्या है। ",
};

/** Whether a sentence claims that an agent or job is safe. */
export function claimsSafety(sentence) {
  if (!CLAIM.test(sentence)) return false;
  return /\bnot a scam|no scam\b/i.test(sentence) || !DENIAL.test(sentence);
}

/** Text without the marks a voice would read out loud or stumble on. */
export const forSpeech = (text) => text.replace(/[*_#`>|]+/g, "").replace(/(^|\n)\s*[-•]\s+/g, "$1 ").replace(/\s*\n+\s*/g, " ");

/**
 * Pass text on one sentence at a time, swapping any that claims safety.
 *
 * :param source: The model's words as they arrive.
 * :param language: "en" or "hi", for the replacement.
 */
export async function* guarded(source, language) {
  let held = "";
  let replaced = false;
  const check = (raw) => {
    const sentence = forSpeech(raw);
    if (!claimsSafety(sentence)) return sentence;
    if (replaced) return "";
    replaced = true;
    return REPLACEMENT[language];
  };
  for await (const chunk of source) {
    held += chunk;
    // A full stop inside "R.P.S.L" or "4.5" has no space after it, so it does not split.
    for (let m = /[.!?।]["')]?\s+/.exec(held); m; m = /[.!?।]["')]?\s+/.exec(held)) {
      const end = m.index + m[0].length;
      const sentence = check(held.slice(0, end));
      held = held.slice(end);
      if (sentence) yield sentence;
    }
  }
  const rest = held.trim() ? check(held) : "";
  if (rest) yield rest;
}
