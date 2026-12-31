import { createServer } from 'node:http';
import { once } from 'node:events';
import { Webhook, WebhookAdmin } from '../../hookbridge.mjs';

export function reply(res, status, json, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(json));
}

export const receipt = { eventId: 'E1', status: 'accepted' };

export async function mockServer(t, respond, options = {}) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    const call = {
      url: req.url, method: req.method, headers: req.headers, body,
      json: body ? JSON.parse(body) : undefined, time: performance.now(),
    };
    requests.push(call);
    respond(res, call, requests.length);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  const config = {
    baseURL: `http://127.0.0.1:${server.address().port}`, apiKey: 'producer',
    allowLocalHttp: true, ...options,
  };
  return {
    requests, config, client: new Webhook(config),
    admin: new WebhookAdmin({ ...config, projectId: 'P1', apiKey: 'management' }),
  };
}
