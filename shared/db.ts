import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { check, filters, now, type calculate } from "./model.js";
import type { z } from "zod";
export class Store {
  db: DatabaseSync;
  constructor(path: string, migrations: string[], owner: number) {
    this.db = new DatabaseSync(path);
    this.db.exec(
      "PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;",
    );
    this.write(() => {
      const dbId = Number(this.one("PRAGMA application_id").application_id);
      check(
        dbId === 0 || dbId === owner,
        "Database belongs to another service",
      );
      this.db.exec("PRAGMA application_id=" + owner);
      const version = Number(this.one("PRAGMA user_version").user_version);
      check(version <= migrations.length, "Unsupported database version");
      migrations
        .slice(version)
        .forEach((sql, i) =>
          this.db.exec(sql + "; PRAGMA user_version=" + (version + i + 1)),
        );
    });
  }
  one(sql: string, ...args: SQLInputValue[]) {
    const row = this.db.prepare(sql).get(...args);
    check(row, "Record not found", 404);
    return row;
  }
  all(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).all(...args);
  }
  run(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).run(...args);
  }
  write<T>(fn: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  insert(table: string, data: Record<string, SQLInputValue>) {
    const keys = Object.keys(data);
    return Number(
      this.run(
        "INSERT INTO " +
          table +
          " (" +
          keys.join(",") +
          ") VALUES (" +
          keys.map(() => "?").join(",") +
          ")",
        ...Object.values(data),
      ).lastInsertRowid,
    );
  }
  lines(
    kind: "order" | "invoice",
    id: number,
    items: ReturnType<typeof calculate>["items"],
  ) {
    for (const {
      name,
      description,
      quantity,
      unitPrice,
      discount,
      taxRate,
      lineTotal,
    } of items)
      this.insert(kind + "_items", {
        [kind + "Id"]: id,
        name,
        description,
        quantity,
        unitPrice,
        discount,
        taxRate,
        lineTotal,
      });
  }
  event(
    kind: "order" | "invoice",
    id: number,
    previous: string | null,
    status: string,
    description: string,
  ) {
    this.insert(kind + "_history", {
      [kind + "Id"]: id,
      previous,
      status,
      description,
      createdAt: now(),
    });
  }
  list(
    kind: "orders" | "customers" | "invoices",
    f: z.infer<typeof filters> & { status?: string; customerId?: number },
  ) {
    const base =
      kind === "orders"
        ? "orders t JOIN customers c ON t.customerId=c.id"
        : kind + " t";
    const search =
      kind === "customers"
        ? "name||' '||email||' '||phone"
        : kind === "orders"
          ? "t.number||' '||c.name"
          : "number||' '||name||' '||orderNumber";
    let where =
      " FROM " + base + " WHERE instr(lower(" + search + "),lower(?))>0";
    const args: SQLInputValue[] = [f.q || ""];
    for (const [clause, v] of [
      ["t.status=", f.status],
      ["t.customerId=", f.customerId],
      ["substr(t.createdAt,1,10)>=", f.from],
      ["substr(t.createdAt,1,10)<=", f.to],
    ] as const)
      if (v) {
        where += " AND " + clause + "?";
        args.push(v);
      }
    return {
      count: this.one("SELECT count(*) AS n" + where, ...args).n,
      rows: this.all(
        "SELECT t.*" +
          (kind === "orders" ? ",c.name" : "") +
          where +
          " ORDER BY t.id DESC LIMIT ? OFFSET ?",
        ...args,
        f.limit,
        (f.page - 1) * f.limit,
      ),
    };
  }
  summary(kind: "order" | "invoice") {
    return {
      groups: this.all(
        "SELECT currency,status,count(*) AS n,sum(total) AS amount FROM " +
          kind +
          "s GROUP BY currency,status",
      ),
      daily: this.all(
        "SELECT substr(createdAt,1,10) AS day,status,currency,count(*) AS n,sum(total) AS amount FROM " +
          kind +
          "s WHERE createdAt>=date('now','-89 days') GROUP BY day,status,currency ORDER BY day",
      ),
      activity: this.all(
        "SELECT h.*,t.number,t.id AS ref FROM " +
          kind +
          "_history h JOIN " +
          kind +
          "s t ON h." +
          kind +
          "Id=t.id ORDER BY h.id DESC LIMIT 8",
      ),
    };
  }
}
export const stamps = "createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL";
export const amounts = `currency TEXT NOT NULL CHECK(length(currency)=3),subtotal INTEGER NOT NULL CHECK(subtotal>=0),discount INTEGER NOT NULL CHECK(discount BETWEEN 0 AND subtotal),tax INTEGER NOT NULL CHECK(tax>=0),total INTEGER NOT NULL CHECK(total=subtotal-discount+tax),notes TEXT NOT NULL,${stamps}`;
export function children(k: "order" | "invoice") {
  const fk = k + "Id INTEGER NOT NULL REFERENCES " + k + "s(id)";
  return `CREATE TABLE ${k}_items(id INTEGER PRIMARY KEY AUTOINCREMENT,${fk},name TEXT NOT NULL,description TEXT NOT NULL,quantity INTEGER NOT NULL CHECK(quantity>0),unitPrice INTEGER NOT NULL CHECK(unitPrice>=0),discount INTEGER NOT NULL CHECK(discount BETWEEN 0 AND quantity*unitPrice),taxRate INTEGER NOT NULL CHECK(taxRate BETWEEN 0 AND 10000),lineTotal INTEGER NOT NULL CHECK(lineTotal>=0)) STRICT;
 CREATE TABLE ${k}_history(id INTEGER PRIMARY KEY,${fk},previous TEXT,status TEXT NOT NULL,description TEXT NOT NULL,createdAt TEXT NOT NULL) STRICT;
 CREATE INDEX items_parent ON ${k}_items(${k}Id);
 CREATE INDEX history_parent ON ${k}_history(${k}Id);
 CREATE INDEX by_status ON ${k}s(status,id);
 CREATE INDEX by_date ON ${k}s(substr(createdAt,1,10));
 CREATE TRIGGER immutable BEFORE UPDATE ON ${k}_history BEGIN SELECT RAISE(ABORT,'immutable'); END;
 CREATE TRIGGER permanent BEFORE DELETE ON ${k}_history BEGIN SELECT RAISE(ABORT,'immutable'); END;`;
}
