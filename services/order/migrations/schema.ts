import { outbox } from "../../../shared/bridge.js";
import { amounts, children, stamps } from "../../../shared/db.js";
export const migrations = [
  `CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT NOT NULL,email TEXT NOT NULL,phone TEXT NOT NULL,address TEXT NOT NULL,${stamps}) STRICT;
CREATE TABLE orders(id INTEGER PRIMARY KEY AUTOINCREMENT,number TEXT GENERATED ALWAYS AS ('ORD-'||printf('%05d',id)) STORED UNIQUE NOT NULL,customerId INTEGER NOT NULL REFERENCES customers(id),status TEXT NOT NULL CHECK(status IN ('DRAFT','CONFIRMED','PROCESSING','COMPLETED','CANCELLED')),version INTEGER NOT NULL DEFAULT 1,${amounts}) STRICT;
CREATE INDEX customer_orders ON orders(customerId,id);
${children("order")}`,
  outbox,
];
