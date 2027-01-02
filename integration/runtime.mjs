import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import express from "express";
import { receiver } from "../../hookbridge-sdk/receiver.mjs";
import {
  Webhook,
  WebhookAdmin,
  generateIdempotencyKey,
} from "../../hookbridge-sdk/hookbridge.mjs";

export const completed = "order.completed.v1";
export const generated = "invoice.generated.v1";
export const route = "/webhooks/orders";
export const outbox = `CREATE TABLE publications(
 id INTEGER PRIMARY KEY, event TEXT NOT NULL, orderId INTEGER NOT NULL,
 data TEXT NOT NULL, idempotencyKey TEXT NOT NULL UNIQUE, correlationId TEXT NOT NULL,
 causationId TEXT, status TEXT NOT NULL DEFAULT 'pending', eventId TEXT,
 createdAt TEXT NOT NULL, attemptedAt TEXT, failure TEXT, UNIQUE(event,orderId)
) STRICT;`;

export function required(name, env = process.env) {
  const value = env[name];
  if (!value?.trim()) throw Error("Missing " + name);
  return value;
}
export function client(env = process.env, admin = false) {
  const flag = env.HOOKBRIDGE_ALLOW_LOCAL_HTTP ?? "false";
  if (
    !["true", "false"].includes(flag) ||
    (flag === "true" && env.NODE_ENV === "production")
  )
    throw Error("Invalid HOOKBRIDGE_ALLOW_LOCAL_HTTP");
  const config = {
    baseURL: required("HOOKBRIDGE_URL", env),
    allowLocalHttp: flag === "true",
    apiKey: required(
      admin ? "HOOKBRIDGE_ADMIN_TOKEN" : "HOOKBRIDGE_API_KEY",
      env,
    ),
  };
  return admin
    ? new WebhookAdmin({
        ...config,
        projectId: required("HOOKBRIDGE_PROJECT_ID", env),
      })
    : new Webhook(config);
}
const now = () => new Date().toISOString();
function log(fields) {
  if (process.env.NODE_ENV === "test") return;
  const line = JSON.stringify({ at: now(), ...fields });
  console.log(line);
  if (process.env.NODE_ENV === "production") return;
  try {
    appendFileSync(".hookbridge.log", line + "\n", { mode: 0o600 });
  } catch {
    // Logging failures must never roll back a delivery.
    console.warn("Unable to append to .hookbridge.log");
  }
}

export function bridge(db, service, validate, env = process.env) {
  if (!env.HOOKBRIDGE_ENABLED || env.HOOKBRIDGE_ENABLED === "false") return;
  if (env.HOOKBRIDGE_ENABLED !== "true")
    throw Error("Invalid HOOKBRIDGE_ENABLED");
  const sdk = client(env);
  function queue(event, orderId, data, correlationId, causationId = null) {
    db.insert("publications", {
      event,
      orderId,
      data: JSON.stringify(data),
      idempotencyKey: generateIdempotencyKey(),
      correlationId,
      causationId,
      createdAt: now(),
    });
  }
  function complete(order) {
    if (order.total === 0) return;
    queue(completed, order.id, validate(order), randomUUID());
  }
  function invoice(orderId) {
    const row = db.all(
      `SELECT i.id,i.total,i.currency,c.eventId,c.correlationId FROM invoices i
    JOIN completed_orders c USING(orderId) WHERE i.orderId=?`,
      orderId,
    )[0];
    if (row)
      queue(
        generated,
        orderId,
        {
          invoiceId: row.id,
          orderId,
          total: row.total,
          currency: row.currency,
        },
        row.correlationId,
        row.eventId,
      );
  }
  function mount(app, createDraft) {
    const secret = required("HOOKBRIDGE_SIGNING_SECRET", env);
    const previousSecret = env.HOOKBRIDGE_PREVIOUS_SECRET || undefined;
    if ([secret, previousSecret].includes(env.HOOKBRIDGE_API_KEY))
      throw Error("Use separate signing and publishing credentials");
    app.post(
      [route, "/webhooks/invoices"],
      receiver({
        raw: express.raw,
        destinationId: required("HB_DESTINATION_ID", env),
        secret,
        previousSecret,
        processOnce({ payload, deliveryId }) {
          const { event, eventId, correlationId, causationId, data } = payload;
          const context = {
            service,
            event,
            eventId,
            deliveryId,
            correlationId,
            causationId,
          };
          try {
            // A test route can send Invoice its own generated event. Only
            // acknowledge a signed echo of a confirmed local publication.
            if (event === generated) {
              const row = db.all(
                `SELECT data FROM publications WHERE event=? AND eventId=?
                 AND correlationId=? AND causationId=? AND status='accepted'`,
                event,
                eventId,
                correlationId ?? null,
                causationId ?? null,
              )[0];
              if (!row || !isDeepStrictEqual(JSON.parse(row.data), data))
                throw Object.assign(new Error("Unmatched invoice event"), {
                  code: "unmatched_invoice_publication",
                });
              log({
                ...context,
                orderId: data.orderId,
                invoiceId: data.invoiceId,
                processing: "own_event_acknowledged",
              });
              return;
            }
            if (event !== completed || !correlationId || causationId != null)
              throw Error("Unexpected event");
            const order = validate(data);
            const invoiceId = db.write(() => {
              const body = JSON.stringify(order);
              const inserted = db.run(
                `INSERT INTO completed_orders(orderId,eventId,correlationId,data,processedAt)
       VALUES(?,?,?,?,?) ON CONFLICT(eventId) DO NOTHING`,
                order.id,
                eventId,
                correlationId,
                body,
                now(),
              );
              if (!inserted.changes) {
                db.one(
                  "SELECT 1 FROM completed_orders WHERE eventId=? AND correlationId=? AND data=?",
                  eventId,
                  correlationId,
                  body,
                );
                return null;
              }
              // Commit receipt, draft and generated event together before acknowledging.
              return createDraft(order);
            });
            log({
              ...context,
              orderId: order.id,
              invoiceId,
              duplicate: invoiceId === null,
              processing: "committed",
            });
            flush();
          } catch (error) {
            log({
              ...context,
              processing: "failed",
              error: error.code ?? "invalid_event",
            });
            throw error;
          }
        },
      }),
    );
  }
  async function publish(row) {
    const { id, event, correlationId, causationId, idempotencyKey } = row;
    const context = {
      service,
      id,
      orderId: row.orderId,
      event,
      correlationId,
      causationId,
    };
    db.run(
      "UPDATE publications SET attemptedAt=?,status='unknown' WHERE id=? AND eventId IS NULL",
      now(),
      id,
    );
    let receipt;
    try {
      receipt = await sdk.publish(event, JSON.parse(row.data), {
        idempotencyKey,
        correlationId,
        causationId,
      });
    } catch (error) {
      const status = error.outcomeUnknown ? "unknown" : "failed";
      const failure = [
        error.code ?? "invalid_publication",
        error.status,
        error.attempts,
      ].join("/");
      db.run(
        "UPDATE publications SET status=?,failure=? WHERE id=? AND eventId IS NULL",
        status,
        failure,
        id,
      );
      log({ ...context, status, failure });
      return;
    }
    db.run(
      "UPDATE publications SET eventId=?,status='accepted',failure=NULL WHERE id=?",
      receipt.eventId,
      id,
    );
    log({ ...context, status: "accepted", eventId: receipt.eventId });
  }
  let running;
  async function drain() {
    for (;;) {
      const row = db.all(
        "SELECT * FROM publications WHERE status='pending' ORDER BY id LIMIT 1",
      )[0];
      if (!row) return;
      await publish(row);
    }
  }
  function flush() {
    // Defer network I/O until after the synchronous SQLite transaction.
    running ??= Promise.resolve()
      .then(drain)
      .catch((error) => {
        log({ service, error: error.code ?? "publication_storage_failure" });
      })
      .finally(() => {
        running = undefined;
      });
    return running;
  }
  async function recover(id) {
    const row = db.one(
      "SELECT * FROM publications WHERE id=? AND eventId IS NULL",
      id,
    );
    await publish(row);
    if (!db.one("SELECT eventId FROM publications WHERE id=?", id).eventId)
      throw Error("Publication unresolved");
  }
  return { complete, invoice, mount, flush, recover };
}
