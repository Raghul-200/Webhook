import { useEffect, useState, useContext, useRef } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { Download, Printer } from "lucide-react";
import { states, bills } from "../../../shared/model";
import { OrderForm, CustomerForm } from "./Forms";
import { api, url } from "../services/api";
import { useChoices, useData, Context, useAction } from "../hooks/requests";
import { Breakdown, Heading, New, Table, Wait, Badge } from "../components/ui";
import type { Page, Doc, Event } from "../types/records";
import { date, cash, title, Today } from "../utils/format";
export function List({ kind }: { kind: string }) {
  const [params, update] = useSearchParams(),
    customer = kind === "customers";
  const { data, error } = useData<Page>(kind + "?" + params);
  function filter(k: string, v: string) {
    params.delete("page");
    if (v) params.set(k, v);
    else params.delete(k);
    update(params, { replace: true });
  }
  return (
    <>
      <Heading name={title(kind)}>
        <New kind={kind.slice(0, -1)} />
      </Heading>
      <article>
        <div className="flex gap-3 p-5 flex-wrap items-end">
          <label className="grow">
            Search
            <input
              type="search"
              placeholder={"Search " + kind}
              value={params.get("q") || ""}
              onChange={(e) => filter("q", e.target.value)}
            />
          </label>
          {!customer && (
            <>
              <label>
                Status
                <select
                  value={params.get("status") || ""}
                  onChange={(e) => filter("status", e.target.value)}
                >
                  <option value="">All statuses</option>
                  {(kind === "orders" ? states : bills).map((s) => (
                    <option key={s} value={s}>
                      {title(s)}
                    </option>
                  ))}
                </select>
              </label>
              {kind === "orders" && (
                <CustomerSelect
                  value={params.get("customerId") || ""}
                  change={(v) => filter("customerId", v)}
                />
              )}
              {["from", "to"].map((k) => (
                <label key={k}>
                  {title(k)}
                  <input
                    type="date"
                    value={params.get(k) || ""}
                    onChange={(e) => filter(k, e.target.value)}
                  />
                </label>
              ))}
            </>
          )}
          <button onClick={() => update({})}>Clear</button>
        </div>
        {data ? (
          <Table
            page={data}
            kind={kind}
            num={Number(params.get("page")) || 1}
            change={(n) => filter("page", String(n))}
          />
        ) : (
          <Wait error={error} />
        )}
      </article>
    </>
  );
}
function CustomerSelect({
  value,
  change,
}: {
  value: string;
  change: (v: string) => void;
}) {
  const choices = useChoices("customers");
  return (
    <label>
      Customer
      <select value={value} onChange={(e) => change(e.target.value)}>
        <option value="">All customers</option>
        {choices.rows.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    </label>
  );
}
function ClientHistory({ id }: { id: number }) {
  const [n, page] = useState(1),
    { data, error } = useData<Page>("orders?customerId=" + id + "&page=" + n);
  return (
    <article>
      <div className="paneltitle">
        <h2>Order history</h2>
      </div>
      {data ? (
        <Table kind="orders" page={data} num={n} change={page} />
      ) : (
        <Wait error={error} />
      )}
    </article>
  );
}
function Contact({ c }: { c: Doc["customer"] }) {
  return (
    <div className="leading-6">
      <h2>{c.name}</h2>
      <p>
        {c.email} · {c.phone}
      </p>
      <p className="whitespace-pre-wrap">{c.address}</p>
    </div>
  );
}
const actions: Record<string, string> = {
  confirm: "Confirm order",
  process: "Start processing",
  complete: "Complete order",
  issue: "Issue invoice",
  "record-payment": "Record payment",
};
function InvoiceLink({ orderId }: { orderId: number }) {
  const [invoice, setInvoice] = useState<Doc>();
  const [retry, setRetry] = useState(0);
  const [waiting, setWaiting] = useState(true);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function checkInvoice(attempt: number) {
      try {
        const draft = await api<Doc>("invoices/by-order/" + orderId);
        if (active) {
          console.info("[Ledgerly] Invoice found", {
            orderId,
            invoiceId: draft.id,
            status: draft.status,
          });
          setInvoice(draft);
        }
      } catch {
        if (!active) return;
        if (attempt >= 10) {
          console.warn("[Ledgerly] Invoice lookup timed out", { orderId });
          setWaiting(false);
        } else timer = setTimeout(() => checkInvoice(attempt + 1), 1500);
      }
    }
    void checkInvoice(0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [orderId, retry]);
  if (invoice)
    return (
      <Link className="btn primary" to={"/invoices/" + invoice.id}>
        View invoice {invoice.number}
      </Link>
    );
  if (waiting) return <span role="status">Checking for invoice…</span>;
  return (
    <>
      <span role="status">Invoice unavailable. Check webhook delivery.</span>
      <button
        onClick={() => {
          setWaiting(true);
          setRetry((n) => n + 1);
        }}
      >
        Check again
      </button>
    </>
  );
}
export function Detail({ kind }: { kind: string }) {
  const { id } = useParams(),
    path = kind + "/" + id,
    invoice = kind === "invoices",
    customer = kind === "customers";
  const { data: v, error } = useData<Doc>(path),
    history = useData<Event[]>(customer ? "" : path + "/history");
  const [edit, set] = useState(false),
    [action, choose] = useState(""),
    dialog = useRef<HTMLDialogElement>(null);
  const { notify } = useContext(Context),
    { run, message, busy } = useAction();
  if (!v) return <Wait error={error} />;
  if (edit)
    return (
      <>
        <button className="mb-4" onClick={() => set(false)}>
          Discard edits
        </button>
        {customer ? <CustomerForm client={v} /> : <OrderForm doc={v} />}
      </>
    );
  if (customer)
    return (
      <>
        <Heading name="Customer details">
          <button onClick={() => set(true)}>Edit customer</button>
          <Link className="btn primary" to={"/orders/new?customerId=" + id}>
            New order
          </Link>
        </Heading>
        <article className="box">
          <Contact c={v} />
        </article>
        <ClientHistory id={v.id} />
      </>
    );
  const next = invoice
    ? v.status === "DRAFT"
      ? "issue"
      : v.status === "ISSUED"
        ? "record-payment"
        : ""
    : (
        {
          DRAFT: "confirm",
          CONFIRMED: "process",
          PROCESSING: "complete",
        } as Record<string, string>
      )[v.status];
  const label = (k: string) => actions[k] || "Cancel " + kind.slice(0, -1);
  function ask(k: string) {
    choose(k);
    dialog.current?.showModal();
  }
  return (
    <>
      <Heading name={v.number} sub={"Created " + date(v.createdAt)}>
        {!invoice && v.status === "DRAFT" && (
          <button onClick={() => set(true)}>Edit order</button>
        )}
        {invoice && (
          <>
            <a className="btn" href={url(path + "/pdf")} download>
              <Download />
              Download PDF
            </a>
            <button onClick={() => window.print()}>
              <Printer />
              Print
            </button>
          </>
        )}
        {next && (
          <>
            <button onClick={() => ask("cancel")}>{label("cancel")}</button>
            <button className="primary" onClick={() => ask(next)}>
              {label(next)}
            </button>
          </>
        )}
        {!invoice && v.status === "COMPLETED" && v.total > 0 && (
          <InvoiceLink key={v.id} orderId={v.id} />
        )}
      </Heading>
      <article className="box flex justify-between flex-wrap gap-5">
        <div>
          <Badge s={v.status} />
          {invoice ? (
            <>
              <h2 className="mt-3">{v.business}</h2>
              <Link to={"/orders/" + v.orderId}>{v.orderNumber}</Link>
              <p>
                Issued {v.issueDate || "—"} · Due {v.dueDate}{" "}
                {v.status === "ISSUED" && v.dueDate < Today() && " · Overdue"}
              </p>
              {v.payments[0] && <p>Paid {date(v.payments[0].createdAt)}</p>}
            </>
          ) : (
            <div className="mt-3">
              <Link to={"/customers/" + v.customerId}>Customer details</Link>
            </div>
          )}
        </div>
        <Contact c={invoice ? v : v.customer} />
      </article>
      <article className="overflow-auto mb-5">
        <table>
          <thead>
            <tr>
              {["Item", "Qty", "Unit price", "Discount", "Tax", "Total"].map(
                (x) => (
                  <th key={x}>{x}</th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {v.items.map((i) => (
              <tr key={i.id}>
                <td>
                  {i.name}
                  <p>{i.description}</p>
                </td>
                <td>{i.quantity}</td>
                <td>{cash(i.unitPrice, v.currency)}</td>
                <td>{cash(i.discount, v.currency)}</td>
                <td>{i.taxRate / 100}%</td>
                <td>{cash(i.lineTotal, v.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex p-6 gap-6 flex-wrap">
          <p className="grow whitespace-pre-wrap">{v.notes}</p>
          <Breakdown data={v} c={v.currency} />
        </div>
      </article>
      <article className="box history">
        <h2>History</h2>
        {history.data ? (
          history.data.map((h) => (
            <div className="mt-3" key={h.id}>
              {h.description} · {new Date(h.createdAt).toLocaleString()}
            </div>
          ))
        ) : (
          <Wait error={history.error} />
        )}
      </article>
      <dialog ref={dialog}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            run(async () => {
              const body =
                action === "record-payment"
                  ? { amount: Math.round(Number(data.get("amount")) * 100) }
                  : action === "issue"
                    ? { dueDate: data.get("dueDate") }
                    : invoice
                      ? {}
                      : { version: v.version };
              await api(path + "/" + action, body);
              dialog.current?.close();
              notify("Saved changes to " + v.number);
            });
          }}
        >
          <h2>{label(action)}?</h2>
          <p>
            {v.number} · {cash(v.total, v.currency)}
          </p>
          {action === "complete" && v.total > 0 && (
            <p>Webhook delivery will create a draft invoice due in 30 days.</p>
          )}
          {action === "record-payment" && (
            <label>
              Full amount received
              <input
                name="amount"
                type="number"
                min=".01"
                step=".01"
                required
                defaultValue={(v.total / 100).toFixed(2)}
              />
              This records a manual payment only.
            </label>
          )}
          {action === "issue" && (
            <label>
              Due date
              <input
                name="dueDate"
                type="date"
                min={Today()}
                required
                defaultValue={v.dueDate}
              />
            </label>
          )}
          {action === "cancel" && (
            <p>
              This cannot be undone.{" "}
              {invoice && "This order cannot be invoiced again."}
            </p>
          )}
          {message}
          <div className="flex gap-3">
            <button type="button" onClick={() => dialog.current?.close()}>
              Go back
            </button>
            <button disabled={busy} className="primary">
              {label(action)}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
