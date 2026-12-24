import type { Store } from "../../../shared/db.js";
import type { contact, filters } from "../../../shared/model.js";
import type { z } from "zod";
export class CustomerModel {
  constructor(private store: Store) {}
  get(id: number) {
    return this.store.one("SELECT * FROM customers WHERE id=?", id);
  }
  list(query: z.infer<typeof filters>) {
    return this.store.list("customers", query);
  }
  save(data: z.infer<typeof contact>, at: string, id?: number) {
    if (!id)
      return this.store.insert("customers", {
        ...data,
        createdAt: at,
        updatedAt: at,
      });
    this.store.run(
      "UPDATE customers SET name=?,email=?,phone=?,address=?,updatedAt=? WHERE id=?",
      data.name,
      data.email,
      data.phone,
      data.address,
      at,
      id,
    );
    return id;
  }
}
