import type { Request, Response } from "express";
import { filters } from "../../../shared/model.js";
import { key, send } from "../../../shared/http.js";
import type {
  InvoiceService,
  InvoiceAction,
} from "../services/invoice.service.js";
import { invoiceQuery } from "../validators/invoice.validator.js";
export class InvoiceController {
  constructor(private service: InvoiceService) {}
  settings = (_: Request, r: Response) => send(r, this.service.settings());
  configure = (q: Request, r: Response) =>
    send(r, this.service.configure(q.body));
  summary = (_: Request, r: Response) => send(r, this.service.summary());
  list = (q: Request, r: Response) =>
    send(r, this.service.list(invoiceQuery.parse(q.query)));
  eligible = (q: Request, r: Response) =>
    send(
      r,
      this.service.eligible(
        filters.pick({ page: true, limit: true }).parse(q.query),
      ),
    );
  create = (q: Request, r: Response) =>
    send(r, this.service.create(q.body), 201);
  get = (q: Request, r: Response) =>
    send(r, this.service.detail(key.parse(q.params.id)));
  byOrder = (q: Request, r: Response) =>
    send(r, this.service.byOrder(key.parse(q.params.id)));
  history = (q: Request, r: Response) =>
    send(r, this.service.history(key.parse(q.params.id)));
  download = async (q: Request, r: Response) => {
    const id = key.parse(q.params.id);
    const file = await this.service.download(id);
    r.attachment("invoice-" + id + ".pdf").send(file);
  };
  transition = (action: InvoiceAction) => (q: Request, r: Response) =>
    send(r, this.service.transition(key.parse(q.params.id), action, q.body));
}
