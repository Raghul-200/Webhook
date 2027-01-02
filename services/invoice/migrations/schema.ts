import { outbox } from "../../../shared/bridge.js";
import { amounts, children } from "../../../shared/db.js";
export const migrations = [
  `CREATE TABLE settings(id INTEGER PRIMARY KEY CHECK(id=1),business TEXT NOT NULL) STRICT;
INSERT INTO settings VALUES(1,'My Business');
CREATE TABLE invoices(id INTEGER PRIMARY KEY AUTOINCREMENT,number TEXT GENERATED ALWAYS AS ('INV-'||printf('%05d',id)) STORED UNIQUE NOT NULL,orderId INTEGER NOT NULL UNIQUE,orderNumber TEXT NOT NULL,business TEXT NOT NULL,name TEXT NOT NULL,email TEXT NOT NULL,address TEXT NOT NULL,phone TEXT NOT NULL,issueDate TEXT,dueDate TEXT NOT NULL CHECK(issueDate IS NULL OR dueDate>=issueDate),status TEXT NOT NULL CHECK(status IN ('DRAFT','ISSUED','PAID','CANCELLED')),${amounts}) STRICT;
CREATE TABLE payments(id INTEGER PRIMARY KEY,invoiceId INTEGER NOT NULL UNIQUE REFERENCES invoices(id),amount INTEGER NOT NULL CHECK(amount>0),createdAt TEXT NOT NULL) STRICT;
${children("invoice")}`,
  outbox +
    `CREATE TABLE completed_orders(orderId INTEGER PRIMARY KEY,eventId TEXT NOT NULL UNIQUE,
 correlationId TEXT NOT NULL,data TEXT NOT NULL,processedAt TEXT NOT NULL) STRICT;`,
];
