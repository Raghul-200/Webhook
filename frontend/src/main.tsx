import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  Routes,
  Route,
  NavLink,
  Link,
  useLocation,
} from "react-router-dom";
import {
  LayoutDashboard,
  Users,
  ShoppingCart,
  FileText,
  Settings,
  PanelLeft,
  CalendarDays,
  ChevronRight,
  ChevronsUpDown,
  Layers3,
} from "lucide-react";
import { Context, useData } from "./hooks/requests";
import { title } from "./utils/format";
import Dashboard from "./views/Dashboard";
import { List, Detail } from "./views/Records";
import {
  CustomerForm,
  OrderForm,
  InvoiceForm,
  SettingsForm,
} from "./views/Forms";
import "@fontsource-variable/inter";
import "./style.css";
function Shell() {
  const [open, toggle] = useState(false);
  const { pathname } = useLocation(),
    section = pathname.split("/")[1];
  const settings = useData<{ business: string }>("settings");
  const business = settings.data?.business || "My Business";
  const nav = [
    ["Overview", LayoutDashboard],
    ["Orders", ShoppingCart],
    ["Invoices", FileText],
    ["Customers", Users],
    ["Settings", Settings],
  ] as const;
  return (
    <div className={open ? "shell toggled" : "shell"}>
      <aside>
        <Link className="logo" to="/">
          <span>
            <Layers3 size={24} strokeWidth={2.4} />
          </span>
          Ledgerly
        </Link>
        <nav>
          <small>Workspace</small>
          {nav.map(([label, Icon], i) => (
            <NavLink
              key={label}
              onClick={() => toggle(false)}
              to={i ? "/" + label.toLowerCase() : "/"}
            >
              <Icon />
              {label}
            </NavLink>
          ))}
        </nav>
        <Link className="profile" to="/settings" onClick={() => toggle(false)}>
          <b>
            {business
              .split(" ")
              .slice(0, 2)
              .map((w) => w[0])
              .join("")}
          </b>
          <div className="flex-1 truncate">
            {business}
            <p>Business account</p>
          </div>
          <ChevronsUpDown size={16} />
        </Link>
      </aside>
      {open && <div className="veil" onClick={() => toggle(false)} />}
      <section className="workspace">
        <header>
          <button aria-label="Toggle sidebar" onClick={() => toggle(!open)}>
            <PanelLeft />
          </button>
          <span className="divider" />
          Workspace <ChevronRight size={14} />
          <strong>{section ? title(section) : "Overview"}</strong>
          <span className="ml-auto flex gap-2 items-center">
            <CalendarDays size={16} />
            {new Date().toLocaleDateString("en-US", {
              weekday: "short",
              month: "short",
              day: "numeric",
              year: "numeric",
            })}
          </span>
        </header>
        <main key={pathname}>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            {["customers", "orders", "invoices"].map((kind, i) => (
              <Route key={kind} path={kind}>
                <Route index element={<List kind={kind} />} />
                <Route
                  path="new"
                  element={
                    [<CustomerForm />, <OrderForm />, <InvoiceForm />][i]
                  }
                />
                <Route path=":id" element={<Detail kind={kind} />} />
              </Route>
            ))}
            <Route path="settings" element={<SettingsForm />} />
            <Route path="*" element={<Link to="/">Return to overview</Link>} />
          </Routes>
        </main>
      </section>
    </div>
  );
}
function App() {
  const [revision, refresh] = useState(0),
    [toast, set] = useState(""),
    timer = useRef<number>(0);
  function notify(s: string) {
    refresh((v) => v + 1);
    set(s);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => set(""), 3500);
  }
  return (
    <Context.Provider value={{ revision, notify }}>
      <BrowserRouter>
        <Shell />
        {toast && (
          <div role="status" className="toast">
            {toast}
          </div>
        )}
      </BrowserRouter>
    </Context.Provider>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
