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
        "/api/v1/auth/" +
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
  await call("me", 401);
  await call("register", 400, {});
  const registration = await call("register", 201, data);
  assert.match(registration.headers.get("set-cookie")!, /HttpOnly/);
  await call("register", 409, data);
  await call("login", 401, { ...data, password: randomUUID() });
  const login = await call("login", 200, data);
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const { id, ...profile } = await (
    await call("me", 200, undefined, cookie)
  ).json();
  assert.ok(id);
  assert.deepEqual(profile, { name: data.name, email: data.email });
  await call("me", 401, undefined, cookie + "x");
  await call("logout", 204, {}, cookie);
  await call("me", 401, undefined, cookie);
});
