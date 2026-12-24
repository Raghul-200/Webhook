import type { ReactNode } from "react";
import type { Doc, Page } from "../types/records";
import { cash, title, date, Today } from "../utils/format";
import { Link } from "react-router-dom";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
export function Wait({ error }: { error?: string }) {
  return (
    <p className={error ? "error" : "loading"} role="status">
      {error || "Loading…"}
    </p>
  );
}
export function Heading({
  name,
  sub,
  children,
}: {
  name: string;
  sub?: string;
  children?: ReactNode;
}) {
  return (
    <div className="heading flex justify-between items-center gap-4 flex-wrap">
      <div>
        <h1>{name}</h1>
        {sub && <p>{sub}</p>}
      </div>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}
export function New({ kind }: { kind: string }) {
  return (
    <Link className="btn primary" to={"/" + kind + "s/new"}>
      <Plus size={18} />
      New {kind}
    </Link>
  );
}
export function Badge({ s }: { s: string }) {
  return (
    <span className={"badge " + s}>
      <i />
      {title(s)}
    </span>
  );
}
export function Person({ name }: { name: string }) {
  return (
    <span className="person">
      <b
        style={{
          background: ["#e2eaff", "#fce5d9", "#e7e1fb", "#d6f3ee", "#fae1ec"][
            name.charCodeAt(0) % 5
          ],
        }}
      >
        {name
          .split(" ")
          .slice(0, 2)
          .map((w) => w[0])
          .join("")}
      </b>
      {name}
    </span>
  );
}
export function Table({
  kind,
  page,
  num = 1,
  change,
}: {
  kind: string;
  page: Page;
  num?: number;
  change?: (v: number) => void;
}) {
  const customers = kind === "customers",
    invoice = kind === "invoices";
  return !page.count ? (
    <p className="loading">No {kind} found.</p>
  ) : (
    <>
      <div className="overflow-auto">
        <table>
          <thead>
            <tr>
              {(customers
                ? ["Customer", "Email", "Phone", "Created"]
                : [
                    invoice ? "Invoice" : "Order",
                    "Customer",
                    invoice ? "Due date" : "Date",
                    "Status",
                    "Amount",
                  ]
              ).map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {page.rows.map((v) => (
              <tr key={v.id}>
                <td>
                  <Link to={"/" + kind + "/" + v.id}>
                    {customers ? <Person name={v.name} /> : v.number}
                  </Link>
                </td>
                {customers ? (
                  <>
                    <td>{v.email}</td>
                    <td>{v.phone}</td>
                    <td>{date(v.createdAt)}</td>
                  </>
                ) : (
                  <>
                    <td>
                      <Person name={v.name} />
                    </td>
                    <td>{date(invoice ? v.dueDate : v.createdAt)}</td>
                    <td>
                      <Badge s={v.status} />
                      {invoice &&
                        v.status === "ISSUED" &&
                        v.dueDate < Today() &&
                        " Overdue"}
                    </td>
                    <td>{cash(v.total, v.currency)}</td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {change && (
        <div className="flex justify-end items-center gap-3 p-4">
          Page {num} of {Math.ceil(page.count / 10)}
          <button
            aria-label="Previous"
            disabled={num === 1}
            onClick={() => change(num - 1)}
          >
            <ChevronLeft />
          </button>
          <button
            aria-label="Next"
            disabled={num * 10 >= page.count}
            onClick={() => change(num + 1)}
          >
            <ChevronRight />
          </button>
        </div>
      )}
    </>
  );
}
export function Breakdown({
  data,
  c,
}: {
  data: Pick<Doc, "subtotal" | "discount" | "tax" | "total">;
  c: string;
}) {
  return (
    <div className="totals">
      {(["subtotal", "discount", "tax", "total"] as const).map((k) => (
        <div key={k}>
          {k === "total" ? "Grand total" : k}
          <span>
            {k === "discount" ? "− " : ""}
            {cash(data[k], c)}
          </span>
        </div>
      ))}
    </div>
  );
}
