import type { CompletedOrder, Events } from "../../../shared/bridge.js";
import { check, now } from "../../../shared/model.js";
import type { Store } from "../../../shared/db.js";
import type { InvoiceModel } from "../models/invoice.model.js";
import type { PaymentModel } from "../models/payment.model.js";
import {
  invoiceInput,
  paymentInput,
  issueInput,
  cancelInput,
  settingsInput,
} from "../validators/invoice.validator.js";
import { pdf } from "./pdf.service.js";
export type InvoiceAction = "issue" | "cancel" | "record-payment";
export class InvoiceService {
  constructor(
    private transaction: Pick<Store, "write">,
    private readonly invoices: InvoiceModel,
    private payments: PaymentModel,
    private hooks?: Events,
  ) {}
  list(query: Parameters<InvoiceModel["list"]>[0]) {
    return this.invoices.list(query);
  }
  detail(id: number) {
    return this.invoices.detail(id);
  }
  summary() {
    return this.invoices.summary();
  }
  history(id: number) {
    return this.invoices.history(id);
  }
  settings() {
    return this.invoices.settings();
  }
  byOrder(id: number) {
    return this.invoices.byOrder(id);
  }

  configure(input: unknown) {
    return this.invoices.configure(settingsInput.parse(input).business);
  }
  download(id: number) {
    return pdf(this.invoices.get(id));
  }
  eligible(query: Parameters<InvoiceModel["eligible"]>[0]) {
    return this.invoices.eligible(query);
  }
  // Both the signed receiver and manual recovery own a surrounding write transaction.
  createDraft(order: CompletedOrder, dueDate?: string) {
    check(
      !this.invoices.exists(order.id),
      "This order already has an invoice",
      409,
    );
    const at = now();
    const due =
      dueDate ??
      new Date(Date.parse(at) + 30 * 86400000).toISOString().slice(0, 10);
    const id = this.invoices.snapshot(order, due, at);
    this.invoices.log(id, null, "DRAFT", "Invoice generated");
    this.hooks?.invoice(order.id);
    return id;
  }
  create(input: unknown) {
    const { orderId, dueDate } = invoiceInput.parse(input);
    check(dueDate >= now().slice(0, 10), "Choose today or a future due date");
    const result = this.transaction.write(() => {
      const order = this.invoices.receivedOrder(orderId);
      check(
        order,
        "Invoice requires a completed order webhook with customer details. Check delivery and try again.",
        409,
      );
      return this.invoices.detail(this.createDraft(order, dueDate));
    });
    void this.hooks?.flush();
    return result;
  }
  transition(id: number, action: InvoiceAction, input: unknown) {
    return this.transaction.write(() => {
      const invoice = this.invoices.header(id),
        at = now(),
        today = at.slice(0, 10);
      const previous = String(invoice.status);
      const allowed = {
        issue: ["DRAFT"],
        cancel: ["DRAFT", "ISSUED"],
        "record-payment": ["ISSUED"],
      };
      check(
        allowed[action].includes(previous),
        "Invoice action unavailable",
        409,
      );
      let { issueDate, dueDate } = invoice;
      let status: string;
      switch (action) {
        case "record-payment": {
          const { amount } = paymentInput.parse(input);
          check(
            amount === invoice.total,
            "Payment must equal the full invoice amount",
          );
          this.payments.record(id, amount, at);
          status = "PAID";
          break;
        }
        case "issue": {
          const override = issueInput.parse(input ?? {}).dueDate;
          if (override) check(override >= today, "Invalid due date");
          dueDate = override ?? dueDate;
          check(
            String(dueDate) >= today,
            "Due date has passed. Supply a new due date.",
            409,
          );
          issueDate = today;
          status = "ISSUED";
          break;
        }
        case "cancel":
          cancelInput.parse(input ?? {});
          status = "CANCELLED";
          break;
      }
      this.invoices.setStatus(id, status, issueDate, dueDate, at);
      this.invoices.log(
        id,
        previous,
        status,
        status === "PAID"
          ? "Payment recorded"
          : "Invoice " + status.toLowerCase(),
      );
      return this.invoices.detail(id);
    });
  }
}
