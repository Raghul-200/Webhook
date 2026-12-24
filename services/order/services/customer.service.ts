import type { Store } from "../../../shared/db.js";
import { contact, now } from "../../../shared/model.js";
import type { CustomerModel } from "../models/customer.model.js";
export class CustomerService {
  constructor(
    private transaction: Pick<Store, "write">,
    private readonly customers: CustomerModel,
  ) {}
  list(query: Parameters<CustomerModel["list"]>[0]) {
    return this.customers.list(query);
  }
  get(id: number) {
    return this.customers.get(id);
  }

  save(input: unknown, id?: number) {
    return this.transaction.write(() => {
      const data = id
        ? contact.parse({
            ...contact.strip().parse(this.customers.get(id)),
            ...contact.partial().parse(input),
          })
        : contact.parse(input);
      return this.customers.get(this.customers.save(data, now(), id));
    });
  }
}
