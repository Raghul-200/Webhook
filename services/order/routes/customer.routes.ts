import { Router } from "express";
import type { CustomerController } from "../controllers/customer.controller.js";
export function customerRoutes(c: CustomerController) {
  const router = Router();
  router.route("/").get(c.list).post(c.create);
  router.route("/:id").get(c.get).patch(c.update);
  return router;
}
