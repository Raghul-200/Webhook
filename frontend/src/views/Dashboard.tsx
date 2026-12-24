import { useState } from "react";
import { Link } from "react-router-dom";
import {
  ShoppingCart,
  FileText,
  Wallet,
  CheckCheck,
  ArrowRight,
  type LucideIcon,
} from "lucide-react";
import { useData } from "../hooks/requests";
import { Heading, New, Wait, Table } from "../components/ui";
import type { Page, Event } from "../types/records";
import { cash, title } from "../utils/format";
type Group = { currency: string; status: string; n: number; amount: number };
type Summary = {
  groups: Group[];
  daily: (Group & { day: string })[];
  activity: Event[];
};
const days = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    new Date(Date.now() - (n - i - 1) * 86400000).toISOString().slice(0, 10),
  );
const sum = (rows: Group[], key: "amount" | "n" = "n") =>
  rows.reduce((s, g) => s + g[key], 0);
const colors = ["#0cad93", "#5289ed", "#f5ae43", "#a4afc1", "#f47c80"];
const statuses = ["COMPLETED", "PROCESSING", "CONFIRMED", "DRAFT", "CANCELLED"];
const label = (s: string) =>
  new Date(s).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  });
function Curve({
  values,
  color,
  name,
  large = false,
  max = Math.max(...values, 1),
}: {
  values: number[];
  color: string;
  name: string;
  large?: boolean;
  max?: number;
}) {
  const w = large ? 700 : 94,
    h = large ? 190 : 39,
    dx = w / (values.length - 1);
  const y = values.map((v) => h - (v / max) * (h - 3));
  let line = "M0 " + y[0];
  for (let i = 1; i < values.length; i++) {
    const x = (i - 0.5) * dx;
    line +=
      " C" +
      x +
      " " +
      y[i - 1] +
      " " +
      x +
      " " +
      y[i] +
      " " +
      i * dx +
      " " +
      y[i];
  }
  return (
    <svg
      aria-hidden="true"
      className={large ? "curve" : "spark"}
      viewBox={"0 0 " + w + " " + h}
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id={name} x2="0" y2="1">
          <stop stopColor={color} stopOpacity=".24" />
          <stop offset="1" stopColor={color} stopOpacity=".01" />
        </linearGradient>
      </defs>
      <path d={line + " V" + h + " H0 Z"} fill={"url(#" + name + ")"} />
      <path
        d={line}
        stroke={color}
        strokeWidth={large ? 2.7 : 2}
        fill="none"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
function Metric({
  data,
  icon: Icon,
  label,
  color,
  status,
  currency,
}: {
  data?: Summary;
  icon: LucideIcon;
  label: string;
  color: string;
  status?: string;
  currency: string;
}) {
  const metric = (rows: Group[]) =>
    status
      ? sum(
          rows.filter((g) => g.status === status && g.currency === currency),
          "amount",
        )
      : sum(rows);
  const value = data && metric(data.groups);
  const series = days(14).map((d) =>
    metric(data?.daily.filter((row) => row.day === d) || []),
  );
  return (
    <article className="metric">
      <div className="flex items-center gap-3">
        <span style={{ background: color + "17", color }}>
          <Icon size={19} />
        </span>
        {label}
      </div>
      <div className="flex items-end justify-between gap-2 mt-4">
        <strong>
          {value === undefined ? "—" : status ? cash(value, currency) : value}
        </strong>
        <Curve name={label.replaceAll(" ", "")} color={color} values={series} />
      </div>
    </article>
  );
}
function Chart({ data, currency }: { data: Summary; currency: string }) {
  const [range, set] = useState(30),
    [hover, focus] = useState<number>();
  const dates = days(range),
    values = dates.map(
      (day) =>
        sum(
          data.daily.filter(
            (r) =>
              r.day === day &&
              r.status !== "CANCELLED" &&
              r.currency === currency,
          ),
          "amount",
        ) / 100,
    );
  const max = Math.max(4, ...values),
    unit = 10 ** Math.floor(Math.log10(max / 4)),
    top = Math.ceil(max / unit) * unit;
  const total = values.reduce((a, b) => a + b, 0);
  return (
    <article className="chart">
      <div className="paneltitle">
        <h2>Order value</h2>
        <select
          aria-label="Order value period"
          value={range}
          onChange={(e) => set(+e.target.value)}
        >
          {[7, 30, 90].map((n) => (
            <option key={n} value={n}>
              Last {n} days
            </option>
          ))}
        </select>
      </div>
      <strong>{cash(total * 100, currency)}</strong>
      <div
        className="plot"
        onMouseLeave={() => focus(undefined)}
        onMouseMove={(e) => {
          const b = e.currentTarget.getBoundingClientRect();
          focus(Math.round(((e.clientX - b.x) / b.width) * (range - 1)));
        }}
      >
        {[0, 1, 2, 3, 4].map((i) => (
          <div className="tick" key={i} style={{ bottom: i * 25 + "%" }}>
            <span>
              {new Intl.NumberFormat("en-US", {
                notation: "compact",
                style: "currency",
                currency,
                maximumFractionDigits: 2,
                minimumFractionDigits: 0,
              }).format((top * i) / 4)}
            </span>
          </div>
        ))}
        <Curve large name="volume" max={top} values={values} color="#0bad94" />
        {hover !== undefined && dates[hover] && (
          <div
            className="guide"
            style={{ left: (hover / (range - 1)) * 100 + "%" }}
          >
            <span style={hover > range / 2 ? { right: 4 } : { left: 4 }}>
              {label(dates[hover])} · {cash(values[hover] * 100, currency)}
            </span>
          </div>
        )}
      </div>
      <div className="axis flex justify-between">
        {Array.from({ length: 7 }, (_, i) => (
          <span key={i}>{label(dates[Math.round((i * (range - 1)) / 6)])}</span>
        ))}
      </div>
    </article>
  );
}
function Distribution({ groups }: { groups: Group[] }) {
  const total = sum(groups),
    counts = statuses.map((s) => sum(groups.filter((g) => g.status === s)));
  let start = 0;
  return (
    <article className="distribution">
      <h2>Order status</h2>
      <div className="donutrow">
        <div className="donut">
          <svg viewBox="0 0 120 120">
            <circle
              cx="60"
              cy="60"
              r="51"
              fill="none"
              stroke="#edf1f6"
              strokeWidth="14"
            />
            {total > 0 &&
              counts.map((n, i) => {
                const offset = start,
                  len = (100 * n) / total;
                start += len;
                return (
                  <circle
                    key={i}
                    cx="60"
                    cy="60"
                    r="51"
                    fill="none"
                    stroke={colors[i]}
                    strokeWidth="14"
                    pathLength="100"
                    strokeDasharray={
                      Math.max(
                        0,
                        len - (n === total ? 0 : Math.min(0.65, len / 4)),
                      ) + " 100"
                    }
                    strokeDashoffset={-offset}
                    transform="rotate(-90 60 60)"
                  />
                );
              })}
          </svg>
          <div>
            <strong>{total}</strong>
            <p>Total orders</p>
          </div>
        </div>
        <div className="legend">
          {statuses.map((s, i) => (
            <Link key={s} to={"/orders?status=" + s}>
              <i style={{ background: colors[i] }} />
              {title(s)}
              <b>{counts[i]}</b>
            </Link>
          ))}
        </div>
      </div>
      <div className="pending">
        <span>Pending orders</span>
        <b>{total - counts[0] - counts[4]}</b>
      </div>
    </article>
  );
}
function ago(time: string) {
  const m = Math.floor((Date.now() - Date.parse(time)) / 60000);
  return m < 1
    ? "Just now"
    : m < 60
      ? m + "m ago"
      : m < 1440
        ? Math.floor(m / 60) + "h ago"
        : Math.floor(m / 1440) + "d ago";
}
export default function Dashboard() {
  const o = useData<Summary>("order-summary"),
    b = useData<Summary>("invoice-summary"),
    recent = useData<Page>("orders?limit=5");
  const [choice, set] = useState("");
  const currencies = [
    ...new Set(
      [...(o.data?.groups || []), ...(b.data?.groups || [])].map(
        (r) => r.currency,
      ),
    ),
  ];
  const currency = choice || currencies[0] || "USD";
  const events = [...(o.data?.activity || []), ...(b.data?.activity || [])]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 5);
  return (
    <>
      <Heading
        name="Overview"
        sub="Here’s what’s happening with your business today."
      >
        {currencies.length > 1 && (
          <select
            aria-label="Currency"
            value={currency}
            onChange={(e) => set(e.target.value)}
          >
            {currencies.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        )}
        <New kind="order" />
      </Heading>
      {b.error && <Wait error="Invoice service unavailable" />}
      <div className="metrics">
        <Metric
          icon={ShoppingCart}
          color={colors[1]}
          label="Total orders"
          data={o.data}
          currency={currency}
        />
        <Metric
          icon={FileText}
          color="#9064e8"
          label="Total invoices"
          data={b.data}
          currency={currency}
        />
        <Metric
          icon={Wallet}
          color="#eb971c"
          label="Outstanding"
          status="ISSUED"
          data={b.data}
          currency={currency}
        />
        <Metric
          icon={CheckCheck}
          color={colors[0]}
          label="Payments recorded"
          status="PAID"
          data={b.data}
          currency={currency}
        />
      </div>
      {o.data ? (
        <div className="split">
          <Chart data={o.data} currency={currency} />
          <Distribution groups={o.data.groups} />
        </div>
      ) : (
        <Wait error={o.error} />
      )}
      <div className="split">
        <article>
          <div className="paneltitle">
            <h2>Recent orders</h2>
            <Link to="/orders">
              View all <ArrowRight size={15} />
            </Link>
          </div>
          {recent.data ? (
            <Table kind="orders" page={recent.data} />
          ) : (
            <Wait error={recent.error} />
          )}
        </article>
        <article>
          <div className="paneltitle">
            <h2>Recent activity</h2>
          </div>
          {events.map((e) => {
            const order = e.number.startsWith("ORD");
            return (
              <Link
                className="activity"
                to={"/" + (order ? "orders" : "invoices") + "/" + e.ref}
                key={e.number + e.id}
              >
                <span className={order ? "blue" : "purple"}>
                  {order ? <ShoppingCart size={16} /> : <FileText size={16} />}
                </span>
                <div>
                  {e.description}
                  <p>{e.number}</p>
                </div>
                <small>{ago(e.createdAt)}</small>
              </Link>
            );
          })}
          {!events.length && <p className="loading">No activity yet</p>}
        </article>
      </div>
    </>
  );
}
