import express, { type Express } from "express";
// Only the Ledgerly UI route map. No external gateway or auth in this fixture.
export function gateway(order: Express, invoice: Express) {
  const app = express();
  app.use((req, res, next) => {
    const match = req.path.match(
      /^\/api\/v1\/(orders|customers|invoices|settings|order-summary|invoice-summary)(?:\/|$)/,
    );
    if (!match) return next();
    const target = ["orders", "customers", "order-summary"].includes(match[1])
      ? order
      : invoice;
    if (match[1].endsWith("-summary"))
      req.url = req.url.replace(match[1], "summary");
    target(req, res, next);
  });
  return app;
}
