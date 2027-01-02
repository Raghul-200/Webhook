import { useContext, useRef, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Plus, Trash2 } from "lucide-react";
import { api } from "../services/api";
import { useData, useAction, Context, useChoices } from "../hooks/requests";
import { Heading, Wait, Breakdown } from "../components/ui";
import type { Client, Line, Doc } from "../types/records";
import { cash, Today } from "../utils/format";
import { calculate } from "../../../shared/model";
export function CustomerForm({ client }: { client?: Client }) {
  const nav = useNavigate(),
    { notify } = useContext(Context),
    { run, busy, message } = useAction();
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.currentTarget));
    run(async () => {
      const c = await api(
        "customers" + (client ? "/" + client.id : ""),
        body,
        client ? "PATCH" : "POST",
      );
      nav("/customers/" + c.id);
      notify("Customer saved");
    });
  }
  return (
    <>
      <Heading name={client ? "Edit customer" : "New customer"} />
      <form onSubmit={submit} className="box compact">
        <label>
          Name
          <input required name="name" defaultValue={client?.name} />
        </label>
        <label>
          Email
          <input
            type="email"
            name="email"
            required
            defaultValue={client?.email}
          />
        </label>
        <label>
          Phone
          <input
            type="tel"
            required
            name="phone"
            defaultValue={client?.phone}
          />
        </label>
        <label>
          Billing address
          <textarea required name="address" defaultValue={client?.address} />
        </label>
        {message}
        <button className="primary" disabled={busy}>
          Save customer
        </button>
      </form>
    </>
  );
}
export function SettingsForm() {
  const { data, error } = useData<{ business: string }>("settings"),
    { notify } = useContext(Context),
    { run, busy, message } = useAction();
  return (
    <>
      <Heading
        name="Business settings"
        sub="The business name appears on newly generated invoices."
      />
      {data ? (
        <form
          className="box compact"
          onSubmit={(e) => {
            e.preventDefault();
            const business = new FormData(e.currentTarget).get("business");
            run(async () => {
              await api("settings", { business }, "PATCH");
              notify("Settings saved");
            });
          }}
        >
          <label>
            Business name
            <input name="business" required defaultValue={data.business} />
          </label>
          {message}
          <button className="primary" disabled={busy}>
            Save changes
          </button>
        </form>
      ) : (
        <Wait error={error} />
      )}
    </>
  );
}
const empty = {
  name: "",
  description: "",
  quantity: 1,
  unitPrice: 0,
  discount: 0,
  taxRate: 0,
};
export function OrderForm({ doc }: { doc?: Doc }) {
  const nav = useNavigate(),
    [query] = useSearchParams(),
    { notify } = useContext(Context),
    { run, busy, message } = useAction();
  const clients = useChoices("customers");
  const [items, set] = useState<Line[]>(
    doc?.items.map(
      ({ name, description, quantity, unitPrice, discount, taxRate }) => ({
        name,
        description,
        quantity,
        unitPrice,
        discount,
        taxRate,
      }),
    ) || [empty],
  );
  const keys = useRef(items.map((_, i) => i)),
    nextKey = useRef(items.length);
  const [currency, c] = useState(doc?.currency || "USD");
  const [customerId, pick] = useState(
    doc?.customerId || Number(query.get("customerId")),
  );
  let totals;
  try {
    totals = calculate(items);
  } catch {
    totals = null;
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const notes = new FormData(e.currentTarget).get("notes"),
      confirm =
        (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ===
        "confirm";
    run(async () => {
      const result = await api(
        "orders" + (doc ? "/" + doc.id : ""),
        { customerId, currency, notes, items, version: doc?.version },
        doc ? "PATCH" : "POST",
      );
      if (confirm) {
        try {
          await api("orders/" + result.id + "/confirm", {
            version: result.version,
          });
        } catch {
          nav("/orders/" + result.id);
          notify("Draft saved. Check status before confirming.");
          return;
        }
      }
      nav("/orders/" + result.id);
      notify(confirm ? "Order confirmed" : "Draft saved");
    });
  }
  return (
    <>
      <Heading name={doc ? "Edit " + doc.number : "New order"} />
      <form onSubmit={submit}>
        <article className="box flex gap-4 flex-wrap">
          <label className="grow">
            Customer
            <select
              required
              value={customerId || ""}
              onChange={(e) => pick(+e.target.value)}
            >
              <option value="">Select customer</option>
              {clients.rows.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} · {v.email}
                </option>
              ))}
            </select>
          </label>
          <label>
            Currency
            <select
              value={currency}
              onChange={(e) => c(e.target.value as Doc["currency"])}
            >
              {["USD", "EUR", "GBP", "INR"].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="self-end"
            onClick={() => nav("/customers/new")}
          >
            New customer
          </button>
          {clients.error && <Wait error={clients.error} />}
        </article>
        <article className="box">
          <h2>Line items</h2>
          {items.map((v, i) => {
            function update(p: Partial<Line>) {
              set(items.map((r, j) => (j === i ? { ...r, ...p } : r)));
            }
            return (
              <div className="line" key={keys.current[i]}>
                <label>
                  Item name
                  <input
                    required
                    value={v.name}
                    onChange={(e) => update({ name: e.target.value })}
                  />
                </label>
                {(
                  ["quantity", "unitPrice", "discount", "taxRate"] as const
                ).map((k, j) => (
                  <label key={k}>
                    {["Qty", "Unit price", "Discount", "Tax %"][j]}
                    <input
                      required
                      type="number"
                      step={j ? ".01" : "1"}
                      min={j ? 0 : 1}
                      max={j === 3 ? 100 : undefined}
                      defaultValue={v[k] / (j ? 100 : 1)}
                      onChange={(e) =>
                        update({
                          [k]: Math.round(
                            e.target.valueAsNumber * (j ? 100 : 1),
                          ),
                        })
                      }
                    />
                  </label>
                ))}
                <button
                  type="button"
                  aria-label="Remove item"
                  disabled={items.length === 1}
                  onClick={() => {
                    keys.current.splice(i, 1);
                    set(items.filter((_, j) => i !== j));
                  }}
                >
                  <Trash2 />
                </button>
                <input
                  placeholder="Description (optional)"
                  aria-label="Description"
                  value={v.description}
                  onChange={(e) => update({ description: e.target.value })}
                />
              </div>
            );
          })}
          <button
            type="button"
            onClick={() => {
              keys.current.push(nextKey.current++);
              set([...items, empty]);
            }}
          >
            <Plus />
            Add item
          </button>
        </article>
        <article className="box flex gap-6 flex-wrap">
          <label className="grow">
            Notes
            <textarea name="notes" defaultValue={doc?.notes} />
          </label>
          {totals ? (
            <Breakdown data={totals} c={currency} />
          ) : (
            <Wait error="Check prices, discounts and tax." />
          )}
        </article>
        {message}
        <div className="flex gap-3 justify-end">
          <button disabled={busy || !totals}>Save as draft</button>
          <button
            className="primary"
            value="confirm"
            disabled={busy || !totals}
          >
            Confirm order
          </button>
        </div>
      </form>
    </>
  );
}
export function InvoiceForm() {
  const [params] = useSearchParams(),
    nav = useNavigate(),
    { notify } = useContext(Context),
    { run, busy, message } = useAction();
  const orders = useChoices("invoices/eligible-orders");
  const eligible = orders.rows;
  const [orderId, pick] = useState(Number(params.get("orderId")));
  const [dueDate, set] = useState(
    new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
  );
  return (
    <>
      <Heading
        name="New invoice"
        sub="Choose an order received by webhook. Billing details reflect the customer at order completion."
      />
      <form
        className="box compact"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            const v = await api("invoices", { orderId, dueDate });
            nav("/invoices/" + v.id);
            notify("Invoice generated");
          });
        }}
      >
        <label>
          Order
          <select
            required
            value={orderId || ""}
            onChange={(e) => pick(+e.target.value)}
          >
            <option value="">Select order</option>
            {eligible.map((o) => (
              <option key={o.id} value={o.id}>
                {o.number} · {o.name} · {cash(o.total, o.currency)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Due date
          <input
            required
            type="date"
            min={Today()}
            value={dueDate}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        {orders.loaded &&
          (!eligible.length ||
            (!!orderId && !eligible.some((o) => o.id === orderId))) && (
            <p role="status">
              No eligible delivery for this order. Check that its webhook
              included customer details and that it hasn't been invoiced.
            </p>
          )}
        {orders.error && <Wait error={orders.error} />}
        <button type="button" onClick={orders.reload} disabled={busy}>
          Refresh orders
        </button>
        {message}
        <button
          className="primary"
          disabled={
            busy || !orders.loaded || !eligible.some((o) => o.id === orderId)
          }
        >
          Generate invoice
        </button>
      </form>
    </>
  );
}
