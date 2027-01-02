import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { createWebhookHandler } from "./hookbridge.mjs";

// Mount on the registered POST path before any JSON middleware.
export function receiver({
  destinationId,
  secret,
  previousSecret,
  // Let sibling applications supply their own installed Express parser.
  raw = createRequire(import.meta.url)("express").raw,
  processOnce,
}) {
  const secrets =
    previousSecret === undefined ? [secret] : [secret, previousSecret];
  if (
    !destinationId ||
    secrets.some((s) => typeof s !== "string" || Buffer.byteLength(s) < 32)
  )
    throw new Error("Missing receiver configuration");
  const handle = createWebhookHandler({ secrets, processOnce });
  return [
    raw({ type: "application/json", limit: "256kb", inflate: false }),
    (req, res) => {
      if (req.headers["x-hookbridge-signature"] !== undefined)
        return handle(req, res);
      let data;
      try {
        data = JSON.parse(req.body.toString("utf8"));
      } catch {
        return res.sendStatus(400);
      }
      if (
        data?.type !== "hookbridge.challenge" ||
        data.destinationId !== destinationId ||
        typeof data.challengeId !== "string" ||
        !/^[a-f0-9-]{36}$/.test(data.challengeId) ||
        typeof data.nonce !== "string" ||
        !/^[A-Za-z0-9_-]{43}$/.test(data.nonce)
      )
        return res.sendStatus(400);
      const proof = createHmac("sha256", secret)
        .update("verify." + data.challengeId + "." + data.nonce)
        .digest("hex");
      return res.set("X-HookBridge-Proof", proof).status(200).end();
    },
  ];
}
