import type { Request, Response } from "express";
import { key, send } from "../../../shared/http.js";
import type { OrderService, OrderAction } from "../services/order.service.js";
import { orderQuery } from "../validators/order.validator.js";
export class OrderController {
  constructor(private service: OrderService) {}
  summary = (_: Request, r: Response) => send(r, this.service.summary());
  list = (q: Request, r: Response) =>
    send(r, this.service.list(orderQuery.parse(q.query)));
  get = (q: Request, r: Response) =>
    send(r, this.service.get(key.parse(q.params.id)));
  history = (q: Request, r: Response) =>
    send(r, this.service.history(key.parse(q.params.id)));
  create = (q: Request, r: Response) => send(r, this.service.save(q.body), 201);
  update = (q: Request, r: Response) =>
    send(r, this.service.save(q.body, key.parse(q.params.id)));
  transition = (action: OrderAction) => (q: Request, r: Response) =>
    send(r, this.service.transition(key.parse(q.params.id), action, q.body));
}
