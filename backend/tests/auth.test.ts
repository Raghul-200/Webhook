import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { once } from "node:events";

test("authentication lifecycle in a temporary table", async (t) => {
  const { db } = await import("../src/config/database.js");
  const { app } = await import("../src/app.js");
  const client = await db.connect();
  t.after(async () => {
    client.release(true);
    await db.end();
  });
  await client.query(
    "CREATE TEMP TABLE relay_users (LIKE public.relay_users INCLUDING ALL)",
  );
  t.mock.method(db, "query", client.query.bind(client));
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
  ) {
    const response = await fetch(
      "http://127.0.0.1:" +
        (server.address() as AddressInfo).port +
        "/webhook/" +
        path,
      {
        method: body ? "POST" : "GET",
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
  await call("home", 401, undefined, cookie + "x");
  await call("logout", 204, {}, cookie);
  await call("home", 401, undefined, cookie);
});
