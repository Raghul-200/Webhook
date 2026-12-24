import type { Store } from "../../../shared/db.js";
export class PaymentModel {
  constructor(private store: Store) {}
  record(invoiceId: number, amount: number, createdAt: string) {
    this.store.insert("payments", { invoiceId, amount, createdAt });
  }
}
