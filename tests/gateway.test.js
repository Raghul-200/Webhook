'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { spawn, spawnSync } = require('node:child_process');
const { createInterface } = require('node:readline');
const { buffer } = require('node:stream/consumers');
const { createApp, createServer, readConfig } = require('../gateway');

const HOST = '127.0.0.1';
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const FRONTEND = 'http://localhost:5173';

async function listen(t, server) {
  server.listen(0, HOST);
  await once(server, 'listening');
  t.after(async () => {
    if (!server.listening) return;
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
  });
  return 'http://' + HOST + ':' + server.address().port;
}

function echo(service) {
  return async (req, res) => {
    const body = await buffer(req);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      service, url: req.url, method: req.method, headers: req.headers, body: body.toString('base64'),
    }));
  };
}

async function setup(t, { orders = echo('orders'), invoices = echo('invoices'), env, services } = {}) {
  const orderServer = http.createServer(orders);
  const invoiceServer = http.createServer(invoices);
  const orderUrl = await listen(t, orderServer);
  const invoiceUrl = await listen(t, invoiceServer);
  const logs = [];
  const firstLog = Promise.withResolvers();
  const logStream = { write(line) {
    logs.push(JSON.parse(line));
    firstLog.resolve(logs[0]);
  } };
  const app = createApp({
    ORDER_SERVICE_URL: orderUrl, INVOICE_SERVICE_URL: invoiceUrl, NODE_ENV: 'test', ...env,
  }, { logStream, services });
  const url = await listen(t, createServer(app));
  return { url, orderUrl, invoiceUrl, invoiceServer, logs, firstLog: firstLog.promise };
}

function open(url, path, method = 'GET', headers = {}) {
  return http.request(url, { path, method, headers, agent: false });
}

async function result(client) {
  const [res] = await once(client, 'response');
  const bytes = await buffer(res);
  return {
    status: res.statusCode, headers: res.headers, bytes,
    json: () => JSON.parse(bytes.toString()),
  };
}

function request(url, path, { method, headers, body } = {}) {
  const client = open(url, path, method, headers);
  const response = result(client);
  client.end(body);
  return response;
}

function checkError(response, status, code) {
  assert.equal(response.status, status);
  const { error } = response.json();
  assert.equal(error.code, code);
  assert.equal(typeof error.message, 'string');
  assert.match(error.requestId, UUID);
  assert.equal(error.requestId, response.headers['x-request-id']);
  assert.deepEqual(Object.keys(error).sort(), ['code', 'message', 'requestId']);
}

test('dashboard summaries use separate services and preserve the query', async t => {
  const { url } = await setup(t);
  for (const kind of ['order', 'invoice']) {
    const response = await request(url, '/api/v1/' + kind + '-summary?a=1&a=2');
    assert.equal(response.json().service, kind + 's');
    assert.equal(response.json().url, '/api/v1/summary?a=1&a=2');
  }
});

test('GET matches the configured service and preserves raw paths and queries', async t => {
  const { url } = await setup(t);
  for (const [path, service] of [
    ['/api/v1/settings', 'invoices'], ['/api/v1/customers', 'orders'], ['/api/v1/orders', 'orders'], ['/api/v1/invoices', 'invoices'],
    ['/api/orders', 'orders'], ['/api/orders/101/lines/?k=1&k=2&x=%2B+%26', 'orders'],
    ['/api/customers/42', 'orders'], ['/api/invoices?order=101', 'invoices'],
    ['/api/invoices/a%2Fb//items', 'invoices'],
  ]) {
    const response = await request(url, path);
    assert.equal(response.status, 200);
    const data = response.json();
    assert.equal(data.method, 'GET');
    assert.equal(data.url, path);
    assert.equal(data.service, service);
  }
});

test('unknown paths, near matches and unregistered preflights return gateway 404', async t => {
  const { url } = await setup(t);
  for (const path of ['/', '/unknown', '/api/orders-invalid', '/api/ordersX', '/API/orders', '/health', '/api-gateway/health/x']) {
    checkError(await request(url, path), 404, 'ROUTE_NOT_FOUND');
  }
  checkError(await request(url, '/no', {
    method: 'OPTIONS', headers: { Origin: FRONTEND, 'Access-Control-Request-Method': 'POST' },
  }), 404, 'ROUTE_NOT_FOUND');
});

test('a more specific prefix wins regardless of declaration order', async t => {
  const { url } = await setup(t, { services: [
    { name: 'orders', env: 'ORDER_SERVICE_URL', prefixes: ['/api'] },
    { name: 'invoices', env: 'INVOICE_SERVICE_URL', prefixes: ['/api/v1/invoices'] },
  ] });
  assert.equal((await request(url, '/api/v1/invoices/1')).json().service, 'invoices');
  assert.equal((await request(url, '/api/v1/invoices-other')).json().service, 'orders');
});

for (const [method, type, body] of [
  ['POST', 'application/json', '{ "item": "café", "quantity": 4 }'],
  ['PATCH', 'application/json', '{"quantity": 3}'],
  ['PUT', 'application/x-www-form-urlencoded', 'item=tea+pot&note=%26'],
  ['DELETE', 'text/plain', 'cancel'],
  ['POST', 'multipart/form-data; boundary=example', Buffer.concat([
    Buffer.from('--example\r\nContent-Disposition: form-data; name="file"; filename="a.bin"\r\n\r\n'),
    Buffer.from([0, 254, 13, 10, 17]), Buffer.from('\r\n--example--\r\n'),
  ])],
]) {
  test(method + ' streams ' + type + ' byte-for-byte', async t => {
    const { url } = await setup(t);
    const response = await request(url, '/api/orders/1', {
      method, headers: { 'content-type': type, 'content-length': Buffer.byteLength(body) }, body,
    });
    assert.equal(response.status, 200);
    const data = response.json();
    assert.equal(data.method, method);
    assert.equal(data.headers['content-type'], type);
    assert.deepEqual(Buffer.from(data.body, 'base64'), Buffer.from(body));
  });
}

test('HEAD preserves metadata and non-preflight OPTIONS goes to the backend', async t => {
  const { url } = await setup(t, {
    invoices(req, res) {
      res.writeHead(200, { 'Content-Length': '4', 'X-Method': req.method });
      res.end('data');
    },
  });
  for (const method of ['HEAD', 'OPTIONS']) {
    const response = await request(url, '/api/invoices', { method });
    assert.equal(response.headers['x-method'], method);
    assert.equal(response.headers['content-length'], '4');
    assert.equal(response.bytes.length, method === 'HEAD' ? 0 : 4);
  }
});

test('preserves upstream 404, response headers, cookies and plain text', async t => {
  const { url } = await setup(t, {
    orders(req, res) {
      res.writeHead(404, {
        'Content-Type': 'text/plain', 'Set-Cookie': ['a=1', 'b=2'], 'WWW-Authenticate': 'Bearer',
        Connection: 'close, X-Private', 'X-Private': 'hop', 'X-Request-ID': 'backend-supplied',
      });
      res.end('Order missing');
    },
  });
  const response = await request(url, '/api/orders/123');
  assert.equal(response.status, 404);
  assert.equal(response.bytes.toString(), 'Order missing');
  assert.equal(response.headers['content-type'], 'text/plain');
  assert.deepEqual(response.headers['set-cookie'], ['a=1', 'b=2']);
  assert.equal(response.headers['www-authenticate'], 'Bearer');
  assert.equal(response.headers['x-private'], undefined);
  assert.match(response.headers['x-request-id'], UUID);
});

test('forwards a PDF as binary with download metadata and partial content status', async t => {
  const bytes = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from([0, 1, 255, 128])]);
  const { url } = await setup(t, {
    invoices(req, res) {
      res.writeHead(206, {
        'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="a.pdf"',
      });
      res.end(bytes);
    },
  });
  const response = await request(url, '/api/invoices/1/pdf');
  assert.equal(response.status, 206);
  assert.equal(response.headers['content-type'], 'application/pdf');
  assert.equal(response.headers['content-disposition'], 'attachment; filename="a.pdf"');
  assert.deepEqual(response.bytes, bytes);
});

test('redirects are passed through without requesting the destination', async t => {
  let calls = 0;
  const { url } = await setup(t, {
    orders(req, res) {
      calls++;
      res.writeHead(307, { Location: '/api/invoices/3' });
      res.end('go');
    },
  });
  const response = await request(url, '/api/orders');
  assert.equal(response.status, 307);
  assert.equal(response.headers.location, '/api/invoices/3');
  assert.equal(calls, 1);
});

test('first response chunk reaches the client before the backend finishes', { timeout: 3000 }, async t => {
  let stream;
  const { url } = await setup(t, {
    orders(req, res) {
      stream = res;
      res.write('first');
    },
  });
  const client = open(url, '/api/orders');
  client.end();
  const [response] = await once(client, 'response');
  const chunks = response[Symbol.asyncIterator]();
  assert.equal((await chunks.next()).value.toString(), 'first');
  stream.end('second');
  assert.equal((await chunks.next()).value.toString(), 'second');
  assert.equal((await chunks.next()).done, true);
});

test('a stopped service returns 502 while gateway health stays independent', async t => {
  const { url, invoiceServer, logs } = await setup(t);
  invoiceServer.close();
  await once(invoiceServer, 'close');
  checkError(await request(url, '/api/invoices'), 502, 'UPSTREAM_UNAVAILABLE');
  assert.equal(logs[0].connectionError, 'ECONNREFUSED');
  const health = await request(url, '/api-gateway/health');
  assert.equal(health.status, 200);
  assert.equal(health.json().status, 'ok');
  assert.equal(health.json().service, 'api-gateway');
  assert.ok(health.json().uptime >= 0);
  assert.ok(Date.parse(health.json().timestamp));
});

test('an upstream reset returns 502 without replaying a POST', async t => {
  let count = 0;
  const { url } = await setup(t, {
    orders(req) {
      count++;
      req.socket.destroy();
    },
  });
  checkError(await request(url, '/api/orders', { method: 'POST', body: 'once' }), 502, 'UPSTREAM_UNAVAILABLE');
  assert.equal(count, 1);
});

test('an upstream protocol failure returns 502', async t => {
  const { url } = await setup(t, { orders: req => req.socket.end('bad status line\r\n\r\n') });
  checkError(await request(url, '/api/orders'), 502, 'UPSTREAM_UNAVAILABLE');
});

test('invalid upstream metadata cannot corrupt the gateway error or stop the server', async t => {
  const { url } = await setup(t, {
    orders(req, res) {
      res.writeHead(200, { 'Content-Encoding': 'gzip', Vary: 'invalid field' });
      res.end('bad headers');
    },
    invoices(req, res) { res.writeHead(700); res.end(); },
  });
  for (const path of ['/api/orders', '/api/invoices']) {
    const response = await request(url, path);
    checkError(response, 502, 'UPSTREAM_UNAVAILABLE');
    assert.equal(response.headers['content-encoding'], undefined);
  }
  assert.equal((await request(url, '/api-gateway/health')).status, 200);
});

test('a midstream upstream reset is recorded and the client sees a truncated response', { timeout: 3000 }, async t => {
  let upstream;
  const { url, firstLog } = await setup(t, {
    orders(req, res) {
      upstream = res;
      res.write('part');
    },
  });
  const client = open(url, '/api/orders');
  client.end();
  const [response] = await once(client, 'response');
  const truncated = assert.rejects(buffer(response), { code: 'ECONNRESET' });
  upstream.destroy();
  await truncated;
  assert.equal(response.complete, false);
  const log = await firstLog;
  assert.equal(log.connectionError, 'ECONNRESET');
  assert.equal(log.clientDisconnected, false);
});

test('deadline before headers returns 504, logs the category and closes the upstream', { timeout: 3000 }, async t => {
  const closed = Promise.withResolvers();
  const { url, logs } = await setup(t, {
    env: { REQUEST_TIMEOUT_MS: 150 },
    orders: (req, res) => res.on('close', closed.resolve),
  });
  checkError(await request(url, '/api/orders'), 504, 'GATEWAY_TIMEOUT');
  await closed.promise;
  assert.equal(logs[0].timeoutCategory, 'upstream_deadline');
  assert.equal(logs.length, 1);
});

test('the deadline stops even a continuously streaming response without a second status', { timeout: 3000 }, async t => {
  const { url, firstLog } = await setup(t, {
    env: { REQUEST_TIMEOUT_MS: 200 },
    orders(req, res) {
      res.write('start');
      const timer = setInterval(() => res.write('x'), 20);
      res.on('close', () => clearInterval(timer));
    },
  });
  const client = open(url, '/api/orders');
  client.end();
  const [response] = await once(client, 'response');
  assert.equal(response.statusCode, 200);
  await assert.rejects(buffer(response), { code: 'ECONNRESET' });
  assert.equal(response.complete, false);
  const log = await firstLog;
  assert.equal(log.statusCode, 200);
  assert.equal(log.errorCode, 'GATEWAY_TIMEOUT');
  assert.equal(log.clientDisconnected, false);
});

test('client disconnect cancels the outbound call and logs once', { timeout: 3000 }, async t => {
  const started = Promise.withResolvers();
  const closed = Promise.withResolvers();
  const { url, logs } = await setup(t, {
    orders(req, res) {
      res.on('close', closed.resolve);
      started.resolve();
    },
  });
  const client = open(url, '/api/orders');
  client.on('error', () => {});
  client.end();
  await started.promise;
  client.destroy();
  await closed.promise;
  assert.equal(logs.length, 1);
  assert.equal(logs[0].clientDisconnected, true);
  assert.equal(logs[0].statusCode, null);
  assert.equal((await request(url, '/api-gateway/health')).status, 200);
});

test('oversized declared length is rejected before opening a backend request', async t => {
  let reached = false;
  const { url } = await setup(t, {
    env: { MAX_REQUEST_BODY_BYTES: 4 },
    orders(req, res) { reached = true; res.end(); },
  });
  const client = open(url, '/api/orders', 'POST', { 'Content-Length': 5 });
  const response = result(client);
  client.flushHeaders();
  checkError(await response, 413, 'PAYLOAD_TOO_LARGE');
  assert.equal(reached, false);
});

test('a chunked DELETE at the exact limit arrives intact', async t => {
  const { url } = await setup(t, { env: { MAX_REQUEST_BODY_BYTES: 4 } });
  const client = open(url, '/api/orders', 'DELETE', { 'Transfer-Encoding': 'chunked' });
  const response = result(client);
  client.write('12');
  client.end('34');
  const data = (await response).json();
  assert.equal(Buffer.from(data.body, 'base64').toString(), '1234');
});

test('chunked overflow aborts an upload after partial delivery and returns 413', { timeout: 3000 }, async t => {
  const first = Promise.withResolvers();
  const closed = Promise.withResolvers();
  let delivered = '';
  const { url, logs } = await setup(t, {
    env: { MAX_REQUEST_BODY_BYTES: 4 },
    orders(req, res) {
      req.on('data', chunk => { delivered += chunk; first.resolve(); });
      res.on('close', closed.resolve);
    },
  });
  const client = open(url, '/api/orders', 'POST');
  const response = result(client);
  client.write('12');
  await first.promise;
  client.end('345');
  checkError(await response, 413, 'PAYLOAD_TOO_LARGE');
  await closed.promise;
  assert.equal(delivered, '12');
  assert.equal(logs.length, 1);
  assert.equal(logs[0].errorCode, 'PAYLOAD_TOO_LARGE');
});

test('client-supplied IPs cannot evade the per-peer rate limit', async t => {
  const { url } = await setup(t, { env: { RATE_LIMIT_MAX_REQUESTS: 2 } });
  for (let i = 1; i <= 3; i++) {
    const response = await request(url, '/api/orders', { headers: { 'X-Forwarded-For': '192.0.2.' + i } });
    assert.match(response.headers.ratelimit, /limit=2/);
    assert.ok(response.headers['ratelimit-policy']);
    if (i < 3) assert.equal(response.status, 200);
    else {
      checkError(response, 429, 'RATE_LIMIT_EXCEEDED');
      assert.ok(Number(response.headers['retry-after']) > 0);
    }
  }
});

test('target selection ignores Host, custom headers, query, and body', async t => {
  const { url, orderUrl, invoiceUrl } = await setup(t);
  const path = '/api/orders?target=' + invoiceUrl;
  const response = await request(url, path, {
    method: 'POST', body: JSON.stringify({ target: invoiceUrl }),
    headers: { Host: new URL(invoiceUrl).host, 'X-Target': invoiceUrl },
  });
  assert.equal(response.json().service, 'orders');
  assert.equal(response.json().url, path);
  assert.equal(response.json().headers.host, new URL(orderUrl).host);
});

test('rejects non-origin targets and malformed or ambiguous paths', async t => {
  const { url, invoiceUrl } = await setup(t);
  for (const path of [invoiceUrl + '/api/orders', '//example.org/api/orders', '/api/orders/%fg',
    '/api/orders/../invoices', '/api/orders/%2e%2E/invoices', '/api/orders/abc#frag']) {
    checkError(await request(url, path), 400, 'INVALID_REQUEST');
  }
});

test('authentication survives, hop-by-hop headers are stripped and peer information is rebuilt', async t => {
  const { url } = await setup(t);
  const response = await request(url, '/api/customers', {
    headers: {
      Authorization: 'Bearer test', Cookie: 'session=xyz', 'X-API-Key': 'sample',
      'X-Forwarded-For': '192.0.2.1', 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'other',
      'X-Forwarded-Port': '8181', 'X-Real-IP': '1.1.1.1', Forwarded: 'for=192.0.2.1',
      'Proxy-Authorization': 'secret', Connection: 'close, x-local', 'X-Local': 'hop',
    },
  });
  const { headers } = response.json();
  assert.equal(headers.authorization, 'Bearer test');
  assert.equal(headers.cookie, 'session=xyz');
  assert.equal(headers['x-api-key'], 'sample');
  assert.equal(headers['x-forwarded-for'], HOST);
  assert.equal(headers['x-forwarded-proto'], 'http');
  assert.equal(headers['x-forwarded-port'], new URL(url).port);
  for (const name of ['forwarded', 'x-forwarded-host', 'x-real-ip', 'proxy-authorization', 'x-local']) {
    assert.equal(headers[name], undefined);
  }
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers['x-powered-by'], undefined);
});

test('multiple allowed origins, exposed request ID, merged Vary and no backend CORS leakage', async t => {
  const other = 'https://frontend.example';
  const { url } = await setup(t, {
    env: { ALLOWED_ORIGINS: FRONTEND + ', ' + other },
    orders(req, res) {
      res.writeHead(200, {
        'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'X-Private',
        'Access-Control-Allow-Credentials': 'false', Vary: 'Accept-Encoding',
      });
      res.end('ok');
    },
  });
  for (const origin of [FRONTEND, other, undefined]) {
    const { headers, status } = await request(url, '/api/orders', { headers: origin ? { origin } : {} });
    assert.equal(status, 200);
    assert.equal(headers['access-control-allow-origin'], origin);
    assert.equal(headers['access-control-allow-credentials'], origin && 'true');
    assert.equal(headers['access-control-expose-headers'], origin && 'X-Request-ID');
    assert.match(headers.vary, /Origin/);
    assert.match(headers.vary, /Accept-Encoding/);
  }
});

test('unlisted origins are rejected before contacting the service', async t => {
  let calls = 0;
  const { url } = await setup(t, { orders(req, res) { calls++; res.end(); } });
  const response = await request(url, '/api/orders', { headers: { Origin: FRONTEND + '.example' } });
  checkError(response, 403, 'ORIGIN_NOT_ALLOWED');
  assert.equal(response.headers['access-control-allow-origin'], undefined);
  assert.equal(calls, 0);
});

test('preflights are handled locally with allowed methods and requested headers', async t => {
  const { url, invoiceServer } = await setup(t);
  invoiceServer.close();
  await once(invoiceServer, 'close');
  const response = await request(url, '/api/invoices', {
    method: 'OPTIONS', headers: {
      Origin: FRONTEND, 'Access-Control-Request-Method': 'PATCH',
      'Access-Control-Request-Headers': 'Authorization, Content-Type, X-API-Key',
    },
  });
  assert.equal(response.status, 204);
  assert.equal(response.headers['access-control-allow-origin'], FRONTEND);
  assert.match(response.headers['access-control-allow-methods'], /PATCH/);
  assert.match(response.headers['access-control-allow-headers'], /Authorization, Content-Type, X-API-Key/i);
  assert.ok(response.headers.ratelimit);
  assert.match(response.headers['x-request-id'], UUID);
});

test('fresh request IDs join backend, response and sanitized completion logs', async t => {
  const { url, logs } = await setup(t);
  for (let i = 0; i < 2; i++) {
    const response = await request(url, '/api/orders/secret-path?token=secret-query', {
      method: 'POST', body: 'secret-body', headers: {
        'X-Request-ID': 'secret-id', Cookie: 'secret-cookie', Authorization: 'Bearer secret-token',
        'X-API-Key': 'secret-key',
      },
    });
    const id = response.headers['x-request-id'];
    assert.match(id, UUID);
    assert.equal(response.json().headers['x-request-id'], id);
    assert.equal(logs[i].requestId, id);
    assert.equal(logs[i].path, '/api/orders/*');
    assert.equal(logs[i].method, 'POST');
    assert.equal(logs[i].upstream, 'order-service');
    assert.equal(logs[i].statusCode, 200);
    assert.ok(logs[i].durationMs >= 0);
    assert.ok(logs[i].upstreamResponseMs >= 0);
  }
  assert.equal(logs.length, 2);
  assert.notEqual(logs[0].requestId, logs[1].requestId);
  assert.doesNotMatch(JSON.stringify(logs), /secret-|authorization|cookie|x-api-key/i);
});

test('invalid configuration is rejected, including credentials, duplicate and health prefixes', () => {
  for (const [key, values] of Object.entries({
    PORT: ['0', '65536', '-1', '4.2', '80abc', ''],
    HOST: ['bad host', 'http://localhost', ''],
    ORDER_SERVICE_URL: ['ftp://host', 'not a URL', 'http:/a', 'http://user:pass@host',
      'http://host:99999', 'http://host:0', 'http://host/path', 'https://host?key=value'],
    INVOICE_SERVICE_URL: ['file:///home', 'https://', 'http://a#fragment'],
    ALLOWED_ORIGINS: ['*', 'null', 'http://a,*'],
    REQUEST_TIMEOUT_MS: ['0', '-2', '2.3', '2147483648'],
    SHUTDOWN_TIMEOUT_MS: ['NaN'], MAX_REQUEST_BODY_BYTES: ['1e6', '0', '9007199254740992'],
    RATE_LIMIT_MAX_REQUESTS: ['-10'], RATE_LIMIT_WINDOW_MS: ['0'], LOG_LEVEL: ['verbose'],
  })) {
    for (const value of values) {
      assert.throws(() => createApp({ [key]: value }), { configKey: key });
    }
  }
  for (const prefixes of [['/api/a', '/api/a'], ['/api-gateway/health'], ['/api-gateway/health/check'], ['/api/a/']]) {
    assert.throws(() => readConfig({}, [{ env: 'URL', defaultUrl: 'http://localhost', prefixes }]),
      /route prefix/);
  }
  const config = readConfig({ ORDER_SERVICE_URL: 'https://example.org/' });
  assert.equal(config.host, HOST);
  assert.equal(config.port, 3000);
  assert.equal(config.routes.find(r => r.prefix === '/api/orders').target, 'https://example.org');
});

test('the CLI exits nonzero on invalid settings without printing confidential values', () => {
  const child = spawnSync(process.execPath, [require.resolve('../gateway')], {
    env: { ORDER_SERVICE_URL: 'https://user:confidential@localhost' },
    encoding: 'utf8', timeout: 5000,
  });
  assert.equal(child.status, 1);
  assert.match(child.stdout, /ORDER_SERVICE_URL/);
  assert.doesNotMatch(child.stdout + child.stderr, /confidential/);
});

// Reserve an ephemeral port briefly, then exercise the real signal handlers in an isolated process.
async function startChild(t, orderUrl, shutdownMs) {
  const reservation = http.createServer();
  const url = await listen(t, reservation);
  reservation.close();
  await once(reservation, 'close');
  const child = spawn(process.execPath, [require.resolve('../gateway')], {
    env: {
      PORT: new URL(url).port, HOST, NODE_ENV: 'test', LOG_LEVEL: 'info',
      ORDER_SERVICE_URL: orderUrl, INVOICE_SERVICE_URL: orderUrl,
      SHUTDOWN_TIMEOUT_MS: String(shutdownMs), REQUEST_TIMEOUT_MS: '10000',
    },
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL');
    await exited;
  });
  const ready = Promise.withResolvers();
  const stopping = Promise.withResolvers();
  const logs = [];
  createInterface({ input: child.stdout }).on('line', line => {
    const log = JSON.parse(line);
    logs.push(log);
    if (log.msg === 'Gateway listening') ready.resolve();
    if (log.msg === 'Gateway shutting down') stopping.resolve();
  });
  await ready.promise;
  return { url, child, exited, stopping: stopping.promise, logs };
}

test('SIGTERM stops new connections and lets the active response finish', { timeout: 5000 }, async t => {
  const started = Promise.withResolvers();
  const upstream = await listen(t, http.createServer((req, res) => started.resolve(res)));
  const { url, child, stopping, exited, logs } = await startChild(t, upstream, 2000);
  const pending = request(url, '/api/orders');
  const response = await started.promise;
  child.kill('SIGTERM');
  await stopping;
  await assert.rejects(request(url, '/api-gateway/health'), { code: 'ECONNREFUSED' });
  response.end('completed');
  assert.equal((await pending).bytes.toString(), 'completed');
  assert.deepEqual(await exited, [0, null]);
  assert.ok(logs.some(log => log.msg === 'Gateway stopped'));
});

test('SIGINT forces a hung connection closed at the shutdown deadline', { timeout: 5000 }, async t => {
  const started = Promise.withResolvers();
  const closed = Promise.withResolvers();
  const upstream = await listen(t, http.createServer((req, res) => {
    res.on('close', closed.resolve);
    started.resolve();
  }));
  const { url, child, exited, logs } = await startChild(t, upstream, 120);
  const failed = assert.rejects(request(url, '/api/orders'), { code: 'ECONNRESET' });
  await started.promise;
  child.kill('SIGINT');
  await failed;
  await closed.promise;
  assert.deepEqual(await exited, [0, null]);
  assert.ok(logs.some(log => log.msg.includes('Shutdown deadline reached')));
});
