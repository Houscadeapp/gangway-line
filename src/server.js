// Starts the phone line. Settings come from the environment; see .env.example.
import Anthropic from "@anthropic-ai/sdk";
import { TAC, TACConfig, TACServer, VoiceChannel } from "twilio-agent-connect";
import { pathToFileURL } from "node:url";
import { Complaints } from "./complaints.js";
import { LIMITS, attachLine } from "./line.js";
import { officesFrom } from "./offices.js";
import { GREETING, HANG_UP, sayAndHangUp } from "./phrases.js";
import { addSite } from "./site.js";

const ENDED = "/call-over";
const HINTS = ["RPSL", "CDC", "INDoS", "e-Navik", "manning agent", "crewing", "sea time", "Anglo-Eastern", "Synergy", "Bernhard Schulte", "Wilhelmsen", "Fleet Management", "Executive Ship Management", "Seven Star", "V Ships", "Maersk", "Ocean Sparkle", "Mumbai", "Chennai", "Kolkata", "Kochi"];

const logLine = (what, data = {}) => console.log(JSON.stringify({ at: new Date().toISOString(), what, ...data }));

/**
 * Build the line and start listening.
 *
 * :param client: A Claude client, or null for keypad checks only.
 * :param offices: The agency offices the line may phone, from officesFrom().
 * :return: {server, line, complaints, stop}.
 */
export async function startLine({ client, model = "claude-opus-5-6", port = 8000, host = "0.0.0.0", limits = LIMITS, log = logLine, offices = new Map(), officeOpen, site, today }) {
  const config = TACConfig.fromEnv();
  const domain = config.voicePublicDomain;
  if (!domain) throw new Error("Set TWILIO_VOICE_PUBLIC_DOMAIN to the public address of this server");
  const tac = await TAC.create({ config });
  const voiceChannel = new VoiceChannel(tac, {
    defaultTwimlOptions: {
      welcomeGreeting: GREETING,
      // One setting that hears and speaks both Hindi and English, even mixed.
      language: "multi",
      interruptible: "any",
      welcomeGreetingInterruptible: "any",
      dtmfDetection: true,
      hints: HINTS.join(","),
      actionUrl: `https://${domain}${ENDED}`,
    },
  });
  const server = new TACServer(tac, { voiceChannel, port, host });
  const complaints = new Complaints({ site: site || domain });
  const liveNow = () => server.fastify.websocketServer?.clients.size ?? 0;
  const line = attachLine({ tac, voiceChannel, client, model, complaints, liveNow, offices, officeOpen, officeEndUrl: `https://${domain}${ENDED}?leg=office`, limits, log, ...(today ? { today } : {}) });

  server.fastify.addHook("preHandler", async (request, reply) => {
    if (request.method === "POST" && request.url.split("?")[0] === "/twiml" && line.callLimits.full()) {
      log("busy");
      return reply.type("application/xml").send(sayAndHangUp("busy"));
    }
    return undefined;
  });
  // Twilio asks what to do next when the live connection ends, for whatever reason.
  server.fastify.post(ENDED, async (request, reply) => {
    // The apology and helpline number are for seafarers, not for an agency's office.
    const failed = request.body?.SessionStatus === "failed" && request.query?.leg !== "office";
    if (failed) log("connection-failed", { code: request.body.ErrorCode });
    return reply.type("application/xml").send(failed ? sayAndHangUp("broken") : HANG_UP);
  });
  addSite(server.fastify, { complaints, phoneNumber: config.phoneNumber });

  await server.start();
  return { server, line, voiceChannel, complaints, stop: async () => { await server.fastify.close(); tac.shutdown(); } };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const hasKey = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
  if (!hasKey) console.warn("No ANTHROPIC_API_KEY. The line will only check licence numbers typed on the keypad.");
  await startLine({
    client: hasKey ? new Anthropic({ maxRetries: 1, timeout: 20_000 }) : null,
    model: process.env.LINE_MODEL || undefined,
    port: Number(process.env.PORT) || 8000,
    site: process.env.LINE_SITE,
    offices: officesFrom(process.env.CHECK_OFFICES),
  });
}
