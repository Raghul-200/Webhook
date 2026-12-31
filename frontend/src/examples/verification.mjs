import { createHash, createHmac } from "node:crypto";

// Call after app.use(express.json()) and before any catch-all routes.
export function installVerification(app, domain, projectId) {
  app.post("/.well-known/webhook-verification", (req, res) => {
    const { challenge } = req.body ?? {};
    if (
      req.body?.domain !== domain ||
      req.body?.projectId !== projectId ||
      typeof challenge !== "string" ||
      !/^[a-f0-9]{64}$/.test(challenge)
    )
      return res.sendStatus(400);

    const secret = process.env.WEBHOOK_SECRET;
    if (!secret) return res.sendStatus(503);
    const key = createHash("sha256").update(secret).digest();
    const proof = createHmac("sha256", key)
      .update(`webhook-v1:${domain}:${projectId}:${challenge}`)
      .digest("hex");
    res.set("Cache-Control", "no-store").json({ proof });
  });
}
