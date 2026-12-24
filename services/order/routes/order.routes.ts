import { Router } from "express";
import type { OrderController } from "../controllers/order.controller.js";
export function orderRoutes(c: OrderController) {
  const router = Router();
  router.route("/").get(c.list).post(c.create);
  router.route("/:id").get(c.get).patch(c.update);
  router.get("/:id/history", c.history);
  for (const action of ["confirm", "process", "complete", "cancel"] as const)
    router.post("/:id/" + action, c.transition(action));
  return router;
}
