import type { Request, Response } from "express";
import { filters } from "../../../shared/model.js";
import { key, send } from "../../../shared/http.js";
import type { CustomerService } from "../services/customer.service.js";
export class CustomerController {
  constructor(private service: CustomerService) {}
  list = (q: Request, r: Response) =>
    send(r, this.service.list(filters.parse(q.query)));
  get = (q: Request, r: Response) =>
    send(r, this.service.get(key.parse(q.params.id)));
  create = (q: Request, r: Response) => send(r, this.service.save(q.body), 201);
  update = (q: Request, r: Response) =>
    send(r, this.service.save(q.body, key.parse(q.params.id)));
}
