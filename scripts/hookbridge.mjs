import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { z } from "zod";
import {
  client,
  required,
  completed,
  generated,
  route,
} from "../integration/runtime.mjs";
import { completedOrder } from "../shared/bridge.ts";
import { id, money, draft } from "../shared/model.ts";

const [command, arg, other, reason, key] = process.argv.slice(2);
const monitor = command === "monitor";
if (monitor && !["order", "invoice"].includes(arg))
  throw Error("monitor order|invoice EVENT_ID");
const file = monitor ? "services/" + arg + "/.env" : "scripts/.env";
if (existsSync(file)) process.loadEnvFile(file);
const sdk = client(process.env, !monitor);
const print = (obj) => console.log(JSON.stringify(obj, null, 2));
async function* pages(read) {
  let cursor;
  do {
    const page = await read(cursor);
    yield* page.items;
    cursor = page.nextCursor;
  } while (cursor);
}
async function setup() {
  const order = required("ORDER_SERVICE_ID"),
    invoice = required("INVOICE_SERVICE_ID");
  const url = required("INVOICE_DESTINATION_URL");
  const destination = new URL(url);
  if (
    destination.protocol !== "https:" ||
    destination.pathname !== route ||
    destination.username ||
    destination.password ||
    destination.search ||
    destination.hash ||
    invoice === order
  )
    throw Error("Check service IDs and HTTPS destination");
  const deadlineMs = z.coerce
    .number()
    .int()
    .positive()
    .parse(process.env.INVOICE_DEADLINE_MS ?? 86400000);
  const identity = {
    project: required("HOOKBRIDGE_PROJECT_ID"),
    base: required("HOOKBRIDGE_URL"),
    order,
    invoice,
    url,
    deadlineMs,
  };
  const path = ".hookbridge.json";
  const state = existsSync(path)
    ? JSON.parse(readFileSync(path, "utf8"))
    : { identity };
  if (JSON.stringify(identity) !== JSON.stringify(state.identity))
    throw Error(
      "Configuration changed. Reconcile .hookbridge.json before proceeding",
    );
  function save() {
    writeFileSync(path + ".tmp.json", JSON.stringify(state, null, 2), {
      mode: 0o600,
    });
    renameSync(path + ".tmp.json", path);
  }
  async function once(field, run) {
    if (state[field]) return state[field];
    state.pending = field;
    save();
    const receipt = await run();
    const fields = [
      "eventTypeId",
      "destinationId",
      "subscriptionId",
      "workflowId",
      "version",
      "status",
    ];
    state[field] = Object.fromEntries(
      fields.filter((k) => k in receipt).map((k) => [k, receipt[k]]),
    );
    delete state.pending;
    save();
    print({ [field]: state[field] });
    return state[field];
  }
  if (state.pending)
    throw Error(
      "Reconcile uncertain operation in .hookbridge.json: " + state.pending,
    );
  const register = (name, producerServiceId, schema) =>
    sdk.registerEvent({
      name,
      producerServiceId,
      // Remove non-enumerable Zod metadata before SDK descriptor validation.
      schema: JSON.parse(JSON.stringify(z.toJSONSchema(schema))),
    });
  const { eventTypeId } = await once("orderType", () =>
    register(completed, order, completedOrder),
  );
  await once("invoiceType", () =>
    register(
      generated,
      invoice,
      z.strictObject({
        invoiceId: id,
        orderId: id,
        total: money.positive(),
        currency: draft.shape.currency,
      }),
    ),
  );
  const { destinationId } = await once("destination", () =>
    sdk.registerDestination({ serviceId: invoice, url }),
  );
  const started = Boolean(state.challenge);
  await once("challenge", () => sdk.verifyDestination(destinationId));
  if (!state.subscription && (!started || arg !== destinationId)) {
    console.log(
      "Pending ownership check. Confirm verified status in backend before running setup again with destination ID",
      destinationId,
    );
    return;
  }
  await once("subscription", () =>
    sdk.createSubscription({ eventTypeId, destinationId }),
  );
  const name = "Ledgerly completed order to manual invoice";
  if (!state.workflow) {
    for await (const w of pages((c) => sdk.listWorkflows(c)))
      if (w.name === name)
        throw Error("Reconcile existing workflow " + w.workflowId);
  }
  const { workflowId } = await once("workflow", () =>
    sdk.createWorkflow({
      name,
      trigger: completed,
      steps: [
        { key: "complete", event: completed, producer: order, deadlineMs: 0 },
        { key: "generate", event: generated, producer: invoice, deadlineMs },
      ],
      dependencies: [["complete", "generate"]],
    }),
  );
  await once("published", () => sdk.publishWorkflow(workflowId));
}
function show(record, fields) {
  print(
    Object.fromEntries(
      fields
        .split(" ")
        .filter((k) => k in record)
        .map((k) => [k, record[k]]),
    ),
  );
}
switch (command) {
  case "setup":
    await setup();
    break;
  case "monitor":
    print({ liveness: (await sdk.healthCheck())?.status ?? "204" });
    show(
      await sdk.getEventStatus(other),
      "eventId status publishedAt routingStatus correlationId causationId",
    );
    for await (const d of pages((c) => sdk.getDeliveries(other, c))) {
      show(
        d,
        "deliveryId destinationId status acknowledged attemptCount nextRetryAt acknowledgedAt",
      );
      for await (const a of pages((c) =>
        sdk.getDeliveryAttempts(d.deliveryId, c),
      ))
        show(
          a,
          "attemptId attemptNumber sentAt httpStatus timedOut durationMs errorCode nextRetryAt result",
        );
    }
    break;
  case "replay": {
    if (!key || !arg) throw Error("replay EVENT_ID DELIVERY_ID REASON KEY");
    const receipt = await sdk.replayDelivery(other, reason, key);
    if (receipt.eventId !== arg || receipt.deliveryId === other)
      throw Error("Replay receipt mismatch. Inspect backend");
    show(receipt, "eventId deliveryId status");
    break;
  }
  case "workflows":
    for await (const w of pages((c) => sdk.listWorkflows(c)))
      show(w, "name workflowId version");
    for await (const i of pages((cursor) =>
      sdk.listInstances({ correlationId: arg, cursor }),
    )) {
      show(
        await sdk.getInstance(i.instanceId),
        "instanceId workflowId version correlationId status completedSteps missingSteps deadlines",
      );
    }
    break;
  default:
    throw Error("Expected setup, monitor, replay or workflows");
}
