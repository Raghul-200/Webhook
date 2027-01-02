import { useEffect, useState, useRef } from "react";
import { configured, type Project } from "../../api/projects.api";
import { requestJson } from "../../api/client";
import type { Messaging, Service } from "../../api/messaging";
import { AttemptInfo, Badge, Replay } from "./DeliveryTools";
import Icon from "../ui/Icon";

type Snapshot = Messaging | { connected: false };
const tabs = ["Services", "Routes", "Activity"] as const;

function ReceiverHelp({ service, url }: { service: Service; url: string }) {
  const target = new URL(url);
  const http = target.protocol === "http:";
  if (!service.receiver)
    return (
      <p>
        To receive events, use a reachable HTTPS endpoint or a private IP over
        HTTP in development. Loopback addresses cannot receive.
      </p>
    );
  return (
    <>
      {http && (
        <small>
          Development HTTP sends unencrypted data. Use test events only.
        </small>
      )}
      <p>
        {service.allowed
          ? "Receiver approved. " +
            (service.status === "verified"
              ? "Ready for routes."
              : service.staged
                ? "Install the signing secret and verify this endpoint."
                : "Complete receiver verification to enable routes.")
          : service.approval === "pending"
            ? "Approval requested. Waiting for an administrator to review this receiver."
            : service.approval === "rejected"
              ? "Request rejected. Check the address with your administrator before requesting again."
              : service.approval === "revoked"
                ? "Access revoked. Request approval again to resume receiving events."
                : "Request approval to receive events here. Senders only need a publish key."}
      </p>
      {service.allowed && service.staged && service.status !== "verified" && (
        <p>
          When you activate, the worker will POST to{" "}
          <code>{target.pathname}</code>. Return HTTP 200 with{" "}
          <code>X-HookBridge-Proof</code> from the receiver handler.
        </p>
      )}
      {service.status === "failed" && (
        <p>
          Verification failed. Check that the worker can reach POST{" "}
          <code>{target.pathname}</code> and that the receiver uses this
          destination ID and signing secret. Then retry.
        </p>
      )}
    </>
  );
}

export default function ProjectMessaging({ project }: { project: Project }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="bridge">
      <button
        className="bridge-toggle"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="link" />
        Service messaging
        <Icon name="down" size={16} />
      </button>
      {open && <MessagingConsole project={project} />}
    </section>
  );
}

function MessagingConsole({ project }: { project: Project }) {
  const [data, setData] = useState<Snapshot>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [secret, setSecret] = useState("");
  const [tab, setTab] = useState<(typeof tabs)[number]>("Services");
  const version = useRef(0);
  const writing = useRef(false);
  const valid = configured(project);
  const path = "/projects/" + project.id + "/messaging";
  async function load(action?: object, message = "") {
    if (writing.current) return false;
    const current = ++version.current;
    if (action) {
      writing.current = true;
      setBusy(true);
      setNotice("");
      setError("");
    }
    try {
      const result = await requestJson<Snapshot>(path, action);
      if (!result || current !== version.current) return false;
      if (result.connected && result.issued) {
        const { issued, ...snapshot } = result;
        if (issued.keyId) message += " Key ID " + issued.keyId + ".";
        setSecret(
          issued.secret
            ? "HB_SIGNING_SECRET=" + issued.secret
            : "HB_API_KEY=" + issued.apiKey,
        );
        setData(snapshot);
      } else setData(result);
      if (action) setNotice(message);
      setError("");
      return true;
    } catch (e) {
      if (current === version.current)
        setError(
          e instanceof Error && !(e instanceof TypeError)
            ? e.message
            : "Unable to reach the API. Refresh to check the latest state.",
        );
      return false;
    } finally {
      if (action) {
        writing.current = false;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    void load();
    return () => {
      version.current++;
    };
  }, [path]);
  useEffect(() => {
    if (!data?.connected || secret || error) return;
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 5000);
    return () => clearInterval(timer);
  }, [data?.connected, secret, error, path]);
  const url = (s: Service) =>
    project.endpoints[Number(s.serviceId.split("-")[1]) - 1];
  const act = (s: Service, action: string) =>
    load({ action, serviceId: s.serviceId }, s.serviceId + " updated.");
  const receivers = data?.connected
    ? data.services.filter(
        (s) => s.receiver && s.status === "verified" && s.allowed,
      )
    : [];
  return (
    <div aria-busy={busy}>
      {!valid && (
        <p>Verify the domain before you connect services or add routes.</p>
      )}
      {data?.connected ? (
        <>
          <div className="bridge-row">
            <code>{data.project}</code>
            <span>
              Worker <Badge value={data.worker} />
            </span>
            <button onClick={() => load()}>Refresh</button>
          </div>
          {data.worker !== "running" && (
            <p>
              {data.worker === "paused"
                ? "The worker starts sending within a few seconds of the first receiver approval."
                : "Waiting for the delivery worker. Check that it is running."}
            </p>
          )}
          <nav className="bridge-tabs" aria-label="Service messaging">
            {tabs.map((t) => (
              <button
                key={t}
                aria-pressed={tab === t}
                onClick={() => setTab(t)}
              >
                {t}
              </button>
            ))}
          </nav>
          {secret && (
            <div className="bridge-secret">
              <strong>
                {notice} Save this value now. It is shown only once.
              </strong>
              <input
                aria-label="One-time credential"
                readOnly
                value={secret}
                onFocus={(e) => e.currentTarget.select()}
              />
              <button
                className="secondary"
                onClick={() => {
                  setSecret("");
                  setNotice("");
                }}
              >
                I saved it
              </button>
            </div>
          )}
          <fieldset disabled={busy || !!secret}>
            {tab === "Services" && (
              <>
                <p>
                  Issue a publish key for the sender. On the receiving service,
                  stage a signing secret and install it with the destination ID.
                  Select <strong>Activate &amp; verify</strong> to send a
                  challenge to the saved URL.
                </p>
                <div className="bridge-row">
                  <button
                    className="secondary"
                    onClick={() => setTab("Routes")}
                  >
                    Add route
                  </button>
                  <small>
                    {receivers.length
                      ? "Choose the producer, event and receiver."
                      : "Verify a receiver to enable routing."}
                  </small>
                </div>
                <details className="request">
                  <summary>Node.js integration guide</summary>
                  <p>
                    Copy hookbridge.mjs and receiver.mjs from backend/reference
                    to your service. Set HB_BASE_URL to the API origin. Use a
                    stable business key when retrying a publish.
                  </p>
                  <pre>{`import { Webhook } from "./hookbridge.mjs";
const client = new Webhook({
  apiKey: process.env.HB_API_KEY,
  baseURL: process.env.HB_BASE_URL,
  allowLocalHttp: process.env.NODE_ENV === "development"
});
await client.publish("payment.success", { orderId }, {
  idempotencyKey: "payment-" + orderId
});`}</pre>
                  <p>
                    Mount the receiver at the saved endpoint before JSON
                    parsing. Replace <code>/receive</code> with <code>/</code>{" "}
                    if the saved URL ends at the port. Set HB_DESTINATION_ID to
                    the ID below. Implement processOnce to deduplicate by event
                    ID and commit your business changes in one transaction.
                  </p>
                  <pre>{`import { receiver } from "./receiver.mjs";
app.post("/receive", ...receiver({
  destinationId: process.env.HB_DESTINATION_ID,
  secret: process.env.HB_SIGNING_SECRET,
  previousSecret: process.env.HB_PREVIOUS_SECRET,
  processOnce
}));`}</pre>
                </details>
                {data.services.map((s) => (
                  <div className="bridge-item" key={s.serviceId}>
                    <div className="bridge-row">
                      <strong>{s.serviceId}</strong>
                      <Badge value={s.status} />
                    </div>
                    <code>{url(s)}</code>
                    {s.destinationId && (
                      <small>Destination · {s.destinationId}</small>
                    )}
                    <ReceiverHelp service={s} url={url(s)} />
                    {s.staged && (
                      <p>
                        Install the staged secret before activation. Keep the
                        previous secret during rotation.
                      </p>
                    )}
                    <div className="bridge-row">
                      <button
                        className="secondary"
                        disabled={!valid || s.keys.length >= 2}
                        onClick={() => act(s, "issue")}
                      >
                        Issue publish key
                      </button>
                      {s.receiver && (
                        <>
                          {!s.allowed && (
                            <button
                              className="primary"
                              disabled={!valid || s.approval === "pending"}
                              onClick={() =>
                                void load(
                                  {
                                    action: "requestApproval",
                                    serviceId: s.serviceId,
                                  },
                                  "Request sent to the administrator.",
                                )
                              }
                            >
                              {s.approval === "pending"
                                ? "Approval pending"
                                : s.approval
                                  ? "Request again"
                                  : "Request approval"}
                            </button>
                          )}
                          <button
                            className="secondary"
                            disabled={!valid || s.status === "verifying"}
                            onClick={() => {
                              if (
                                !s.staged ||
                                confirm("Replace the staged secret?")
                              )
                                void act(s, "stage");
                            }}
                          >
                            {s.staged
                              ? "Replace staged secret"
                              : "Stage signing secret"}
                          </button>
                          {(s.staged ||
                            ["failed", "pending"].includes(s.status)) && (
                            <button
                              className="primary"
                              disabled={
                                !valid ||
                                !s.allowed ||
                                data.worker !== "running"
                              }
                              onClick={() => act(s, "verify")}
                            >
                              {s.staged
                                ? s.status === "verified"
                                  ? "Activate rotation"
                                  : "Activate & verify"
                                : "Retry verification"}
                            </button>
                          )}
                        </>
                      )}
                    </div>
                    {s.keys.map((keyId) => (
                      <div className="bridge-row" key={keyId}>
                        <small>Publish key · {keyId}</small>
                        <button
                          onClick={() => {
                            if (confirm("Revoke this publish key immediately?"))
                              void load(
                                {
                                  action: "revoke",
                                  serviceId: s.serviceId,
                                  keyId,
                                },
                                "Key revoked.",
                              );
                          }}
                        >
                          Revoke
                        </button>
                      </div>
                    ))}
                  </div>
                ))}
              </>
            )}
            {tab === "Routes" && (
              <>
                <p>
                  Each event has one producer. Add a route for each verified
                  receiver that needs it.
                </p>
                {receivers.length === 0 && (
                  <div className="bridge-row">
                    <p>
                      Add route requires a verified receiver approved by the
                      operator.
                    </p>
                    <button
                      className="secondary"
                      onClick={() => setTab("Services")}
                    >
                      Set up receiver
                    </button>
                  </div>
                )}
                <form
                  className="route-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const fields = Object.fromEntries(
                      new FormData(e.currentTarget),
                    );
                    void load(
                      { action: "subscribe", ...fields },
                      "Route active.",
                    );
                  }}
                >
                  <label>
                    Producer
                    <select name="producerServiceId">
                      {data.services.map((s) => (
                        <option key={s.serviceId}>{s.serviceId}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Event name
                    <input
                      name="name"
                      list={"events-" + project.id}
                      maxLength={128}
                      required
                      placeholder="payment.success"
                    />
                  </label>
                  <datalist id={"events-" + project.id}>
                    {data.events.map((event) => (
                      <option key={event.name} value={event.name} />
                    ))}
                  </datalist>
                  <label>
                    Receiver
                    <select
                      name="serviceId"
                      required
                      disabled={!receivers.length}
                    >
                      {!receivers.length && (
                        <option value="">None verified</option>
                      )}
                      {receivers.map((s) => (
                        <option key={s.serviceId}>{s.serviceId}</option>
                      ))}
                    </select>
                  </label>
                  <button
                    className="primary"
                    disabled={!valid || !receivers.length}
                  >
                    Add route
                  </button>
                </form>
                {data.routes.map((r) => (
                  <div
                    key={r.subscriptionId}
                    className="bridge-row bridge-item"
                  >
                    <strong>{r.producerServiceId}</strong>
                    <Icon name="arrow" />
                    <code>{r.name}</code>
                    <Icon name="arrow" />
                    <strong>{r.receiver}</strong>
                    <button
                      onClick={() => {
                        if (
                          confirm(
                            "Stop routing future events to this receiver?",
                          )
                        )
                          void load(
                            {
                              action: "unsubscribe",
                              subscriptionId: r.subscriptionId,
                            },
                            "Route removed.",
                          );
                      }}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </>
            )}
            {tab === "Activity" && (
              <>
                <p>
                  Latest 30 event and delivery records. Only HTTP 204 confirms
                  delivery.
                </p>
                {!data.recent.length && <p>No events received yet.</p>}
                {data.recent.map((item) => (
                  <div
                    className="bridge-item"
                    key={item.deliveryId || item.eventId}
                  >
                    <div className="bridge-row">
                      <strong>{item.name}</strong>
                      {item.serviceId}
                      <Badge value={item.status || "no matching route"} />
                    </div>
                    <small>
                      {new Date(item.createdAt).toLocaleString()} ·{" "}
                      {item.eventId}
                    </small>
                    {item.deliveryId && <AttemptInfo item={item} />}
                    {item.status === "retry_scheduled" && item.due && (
                      <small>
                        Retry at {new Date(item.due).toLocaleString()}
                      </small>
                    )}
                    {valid && item.status === "dead_letter" && (
                      <Replay
                        onSend={(details) =>
                          load(
                            {
                              action: "replay",
                              deliveryId: item.deliveryId,
                              ...details,
                            },
                            "Replay queued.",
                          )
                        }
                      />
                    )}
                  </div>
                ))}
                {data.workflows.map((w, i) => (
                  <p key={i}>
                    Workflow · {w.name} ·{" "}
                    {w.status ?? (w.versionId ? "published" : "draft")} ·{" "}
                    {w.instances} instances
                  </p>
                ))}
              </>
            )}
          </fieldset>
        </>
      ) : data ? (
        <div className="bridge-row">
          <p>Register these endpoints as HookBridge services.</p>
          <button
            className="primary"
            disabled={!valid || busy}
            onClick={() => load({ action: "connect" }, "Services connected.")}
          >
            Connect services
          </button>
        </div>
      ) : (
        !error && <p>Loading services…</p>
      )}
      {error && (
        <div role="alert">
          {error}
          <button onClick={() => load()}>Refresh</button>
        </div>
      )}
      {!secret && notice && <p role="status">{notice}</p>}
    </div>
  );
}
