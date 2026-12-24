import { expect, test } from "vitest";
import { Store } from "../shared/db.js";
import { migrations } from "../services/order/migrations/schema.js";
import { OrderModel } from "../services/order/models/order.model.js";
import { CustomerModel } from "../services/order/models/customer.model.js";
import { OrderService } from "../services/order/services/order.service.js";
import { CustomerService } from "../services/order/services/customer.service.js";

test("order lifecycle works through the service layer without HTTP or React", () => {
  const db = new Store(":memory:", migrations, 4001);
  try {
    const customers = new CustomerModel(db);
    const contacts = new CustomerService(db, customers);
    const orders = new OrderService(
      db,
      new OrderModel(db, customers),
      customers,
    );
    const customer = contacts.save({
      name: "A Smith",
      email: "a@example.org",
      phone: "1234567890",
      address: "12 Main Road",
    });
    const draft = orders.save({
      customerId: customer.id,
      currency: "USD",
      notes: "",
      items: [
        {
          name: "Notebook",
          description: "",
          quantity: 2,
          unitPrice: 450,
          discount: 50,
          taxRate: 1000,
        },
      ],
    });
    const id = draft.id;
    expect(orders.get(id)).toMatchObject({ status: "DRAFT", total: 935 });
    orders.transition(id, "confirm", { version: 1 });
    expect(() => orders.transition(id, "complete", {})).toThrow();
    expect(orders.history(id).map((row) => row.status)).toEqual([
      "DRAFT",
      "CONFIRMED",
    ]);
  } finally {
    db.db.close();
  }
});
