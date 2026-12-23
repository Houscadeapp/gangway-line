# Gangway Line

**Call before you pay a ship-crew agent.** A phone line for seafarers and their families, in Hindi and English, built on Twilio Conversation Relay with Twilio Agent Connect.

Fake agents promise jobs at sea and ask for money first. The people they target are often on a phone, in a hurry, and more at ease speaking than reading a government website. They can call this line instead. It checks India's official list of licensed crew agencies, asks what the agent wanted, and says "Stop, do not pay" when the signs are bad.

## What a call does

1. The caller says the agent's name, or types the licence number on the keypad.
2. The line looks it up in a copy of the official list: 1,004 licences, valid and not valid. Speech recognition often misspells names ("cinergy marine"), so it matches by sound, then **asks which agency was meant**. It never reports a guess as found.
3. It asks one question at a time: was money asked for, what for, which papers.
4. If there is a reason to stop, the caller hears it at once.
5. If the licence is valid, it can **phone the agency's own office**, ask if that person works there and if the job is theirs, and call the seafarer back with the answer.
6. It can write a complaint. The caller gets a 9-digit code to read and copy it on the line's website. Nothing is sent for them.

## The office check

A valid licence does not prove that the person on WhatsApp works for that agency. Only the agency can answer that, so the line asks them.

```
Seafarer's call ──"yes, please ask them"── hangs up
        │
Call to the office:  Is this the right office?  Does Rahul work there?
        │            Is this job yours?  Reads the answers back: is that right?
        │
Call back to the seafarer: "Stop. They said nobody called Rahul works there."
```

- **A "no" counts at once. A "yes" counts only after it is read back,** and even then the seafarer is told it is one person's word and not to pay.
- **The office always hears that an AI is calling,** and can answer by voice or with keys 1, 2 and 3. It is never told who the seafarer is.
- **The line phones only offices you list** in `CHECK_OFFICES`, after they agree. It never uses a number from a caller or an agent, because a fake agent would give their own.
- **It is hard to misuse.** It calls back only the number the seafarer called from, only to the countries you allow, and only if they said yes. It will not read a message or a phone number out to an office. It phones offices from 10 am to 6 pm, Monday to Saturday, at most 10 a day and twice for one office, and an office can ask never to be called again.
- **Nobody is left waiting.** Voicemail, no answer or a failed call still ends in a call back. A missed call back is tried once more.

Rules on automated calls differ by country. Twilio's [India guidelines](https://www.twilio.com/en-us/guidelines/in/voice) ask for the recipient's consent. Check the rules where you are before adding a real office.

## Fixed rules decide, not the AI

Claude runs the conversation. It writes facts on a **case sheet** ([src/case-sheet.js](src/case-sheet.js)), and fixed rules turn the sheet into a verdict. The same facts always give the same answer.

- **The line says "Stop" itself.** Those words are fixed text, spoken the moment the rules decide, before the model says why.
- **It cannot call an agent safe.** Fake agents copy the names of real agencies, so a valid licence proves little. A last check ([src/guard.js](src/guard.js)) swaps any sentence that calls an agent safe or genuine.
- **Heard is not the same as typed.** A licence number that was heard and not found is a reason to check again. Only a typed one is a reason to stop.

```
Caller ── Twilio number ── Conversation Relay (speech to text, text to speech, keypad)
                                   │ live connection, signed by Twilio
                          Twilio Agent Connect (src/server.js)
                                   │
                    line.js: keypad, cutting in, silence, limits
                     │                                    │
       agent.js: Claude, three tools          phrases.js: fixed words,
                     │                         work without the model
       case-sheet.js: the rules ── register.js: the licence list
       desk.js: the office's answers ── office-checks.js: who to phone, and when
                     │
       guard.js: last check before words are spoken
```

## Made for a phone call

- **Hindi, English or both in one sentence.** The line answers in the language the caller used.
- **Cutting in works.** The line stops, and the model is told exactly which words were heard. If the caller talked over the "Stop", it is said again.
- **No dead air.** If an answer is slow, the caller hears "One moment."
- **It keeps working when the AI does not.** After two failures in a call, the keypad check and the helpline number still work. If the live connection breaks, Twilio reads out the helpline number.
- **Limits.** At most 5 calls at once, 40 a day and about 10 minutes each, so a busy day cannot run up an open-ended bill. Change them in `LIMITS` in [src/line.js](src/line.js).

## Privacy

The line keeps no recording and no transcript, and its own log has no phone numbers and none of the caller's words. Complaint drafts stay in memory for 24 hours. If a seafarer asks for an office check, their number and case stay in memory until the line has called them back. A restart clears everything. Twilio and Anthropic process what is said, under their own terms.

## Try it on your computer

You need Node 22.13 or later. No Twilio account and no phone.

```bash
npm install
npm test
npm run phone
```

`npm run phone` starts a private copy of the line and a pretend phone. Type what the caller says, or keys such as `162077#`. Without `ANTHROPIC_API_KEY` in `.env`, only the keypad works.

To try the office check, say you were contacted by "Blue Harbour Test Agency" (licence number 9000009). It is a pretend agency that exists only for tests. Agree to the check and type `bye`. You then play the office, and after that the seafarer again.

The tests make whole calls through the real Twilio kit and the real Claude library. Twilio's side and Claude's answers are played by the tests.

## Put it on a real number

1. In the Twilio Console, open Voice settings, Privacy & Security, and accept the AI/ML addendum. Conversation Relay needs an upgraded account.
2. Host this folder somewhere that stays on and supports WebSockets. Build with `npm ci --omit=dev`, start with `npm start`.
3. Set the values in [.env.example](.env.example) in your host's settings.
4. Set your number's "A call comes in" webhook to `https://YOUR-ADDRESS/twiml`, method POST.

To use the office check, add `CHECK_OFFICES`. `TEST=+12025550199` makes the pretend agency's phone ring at a number of yours. In the Twilio Console, allow voice calls to the countries you need and no others.

## The licence list

The data is a dated copy of the [list published by the Directorate General of Maritime Administration](https://dgma.gov.in/crew-division/list-of-valid-invalid-temporarily-suspended-rpsl). The line says the date when a number is not found. To refresh it, save the page and run `node tools/build-register.mjs`; the file explains how.

This project is independent. It is not run by, or connected to, the Government of India or any agency on the list. It is not legal advice.

## Licence

MIT. See [LICENSE](LICENSE). Licence parsing and the list come from our own [Gangway Check](https://github.com/Houscadeapp/gangway-check); the phone line, name matching by sound, case sheet, office check and call handling are new.
