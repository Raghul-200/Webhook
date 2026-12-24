import { check, now } from "../../../shared/model.js";
import type { Store } from "../../../shared/db.js";
import type { InvoiceModel } from "../models/invoice.model.js";
import type { PaymentModel } from "../models/payment.model.js";
import type { OrderClient } from "./orderClient.service.js";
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
    private client: Pick<OrderClient, "fetchOrder">,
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
  async create(input: unknown) {
    const { orderId, dueDate } = invoiceInput.parse(input);
    check(dueDate >= now().slice(0, 10), "Choose today or a future due date");
    const order = await this.client.fetchOrder(orderId);
    check(
      order.status === "COMPLETED" && order.total > 0,
      "Only completed orders with a positive balance are eligible",
      409,
    );
    return this.transaction.write(() => {
      check(
        !this.invoices.exists(orderId),
        "This order already has an invoice",
        409,
      );
      const id = this.invoices.snapshot(order, dueDate, now());
      this.invoices.log(id, null, "DRAFT", "Invoice generated");
      return this.invoices.detail(id);
    });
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
