import { flow } from "./messaging.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import express from "express";
import { installVerification } from "../../frontend/src/examples/verification.mjs";

test("verification connections require public addresses", async () => {
  const { publicAddress } =
    await import("../src/services/domainVerification.js");
  for (const address of [
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "192.168.1.1",
    "100.64.0.1",
    "::1",
    "::ffff:127.0.0.1",
    "fc00::1",
    "2001:db8::1",
    "fe80::1",
  ])
    assert.equal(publicAddress(address), false, address);
  assert.equal(publicAddress("1.1.1.1"), true);
  assert.equal(publicAddress("2606:4700:4700::1111"), true);
});

test("authentication lifecycle in a temporary table", async (t) => {
  const { default: pg } = await import("pg");
  const searchPath = "hb_auth_" + randomUUID().replaceAll("-", "");
  const previousOptions = process.env.PGOPTIONS;
  const previousKey = process.env.HB_MASTER_KEY;
  process.env.PGOPTIONS = `-c search_path=${searchPath}`;
  process.env.HB_MASTER_KEY = randomBytes(32).toString("hex");
  const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  await admin.query(`CREATE SCHEMA "${searchPath}"`);
  const { db } = await import("../src/config/database.js");
  const { app } = await import("../src/app.js");
  const client = await db.connect();
  await client.query(`SET search_path TO "${searchPath}"`);
  t.after(async () => {
    client.release(true);
    await db.end();
    await admin.query(`DROP SCHEMA "${searchPath}" CASCADE`);
    await admin.end();
    if (previousOptions === undefined) delete process.env.PGOPTIONS;
    else process.env.PGOPTIONS = previousOptions;
    if (previousKey === undefined) delete process.env.HB_MASTER_KEY;
    else process.env.HB_MASTER_KEY = previousKey;
  });
  for (const migration of [
    "001_initial_schema",
    "002_login_activity",
    "003_projects",
    "004_domain_verification",
    "005_engine",
    "006_service_targets",
  ]) {
    const sql = await readFile(
      new URL(`../src/db/migrations/${migration}.sql`, import.meta.url),
      "utf8",
    );
    await client.query(sql.replaceAll("CREATE TABLE", "CREATE TEMP TABLE"));
  }
  t.mock.method(db, "query", client.query.bind(client));
  // PATCH uses its own transaction. Keep that transaction in the temporary schema.
  t.mock.method(db, "connect", async () => ({
    query: client.query.bind(client),
    release() {},
  }));
  const log = t.mock.method(console, "info", () => {});
  async function activity() {
    const { rows } = await client.query(
      "SELECT login_count::int, last_login_at FROM relay_users",
    );
    return rows[0];
  }
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
  });
  const data = {
    name: randomUUID(),
    email: randomUUID() + "@example.invalid",
    password: randomUUID(),
  };
  async function call(
    path: string,
    status: number,
    body?: object,
    cookie = "",
    method = body ? "POST" : "GET",
  ) {
    const response = await fetch(
      "http://127.0.0.1:" +
        (server.address() as AddressInfo).port +
        "/webhook/" +
        path,
      {
        method,
        headers: { cookie, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    assert.equal(response.status, status);
    return response;
  }
  await call("home", 401);
  await call("register", 400, {});
  const registration = await call("register", 201, data);
  assert.match(registration.headers.get("set-cookie")!, /HttpOnly/);
  await call(
    "home",
    200,
    undefined,
    registration.headers.get("set-cookie")!.split(";")[0],
  );
  await call("register", 409, data);
  await call("login", 401, { ...data, password: randomUUID() });
  assert.deepEqual(await activity(), { login_count: 0, last_login_at: null });
  const login = await call("login", 200, data);
  await t.test(
    "registration and login sessions expire after seven days",
    async (t) => {
      const { verify } = await import("../src/services/auth.service.js");
      for (const response of [registration, login]) {
        const header = response.headers.get("set-cookie")!;
        assert.match(header, /Max-Age=604800;/);
        const token = header.split(";")[0].slice("relay=".length);
        const { iat, exp } = JSON.parse(
          Buffer.from(token.split(".")[1], "base64url").toString(),
        );
        assert.equal(exp - iat, 604800);
        const clock = t.mock.method(Date, "now", () => (exp - 1) * 1000);
        assert.ok(verify(token));
        clock.mock.mockImplementation(() => exp * 1000);
        assert.equal(verify(token), null);
        clock.mock.restore();
      }
    },
  );
  const first = await activity();
  assert.equal(first.login_count, 1);
  assert.ok(first.last_login_at instanceof Date);
  await call("login", 200, data);
  assert.equal((await activity()).login_count, 2);
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const { id, ...profile } = await (
    await call("home", 200, undefined, cookie)
  ).json();
  assert.ok(id);
  const messages = log.mock.calls.map((call) => call.arguments[0]).join("\n");
  assert.ok(messages.includes("register succeeded HTTP 201 user_id=" + id));
  assert.ok(messages.includes("login succeeded HTTP 200 user_id=" + id));
  assert.ok(messages.includes("login failed HTTP 401"));
  for (const secret of [
    data.name,
    data.password,
    data.email,
    cookie.split("=")[1],
  ]) {
    assert.ok(!messages.includes(secret));
  }
  assert.deepEqual(profile, { name: data.name, email: data.email });
  await t.test(
    "project creation, key disclosure and account isolation",
    async () => {
      const project = {
        organizationName: "Sample Org",
        domain: "example.org",
        endpoints: [
          "https://api.example.org/orders",
          "http://localhost:8000/test",
        ],
      };
      await call("projects", 401);
      await call("projects", 401, project);
      for (const invalid of [
        { organizationName: " " },
        { domain: "example.org/path" },
        { endpoints: [] },
        { endpoints: ["file:///etc"] },
        { endpoints: ["https://user:password@example.org"] },
        { endpoints: ["https://example.org", "https://EXAMPLE.org/"] },
      ]) {
        await call("projects", 400, { ...project, ...invalid }, cookie);
      }
      const response = await call(
        "projects",
        201,
        {
          ...project,
          domain: "https://Example.org/",
        },
        cookie,
      );
      assert.equal(response.headers.get("cache-control"), "no-store");
      const { secretKey, id: projectId, ...details } = await response.json();
      const initial = {
        ...project,
        checkedAt: null,
        verificationError: null,
        verificationUrl: "https://example.org/.well-known/webhook-verification",
      };
      assert.match(secretKey, /^whsec_[A-Za-z0-9_-]{43}$/);
      assert.deepEqual(details, initial);
      const { rows } = await client.query(
        "SELECT owner_id, secret_hash FROM relay_projects",
      );
      assert.deepEqual(rows, [
        {
          owner_id: id,
          secret_hash: createHash("sha256").update(secretKey).digest("hex"),
        },
      ]);
      const saved = await call("projects", 200, undefined, cookie);
      assert.deepEqual(await saved.json(), [{ id: projectId, ...initial }]);
      const other = await call("register", 201, {
        ...data,
        email: randomUUID() + "@example.org",
      });
      const secondCookie = other.headers.get("set-cookie")!.split(";")[0];
      assert.deepEqual(
        await (await call("projects", 200, undefined, secondCookie)).json(),
        [],
      );
      const second = await call("projects", 201, project, secondCookie);
      assert.notEqual((await second.json()).secretKey, secretKey);
      const path = "projects/" + projectId;
      await call(path + "/verify", 401, {});
      await call(path + "/verify", 404, {}, secondCookie);
      await call(path, 401, undefined, "", "DELETE");
      await call(path, 404, undefined, secondCookie, "DELETE");
      await call(path, 204, undefined, cookie, "DELETE");
      await call(path, 404, undefined, cookie, "DELETE");
      await call(path + "/verify", 404, {}, cookie);
      assert.equal(
        (
          await client.query(
            "SELECT * FROM relay_endpoints WHERE project_id = $1",
            [projectId],
          )
        ).rowCount,
        0,
      );
      assert.equal(
        (await (await call("projects", 200, undefined, secondCookie)).json())
          .length,
        1,
      );
    },
  );
  await t.test(
    "domain verification uses a fresh challenge and the installed key",
    async (t) => {
      const { env } = await import("../src/config/env.js");
      const receiver = express();
      const originalPort = env.LOCAL_VERIFICATION_PORT;
      const originalMode = env.NODE_ENV;
      const originalKey = process.env.WEBHOOK_SECRET;
      const listener = receiver.listen(0, "127.0.0.1");
      await once(listener, "listening");
      t.after(() => {
        listener.close();
        env.LOCAL_VERIFICATION_PORT = originalPort;
        env.NODE_ENV = originalMode;
        if (originalKey === undefined) delete process.env.WEBHOOK_SECRET;
        else process.env.WEBHOOK_SECRET = originalKey;
      });
      env.NODE_ENV = "test";
      env.LOCAL_VERIFICATION_PORT = (listener.address() as AddressInfo).port;
      const local = await (
        await call(
          "projects",
          201,
          {
            organizationName: "Demo",
            domain: "localhost",
            endpoints: [
              "https://hooks.example/pay",
              "https://hooks.example/orders",
              "https://hooks.example/mail",
            ],
          },
          cookie,
        )
      ).json();
      let replay = false;
      let redirect = false;
      let previousProof = "";
      const requests: Record<string, string>[] = [];
      receiver.use(express.json(), (req, res, next) => {
        requests.push(req.body);
        if (redirect)
          return res.redirect(307, "/.well-known/webhook-verification");
        if (replay) return res.json({ proof: previousProof });
        const json = res.json.bind(res);
        res.json = (data) => {
          previousProof = data.proof;
          return json(data);
        };
        next();
      });
      installVerification(receiver, "localhost", local.id);
      async function check() {
        return (
          await call("projects/" + local.id + "/verify", 200, {}, cookie)
        ).json();
      }
      await call(
        "projects/" + local.id + "/messaging",
        409,
        { action: "connect" },
        cookie,
      );
      process.env.WEBHOOK_SECRET = "incorrect";
      assert.match((await check()).verificationError, /did not match/);
      process.env.WEBHOOK_SECRET = local.secretKey;
      const verified = await check();
      assert.ok(verified.checkedAt);
      assert.equal(verified.verificationError, null);
      const [saved] = await (
        await call("projects", 200, undefined, cookie)
      ).json();
      assert.equal(saved.checkedAt, verified.checkedAt);
      assert.equal(saved.verificationError, null);
      replay = true;
      assert.match((await check()).verificationError, /did not match/);
      assert.notEqual(requests[1].challenge, requests[2].challenge);
      assert.deepEqual(Object.keys(requests[0]).sort(), [
        "challenge",
        "domain",
        "projectId",
      ]);
      assert.ok(!JSON.stringify(requests).includes(local.secretKey));
      const [afterFailure] = await (
        await call("projects", 200, undefined, cookie)
      ).json();
      assert.match(afterFailure.verificationError, /did not match/);
      redirect = true;
      assert.match((await check()).verificationError, /No successful response/);
      assert.equal(requests.length, 4);
      env.NODE_ENV = "production";
      assert.match((await check()).verificationError, /public HTTPS/);
      assert.equal(requests.length, 4);
      replay = false;
      redirect = false;
      env.NODE_ENV = "test";
      assert.equal((await check()).verificationError, null);
      await t.test(
        "dashboard to SDK to three HTTPS services, admin replay, revocation and retirement",
        async (t) =>
          flow(
            t,
            call,
            cookie,
            local.id,
            "http://127.0.0.1:" + (server.address() as AddressInfo).port,
          ),
      );
    },
  );
  await call("home", 401, undefined, cookie + "x");
  await call("logout", 204, {}, cookie);
  await call("home", 401, undefined, cookie);
  await call("projects", 401, {}, cookie);
});
