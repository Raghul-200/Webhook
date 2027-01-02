import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import express from "express";
import http from "node:http";
import { once } from "node:events";
import { approved } from "../engine/src/approvals.js";
import { transport } from "../engine/src/egress.js";
import { tlsReceiver } from "../engine/test/tls.js";
import { open } from "../engine/src/db.js";
import { worker } from "../engine/src/worker.js";
import { vault } from "../engine/src/security.js";
import { Webhook } from "../reference/hookbridge.mjs";
import { receiver } from "../reference/receiver.mjs";

export async function flow(
  t: TestContext,
  call: (
    path: string,
    status: number,
    body?: object,
    cookie?: string,
    method?: string,
  ) => Promise<Response>,
  cookie: string,
  projectId: string,
  baseURL: string,
) {
  const { env } = await import("../src/config/env.js");
  const { closeBridge } = await import("../src/services/bridge.js");
  const searchPath = "hb_messaging_" + randomUUID().replaceAll("-", "");
  const scratch = join(process.cwd(), "tests", ".runs-" + process.pid);
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, "bridge-"));
  const dbAdmin = new Pool({ connectionString: process.env.DATABASE_URL });
  await dbAdmin.query(`CREATE SCHEMA "${searchPath}"`);
  const old = { ...process.env },
    admins = env.ADMIN_USER_IDS;
  process.env.PGOPTIONS = `-c search_path=${searchPath}`;
  process.env.HB_MASTER_KEY = randomBytes(32).toString("hex");
  process.env.HB_EGRESS_HOSTS = "hooks.example,10.0.1.25:8080";
  env.ADMIN_USER_IDS = [];
  const store = await open();
  t.after(async () => {
    await closeBridge();
    await store.close();
    env.ADMIN_USER_IDS = admins;
    for (const key of ["PGOPTIONS", "HB_MASTER_KEY", "HB_EGRESS_HOSTS"]) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
    await dbAdmin.query(`DROP SCHEMA "${searchPath}" CASCADE`);
    await dbAdmin.end();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  });
  const path = "projects/" + projectId + "/messaging";
  const manage = async (body?: object, status = 200) =>
    (await call(path, status, body, cookie)).json();
  const other = await call("register", 201, {
    name: "Operator",
    email: randomUUID() + "@example.org",
    password: randomUUID(),
  });
  const operator = other.headers.get("set-cookie")!.split(";")[0];
  const account = async (session: string) =>
    (await call("home", 200, undefined, session)).json();
  const adminId = (await account(operator)).id;
  await t.test(
    "operator sign-in is isolated from developer accounts and revocable",
    async () => {
      const saved = {
        ADMIN_EMAIL: env.ADMIN_EMAIL,
        ADMIN_PASSWORD: env.ADMIN_PASSWORD,
      };
      const body = { email: "operator@example.org", password: randomUUID() };
      try {
        env.ADMIN_EMAIL = body.email;
        env.ADMIN_PASSWORD = "";
        await call("admin/login", 503, body);
        env.ADMIN_PASSWORD = body.password;
        await call("admin/login", 401, { ...body, password: randomUUID() });
        await call("admin/login", 401, { ...body, email: "other@example.org" });
        const login = await call("admin/login", 200, body);
        const header = login.headers.get("set-cookie")!;
        assert.match(header, /HttpOnly/);
        const session = header.split(";")[0];
        await call("admin", 200, undefined, session);
        await call("admin/replay", 400, {}, session);
        await call("home", 401, undefined, session);
        await call(path, 401, undefined, session);
        assert.equal(
          (await (await call("admin/session", 200, undefined, session)).json())
            .admin,
          true,
        );
        await call("admin/logout", 204, {}, session);
        await call("admin", 401, undefined, session);
        await call("admin/replay", 401, {}, session);
      } finally {
        Object.assign(env, saved);
      }
    },
  );
  await call(path, 401);
  await call(path, 404, { action: "connect" }, operator);
  await call("admin", 403, undefined, cookie);
  await call("admin/replay", 403, {}, cookie);
  env.ADMIN_USER_IDS = [adminId];
  assert.equal((await account(operator)).admin, true);
  await call(path, 404, undefined, operator);
  assert.equal((await manage()).connected, false);
  await manage({ action: "retire" }, 400);
  await t.test(
    "IP-only save, skip, connect, edit, stale results and mixed domain gating",
    async () => {
      const repo = await import("../src/repositories/project.repository.js");
      const create = (endpoints: string[], status = 201) =>
        call(
          "projects",
          status,
          { organizationName: "Switch", endpoints },
          cookie,
        );
      for (const invalid of [
        "10.0.0.256:8080",
        "[2001::xyz]:1",
        "host..example:443",
        "host.example:0",
        "127.0.0.1:65536",
        "https://host.example:bad",
        "[::1]:",
        "10.0.0.1",
      ]) {
        await create([invalid], 400);
      }
      await create(["10.0.1.25:443", "https://10.0.1.25"], 400);
      const ips = ["10.0.1.25:8080", "[2001:db8::1]:8080"];
      const ip = await (await create(ips)).json();
      const base = "projects/" + ip.id;
      const update = async (body: object, status = 200) =>
        (await call(base, status, body, cookie, "PATCH")).json();
      const command = async (body: object, status = 200) =>
        (await call(base + "/messaging", status, body, cookie)).json();
      const skip = {
        dnsStatus: "not_required",
        checkedAt: null,
        verificationError: null,
      };
      const check = async () =>
        (await call(base + "/verify", 200, {}, cookie)).json();
      const ipOnly = (p) => {
        assert.equal(p.domain, null);
        assert.equal(p.verificationUrl, null);
        assert.equal(p.dnsStatus, "not_required");
        assert.equal(p.verificationError, null);
        assert.equal(p.checkedAt, null);
      };
      ipOnly(ip);
      assert.deepEqual(ip.endpoints, [
        "https://10.0.1.25:8080/",
        "https://[2001:db8::1]:8080/",
      ]);
      assert.deepEqual(await check(), skip);
      await call(base, 404, { domain: "bad.example" }, operator, "PATCH");
      await call(base, 401, { domain: null }, "", "PATCH");
      await update({ endpoints: ["10.0.1.25:65536"] }, 400);
      const setup = await command({ action: "connect" });
      assert.equal(setup.services[0].allowed, true);
      const issued = await command({ action: "issue", serviceId: "service-1" });
      const sdk = new Webhook({
        baseURL,
        allowLocalHttp: true,
        apiKey: issued.issued.apiKey,
        maxRetries: 0,
      });
      const mixed = await update({ domain: "localhost" });
      assert.equal(mixed.domain, "localhost");
      assert.equal(mixed.checkedAt, null);
      assert.ok(!("dnsStatus" in mixed));
      assert.ok(!("secretKey" in mixed));
      await command({ action: "connect" }, 409);
      const failed = await check(); // Local receiver expects the original project ID.
      assert.match(failed.verificationError, /No successful response/);
      const old = await repo.verificationTarget(
        (await account(cookie)).id,
        ip.id,
      );
      ipOnly(await update({ domain: "" }));
      assert.deepEqual(await check(), skip);
      const stillConnected = await command({ action: "connect" });
      assert.equal(
        stillConnected.services[0].destinationId,
        setup.services[0].destinationId,
      );
      assert.equal(stillConnected.services[0].keys[0], issued.issued.keyId);
      const back = await update({ domain: "localhost" });
      assert.equal(back.checkedAt, null);
      assert.equal(back.verificationError, null);
      assert.equal(
        await repo.saveCheck(
          (await account(cookie)).id,
          ip.id,
          old.started,
          old.version,
          "stale",
        ),
        undefined,
      );
      const both = await update({
        domain: null,
        endpoints: ["api.example.org:8080", ips[1]],
      });
      assert.equal(both.domain, "api.example.org");
      assert.equal(
        both.verificationUrl,
        "https://api.example.org/.well-known/webhook-verification",
      );
      await command({ action: "connect" }, 409);
      await assert.rejects(sdk.publish("x", {}), { status: 401 });
      ipOnly(await update({ domain: null, endpoints: ips }));
      const final = await command({ action: "connect" });
      assert.notEqual(
        final.services[0].destinationId,
        setup.services[0].destinationId,
      );
      assert.deepEqual(final.services[0].keys, []);
      const listed = await (
        await call("projects", 200, undefined, cookie)
      ).json();
      ipOnly(listed.find((p) => p.id === ip.id));
      await call(base, 204, undefined, cookie, "DELETE");
      const domainOnly = await (await create(["api.example.com:8080"])).json();
      assert.equal(domainOnly.domain, "api.example.com");
      await call(
        "projects/" + domainOnly.id + "/messaging",
        409,
        { action: "connect" },
        cookie,
      );
      await call("projects/" + domainOnly.id, 204, undefined, cookie, "DELETE");
    },
  );
  await t.test(
    "existing private HTTP sender, operator approval, proof retry and signed delivery",
    async (t) => {
      const endpoints = [
        "http://10.122.116.29:3000/",
        "http://10.122.116.29:4000/",
      ];
      const project = await (
        await call(
          "projects",
          201,
          {
            organizationName: "HTTP test",
            endpoints,
          },
          cookie,
        )
      ).json();
      const base = "projects/" + project.id;
      const run = async (body?: object, status = 200) =>
        (await call(base + "/messaging", status, body, cookie)).json();
      const connected = await run({ action: "connect" });
      assert.equal(connected.services[0].allowed, false);
      assert.equal(connected.services[1].allowed, false);
      const sender = "service-1",
        serviceId = "service-2";
      const { issued } = await run({ action: "issue", serviceId: sender });
      // Reproduce an install connected before HTTP receivers existed.
      await store.run("DELETE FROM destinations WHERE project=?", connected.project);
      await run({ action: "stage", serviceId: sender });
      await run({ action: "verify", serviceId: sender }, 409);
      const ask = { action: "requestApproval", serviceId };
      const list = async () =>
        (await (await call("admin", 200, undefined, operator)).json())
          .approvals;
      const decide = (requestId: string, action: string, status = 200) =>
        call("admin/approvals", status, { requestId, action }, operator);
      await call(base + "/messaging", 404, ask, operator);
      await run({ ...ask, url: "http://10.9.0.1:80" }, 400);
      await run(ask);
      await run(ask);
      assert.equal((await list()).length, 1);
      const first = (await list())[0];
      assert.equal(first.url, endpoints[1]);
      assert.equal(first.organization, "HTTP test");
      assert.equal(first.developer, (await account(cookie)).email);
      await call(
        "admin/approvals",
        403,
        { requestId: first.requestId, action: "approve" },
        cookie,
      );
      await run({ action: "verify", serviceId }, 409);
      await decide(first.requestId, "reject");
      assert.equal((await run()).services[1].approval, "rejected");
      await run(ask);
      const current = (await list())[0];
      await decide(first.requestId, "approve", 404);
      await decide(current.requestId, "approve");
      await decide(current.requestId, "reject", 409);
      assert.equal((await run()).services[1].allowed, true);
      const staged = await run({ action: "stage", serviceId });
      assert.deepEqual(staged.services[0].keys, [issued.keyId]);
      const { destinationId } = staged.services[1];
      assert.ok(destinationId);
      const route = {
        action: "subscribe",
        producerServiceId: sender,
        serviceId,
        name: "demo.ping",
      };
      await run(route, 409);
      const app = express();
      let badProof = true;
      const received: string[] = [];
      app.post(
        "/",
        (req, res, next) => {
          if (badProof)
            return res
              .set("X-HookBridge-Proof", "0".repeat(64))
              .status(200)
              .end();
          next();
        },
        ...receiver({
          destinationId,
          secret: staged.issued.secret,
          processOnce: async ({ payload }) => {
            received.push(payload.event);
          },
        }),
      );
      const server = app.listen(0, "127.0.0.1");
      await once(server, "listening");
      t.after(() => {
        server.close();
        server.closeAllConnections();
      });
      // Substitute only the final network hop. No traffic leaves the test machine.
      const send = transport(
        "",
        undefined,
        (options, callback) => {
          assert.equal(options.protocol, "http:");
          assert.equal(options.headers.Host, "10.122.116.29:4000");
          assert.equal(options.path, "/");
          return http.request(
            { ...options, hostname: "127.0.0.1", port: server.address().port },
            callback,
          );
        },
        async (target) => approved(store, target),
      );
      const target = {
        url: endpoints[1],
        destinationId,
        project: connected.project,
        timeoutMs: 2000,
      };
      await assert.rejects(
        send({ ...target, project: "other" }, Buffer.from("{}")),
      );
      await assert.rejects(
        send({ ...target, url: endpoints[1] + "different" }, Buffer.from("{}")),
      );
      const runner = worker(store, vault(), { send });
      await run({ action: "verify", serviceId });
      await runner.verify();
      assert.equal((await run()).services[1].status, "failed");
      await run(route, 409);
      badProof = false;
      await run({ action: "verify", serviceId });
      await runner.verify();
      assert.equal((await run()).services[1].status, "verified");
      assert.equal((await run(route)).routes.length, 1);
      const sdk = new Webhook({
        baseURL,
        allowLocalHttp: true,
        apiKey: issued.apiKey,
      });
      await sdk.publish("demo.ping", { test: true });
      await runner.deliver();
      assert.deepEqual(received, ["demo.ping"]);
      assert.equal((await run()).recent[0].httpStatus, 204);
      await decide(current.requestId, "revoke");
      assert.equal((await run()).services[1].allowed, false);
      await assert.rejects(send(target, Buffer.from("{}")));
      await run(ask);
      const stale = (await list())[0];
      await call(
        base,
        200,
        { endpoints: [endpoints[0], endpoints[1] + "new"] },
        cookie,
        "PATCH",
      );
      await decide(stale.requestId, "approve", 404);
      assert.equal((await list()).length, 0);
      await call(base, 204, undefined, cookie, "DELETE");
    },
  );
  const setup = await manage({ action: "connect" });
  assert.deepEqual(
    (await manage({ action: "connect" })).services,
    setup.services,
  );
  const sender = "service-1",
    dest = "service-2";
  const issue = async (serviceId: string) =>
    (await manage({ action: "issue", serviceId })).issued;
  const key = await issue(sender);
  const client = new Webhook({
    baseURL,
    apiKey: key.apiKey,
    allowLocalHttp: true,
    maxRetries: 0,
  });
  const route = {
    action: "subscribe",
    producerServiceId: sender,
    serviceId: dest,
    name: "payment.success",
  };
  await manage(route, 409);
  const services = express();
  const records: string[] = [];
  let reject = true;
  services.use("/orders", (req, res, next) => {
    if (reject && req.headers["x-hookbridge-signature"])
      return res.sendStatus(400);
    next();
  });
  for (const [index, path] of ["/pay", "/orders", "/mail"].entries()) {
    const serviceId = "service-" + (index + 1);
    const staged = await manage({ action: "stage", serviceId });
    const secret = staged.issued.secret;
    assert.ok(!JSON.stringify(await manage()).includes(secret));
    services.post(
      path,
      ...receiver({
        destinationId: setup.services[index].destinationId,
        secret,
        processOnce: async ({ payload }) => {
          records.push(path + " " + payload.event);
        },
      }),
    );
    const checking = await manage({ action: "verify", serviceId });
    assert.equal(checking.services[index].status, "verifying");
  }
  const send = await tlsReceiver(t, dir, services);
  const runner = worker(store, vault(), { send });
  for (let n = 0; n < 3; n++) assert.equal(await runner.verify(), true);
  assert.equal((await manage(route)).routes.length, 1);
  assert.equal((await manage(route)).routes.length, 1);
  await manage({ ...route, serviceId: "service-3" });
  await manage({
    ...route,
    name: "order.created",
    producerServiceId: dest,
    serviceId: sender,
  });
  const second = await issue(dest);
  const order = new Webhook({
    baseURL,
    apiKey: second.apiKey,
    allowLocalHttp: true,
    maxRetries: 0,
  });
  await assert.rejects(order.publish("payment.success", {}), { status: 403 });
  const publish = () =>
    client.publish(
      "payment.success",
      { orderId: 42 },
      { idempotencyKey: "pay-42" },
    );
  assert.deepEqual(await publish(), await publish());
  assert.equal(await runner.deliver(), true);
  assert.equal(await runner.deliver(), true);
  const first = await manage();
  assert.ok(!JSON.stringify(first).includes(key.apiKey));
  assert.equal(first.recent.length, 2);
  assert.deepEqual(first.recent.map((r) => r.status).sort(), [
    "dead_letter",
    "delivered",
  ]);
  const overview = async () =>
    (await call("admin", 200, undefined, operator)).json();
  const failure = (await overview()).failures[0];
  const replay = {
    project: failure.project,
    deliveryId: failure.deliveryId,
    key: randomUUID(),
    reason: "Receiver fixed",
  };
  const retry = async () =>
    (await call("admin/replay", 202, replay, operator)).json();
  assert.deepEqual(await retry(), await retry());
  reject = false;
  assert.equal(await runner.deliver(), true);
  assert.equal((await overview()).failures.length, 0);
  await order.publish("order.created", { orderId: 42 });
  assert.equal(await runner.deliver(), true);
  assert.deepEqual(records, [
    "/mail payment.success",
    "/orders payment.success",
    "/pay order.created",
  ]);
  assert.equal((await manage()).recent[0].httpStatus, 204);
  await manage({
    action: "unsubscribe",
    subscriptionId: first.routes.find((r) => r.name === "payment.success")
      .subscriptionId,
  });
  await manage({ action: "revoke", serviceId: sender, keyId: key.keyId });
  await assert.rejects(publish(), { status: 401 });
  await order.publish("order.created", { orderId: 43 });
  const inFlight = await runner.claim();
  assert.ok(inFlight);
  await order.publish("order.created", { orderId: 44 });
  await call("projects/" + projectId, 204, undefined, cookie, "DELETE");
  assert.equal(await runner.finish(inFlight, { status: 503 }), true);
  assert.equal(
    (await store.one("SELECT count(*) n FROM deliveries WHERE status='cancelled'")).n,
    2,
  );
  assert.equal((await overview()).projects, 0);
  await call("admin/replay", 404, { ...replay, key: randomUUID() }, operator);
  await assert.rejects(order.publish("order.created", {}), { status: 401 });
  assert.equal(await runner.deliver(), false);
  await call(path, 404, undefined, cookie);
}
