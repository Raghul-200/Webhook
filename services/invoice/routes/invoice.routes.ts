import { Router } from "express";
import type { InvoiceController } from "../controllers/invoice.controller.js";
export function invoiceRoutes(c: InvoiceController) {
  const router = Router();
  router.get("/summary", c.summary);
  router.route("/settings").get(c.settings).patch(c.configure);
  router.route("/invoices").get(c.list).post(c.create);
  router.get("/invoices/eligible-orders", c.eligible);
  router.get("/invoices/by-order/:id", c.byOrder);
  router.get("/invoices/:id", c.get);
  router.get("/invoices/:id/history", c.history);
  router.get("/invoices/:id/pdf", c.download);
  for (const action of ["issue", "record-payment", "cancel"] as const)
    router.post("/invoices/:id/" + action, c.transition(action));
  return router;
}
