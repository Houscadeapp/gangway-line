// The small website beside the phone line: what it is, and a box for a complaint code.
import { readFileSync } from "node:fs";
import { COPY } from "./register.js";

const ICON = readFileSync(new URL("./icon.svg", import.meta.url), "utf8");
const escape = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const STYLE = `
:root{color-scheme:light dark;--ink:#14212b;--soft:#4a5a66;--paper:#f6f4ee;--card:#fff;--line:#d5d2c6;--accent:#0b5a70}
@media (prefers-color-scheme:dark){:root{--ink:#eceff1;--soft:#a9b7c0;--paper:#101a21;--card:#17242d;--line:#2d3d48;--accent:#7cc4d8}}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:17px/1.55 system-ui,sans-serif}
main{max-width:40rem;margin:0 auto;padding:2.5rem 1.25rem 4rem}h1{font-size:2rem;line-height:1.15;margin:0 0 .75rem;text-wrap:balance}
h2{font-size:1.15rem;margin:2.25rem 0 .5rem}p{margin:0 0 1rem}.soft{color:var(--soft)}
.number{display:inline-block;font-size:1.6rem;font-weight:650;color:var(--accent);font-variant-numeric:tabular-nums}
form{display:flex;flex-wrap:wrap;gap:.6rem;align-items:end;margin-bottom:.9rem}label{flex:1 1 14rem;font-weight:600}
input,textarea{display:block;width:100%;margin-top:.3rem;padding:.65rem .75rem;font:inherit;font-weight:400;color:inherit;background:var(--card);border:1px solid var(--line);border-radius:6px}
textarea{min-height:26rem;line-height:1.45}button{padding:.7rem 1.1rem;font:inherit;font-weight:600;color:var(--paper);background:var(--accent);border:0;border-radius:6px;cursor:pointer}
input:focus-visible,textarea:focus-visible,button:focus-visible,a:focus-visible{outline:3px solid var(--accent);outline-offset:2px}a{color:var(--accent)}
`;

const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><link rel="icon" href="/icon.svg"><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;

const codeForm = (message = "") => `<h2>Read your complaint</h2>${message ? `<p role="alert"><strong>${escape(message)}</strong></p>` : ""}
<form method="post" action="/complaint"><label>The 9-digit code you were given on the call<input name="code" inputmode="numeric" autocomplete="off" maxlength="15" required></label><button>Show my complaint</button></form>
<p class="soft">A complaint is kept for 24 hours and then removed.</p>`;

const home = (phoneNumber, message) => page("Gangway Line", `<h1>Call before you pay a ship-crew agent</h1>
${phoneNumber ? `<p><a class="number" href="tel:${escape(phoneNumber)}">${escape(phoneNumber)}</a></p>` : ""}
<p>Gangway Line is a phone line for seafarers and their families. Say the agent's name in Hindi or English, or type their licence number on the keypad. It checks a copy of India's official licence list from ${escape(COPY.dateText)} and tells you the warning signs.</p>
<p>You talk to an AI assistant. It cannot tell you that an agent is safe. The line is independent and is not run by the government.</p>
<p class="soft">We do not keep a recording or a transcript of your call. The companies that run the phone service and the AI model process what you say so that it can answer.</p>
${codeForm(message)}
<h2>Government help</h2><p>e-Navik, the 24-hour seafarer helpline: <a href="tel:18008897768">1800-889-7768</a>, free in India. From outside India: <a href="tel:+18889880256">+1-888-988-0256</a>. The live licence list is on <a href="${escape(COPY.source)}">the shipping administration's website</a>.</p>`);

const draft = (text) => page("Your complaint", `<h1>Your complaint</h1>
<p>Nothing has been sent. Fill in the parts in [brackets], copy the text and email it to <a href="mailto:enavik.24x7@gov.in">enavik.24x7@gov.in</a> with your messages and receipts.</p>
<label>Complaint text<textarea spellcheck="false">${escape(text)}</textarea></label><p><a href="/">Back</a></p>`);

/** Add the website to a Fastify server. */
export function addSite(fastify, { complaints, phoneNumber }) {
  const send = (reply, html, status = 200) => reply.code(status).type("text/html; charset=utf-8")
    .header("cache-control", "no-store").header("referrer-policy", "no-referrer").header("x-content-type-options", "nosniff")
    .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
    .send(html);
  fastify.get("/", (request, reply) => send(reply, home(phoneNumber)));
  fastify.get("/icon.svg", (request, reply) => reply.type("image/svg+xml").send(ICON));
  fastify.get("/health", async () => ({ status: "ok", list_date: COPY.date }));
  fastify.post("/complaint", { bodyLimit: 1024 }, (request, reply) => {
    const found = complaints.read(request.body?.code);
    if (found.text) return send(reply, draft(found.text));
    return send(reply, home(phoneNumber, found.wait ? "Too many wrong codes came in. Please try again in a minute." : "There is no complaint with that code. Check the digits. Codes stop working after 24 hours."), found.wait ? 429 : 404);
  });
}
