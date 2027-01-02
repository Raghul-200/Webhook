import { useState, useEffect, useRef } from "react";
import { requestJson } from "../api/client";
import type { Approval, Overview } from "../api/messaging";
import {
  Badge,
  Replay,
  AttemptInfo,
} from "../components/projects/DeliveryTools";

function ServiceApprovals({
  items,
  refresh,
}: {
  items: Approval[];
  refresh: () => Promise<void>;
}) {
  const [tab, setTab] = useState("Pending");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const groups = {
    Pending: items.filter((a) => a.status === "pending"),
    Approved: items.filter((a) => a.status === "approved"),
    Closed: items.filter((a) => ["rejected", "revoked"].includes(a.status)),
  };
  async function decide(
    item: Approval,
    action: "approve" | "reject" | "revoke",
  ) {
    if (
      action === "revoke" &&
      !confirm(
        "Pause delivery to " +
          item.url +
          "? The developer must request approval and verify again.",
      )
    )
      return;
    setBusy(item.requestId);
    setMessage("");
    try {
      await requestJson("/admin/approvals", {
        requestId: item.requestId,
        action,
      });
      setMessage(
        item.serviceId +
          " · " +
          item.organization +
          " · " +
          {
            approve: "Approved. The developer can now verify this receiver.",
            reject: "Request rejected.",
            revoke: "Approval revoked.",
          }[action],
      );
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Unable to save decision.",
      );
    } finally {
      await refresh();
      setBusy("");
    }
  }
  const visible = groups[tab as keyof typeof groups];
  return (
    <section className="project-card bridge approvals">
      <h2>Service approvals</h2>
      <p>
        Review each developer and receiver URL. Approval lets the developer
        verify the endpoint before delivery.
      </p>
      <nav className="bridge-tabs" aria-label="Service approvals">
        {Object.entries(groups).map(([label, rows]) => (
          <button
            key={label}
            aria-pressed={tab === label}
            onClick={() => {
              setTab(label);
              setMessage("");
            }}
          >
            {label} ({rows.length})
          </button>
        ))}
      </nav>
      {message && <p role="status">{message}</p>}
      {!visible.length && (
        <p>
          {tab === "Pending"
            ? "No pending requests. Developers can select Request approval in Projects → Service messaging → Services."
            : tab === "Approved"
              ? "No receivers approved here yet."
              : "No rejected or revoked requests."}
        </p>
      )}
      {visible.map((item) => (
        <article className="approval-item" key={item.requestId}>
          <div>
            <strong>
              {item.organization} · {item.serviceId}
            </strong>
            <p>{item.developer}</p>
            <code dir="ltr">{item.url}</code>
            {item.url.startsWith("http:") && (
              <small>Unencrypted HTTP · Development only</small>
            )}
            <small>
              {item.status === "pending" ? "Requested" : item.status} ·{" "}
              {new Date(item.decidedAt ?? item.requestedAt).toLocaleString()}
            </small>
          </div>
          <div className="bridge-row">
            {item.status === "pending" ? (
              <>
                <button
                  className="secondary"
                  disabled={!!busy}
                  onClick={() => decide(item, "reject")}
                >
                  Reject
                </button>
                <button
                  className="primary"
                  disabled={!!busy}
                  onClick={() => decide(item, "approve")}
                >
                  Approve
                </button>
              </>
            ) : (
              item.status === "approved" && (
                <button
                  className="secondary"
                  disabled={!!busy}
                  onClick={() => decide(item, "revoke")}
                >
                  Revoke
                </button>
              )
            )}
          </div>
        </article>
      ))}
    </section>
  );
}
export default function AdminPage() {
  const [data, setData] = useState<Overview>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const seq = useRef(0);
  async function refresh() {
    const id = ++seq.current;
    try {
      const result = await requestJson<Overview>("/admin");
      if (id === seq.current && result) {
        setData(result);
        setError("");
      }
    } catch (e) {
      if (id === seq.current) {
        setData(undefined);
        setError(e instanceof Error ? e.message : "Unable to load operations.");
      }
    }
  }
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 10000);
    return () => {
      clearInterval(timer);
      seq.current++;
    };
  }, []);
  return (
    <main className="projects operations">
      <div className="project-heading">
        <div>
          <h1>Delivery operations</h1>
          <p>Administrator view across projects · Updates every 10 seconds</p>
        </div>
        <button className="secondary" onClick={refresh}>
          Refresh
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!data && !error && <p>Loading activity…</p>}
      {data && (
        <>
          <div className="metrics">
            {[
              ["Connected projects", data.projects],
              ["Verified receivers", data.receivers],
              ["Accepted events", data.events],
            ].map(([label, n]) => (
              <div className="project-card" key={label}>
                <small>{label}</small>
                <strong>{n}</strong>
              </div>
            ))}
          </div>
          <ServiceApprovals items={data.approvals ?? []} refresh={refresh} />
          <section className="project-card bridge">
            <div className="bridge-row">
              <h2>Delivery worker</h2>
              <Badge value={data.worker} />
            </div>
            <p>
              Additional configured hosts ·{" "}
              {data.hosts.join(", ") || "None configured"}
            </p>
            <div className="bridge-row">
              {data.totals.map(({ status, n }) => (
                <span key={status}>
                  <Badge value={status} /> {n}
                </span>
              ))}
            </div>
          </section>
          <section className="project-card bridge">
            <h2>Failed deliveries</h2>
            <p>
              {data.failures.length
                ? "Latest 50 dead letters awaiting replay. Check the receiver before retrying."
                : "No dead letters awaiting replay."}
            </p>
            {data.failures.map((item) => (
              <div className="bridge-item" key={item.deliveryId}>
                <strong>{item.project}</strong>
                <small>Delivery · {item.deliveryId}</small>
                <div className="bridge-row">
                  <AttemptInfo item={item} />
                  <small>{new Date(item.endedAt).toLocaleString()}</small>
                  <Replay
                    onSend={async (details) => {
                      try {
                        await requestJson("/admin/replay", {
                          project: item.project,
                          deliveryId: item.deliveryId,
                          ...details,
                        });
                        setNotice("Replay queued for " + item.deliveryId);
                        await refresh();
                        return true;
                      } catch (e) {
                        setNotice(
                          e instanceof Error
                            ? e.message
                            : "Unable to queue replay.",
                        );
                        return false;
                      }
                    }}
                  />
                </div>
              </div>
            ))}
          </section>
        </>
      )}
    </main>
  );
}
