# Standalone API gateway

One Express process routes HTTP requests to independently running services. It covers the basic reverse proxy and path routing roles of Nginx. It has no business logic, database access, service registry, or deployment dependencies.

```text
Frontend or API client
          |
  127.0.0.1:3000   GET /api-gateway/health
          |
          +-- /api/v1/orders, /api/v1/customers  --> Order Service    localhost:4001
          +-- /api/v1/invoices                --> Invoice Service  localhost:4002
```

The gateway also accepts the original unversioned routes and forwards them unchanged. Use the versioned URLs above for services that require /api/v1.

## Run locally

Use npm and Node.js 24 LTS. The proxy dependency supports Node 22.15+ on the 22.x line, 24.x, and 26+. From the parent directory, run the following commands.

```sh
cd api-gateway
npm install
npm start
```

The gateway works with built-in defaults when `.env` is absent. For a fresh checkout, use `cp .env.example .env` to create a local configuration. Existing process variables take precedence. Restart the process after changing configuration.

- `npm run dev` starts Node in watch mode.
- `npm test` runs the Node test suite against temporary loopback servers. It also starts isolated gateway processes to exercise shutdown. The real services can stay offline.
- `npm ci` installs the versions pinned in the lockfile for a clean checkout.

```sh
curl -i http://localhost:3000/api-gateway/health
curl -i 'http://localhost:3000/api/v1/orders/101?include=items'
curl -i http://localhost:3000/api/v1/customers
curl -i http://localhost:3000/api/v1/invoices
curl -i -H 'Origin: http://localhost:5173' http://localhost:3000/api/v1/orders
```

Health returns 200 with service name, uptime in seconds and a timestamp. With the example services offline, their routes return 502.

## Connect applications

Set the frontend's API base URL to `http://localhost:3000`. Keep the complete API path and use the browser's actual origin in `ALLOWED_ORIGINS`. For example, `http://127.0.0.1:5173` and `http://localhost:5173` are distinct origins.

```js
const api = 'http://localhost:3000';
const response = await fetch(api + '/api/v1/orders/101?include=items');
console.log(response.status, response.headers.get('X-Request-ID'));
```

Send application authorization as usual. For cookie-based APIs, set `credentials: 'include'` and check cookie domains, SameSite and Secure settings. The gateway passes cookies and redirect locations through unchanged. Browser CORS rules govern access to responses. Authentication, authorization, CSRF protection and payload validation remain the services' responsibility.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Listen address. Set `0.0.0.0` only for intentional network access. |
| `PORT` | `3000` | Listen port from 1 to 65535 |
| `NODE_ENV` | `development` | Express environment |
| `ORDER_SERVICE_URL` | `http://localhost:4001` | Orders and customers origin |
| `INVOICE_SERVICE_URL` | `http://localhost:4002` | Invoices origin |
| `ALLOWED_ORIGINS` | `http://localhost:5173` | Comma-separated exact frontend origins |
| `REQUEST_TIMEOUT_MS` | `10000` | Total time from proxy dispatch through response streaming |
| `MAX_REQUEST_BODY_BYTES` | `1048576` | Maximum encoded body bytes per request, excluding HTTP framing |
| `RATE_LIMIT_WINDOW_MS` | `60000` | In-memory counter window |
| `RATE_LIMIT_MAX_REQUESTS` | `100` | Requests per peer IP per window |
| `SHUTDOWN_TIMEOUT_MS` | `10000` | Grace period on SIGINT or SIGTERM |
| `LOG_LEVEL` | `info` | Pino threshold from trace through fatal, or silent |

Use positive decimal integers for limits and durations. Timers fit in a signed 32-bit millisecond interval. URLs must be bare HTTP or HTTPS origins without credentials, path prefixes, queries or fragments. Private and loopback services are supported. In containers, `localhost` refers to the gateway container. Configure reachable service hostnames there.

### Add a service

Add an entry to `SERVICES` in `gateway.js`, set the corresponding environment variable and restart. For example, add the following object to the array and set `CATALOG_SERVICE_URL=http://localhost:4003` in `.env`.

```js
{
  name: 'catalog-service', env: 'CATALOG_SERVICE_URL',
  prefixes: ['/api/v1/products', '/api/v1/categories'],
}
```

Prefixes are case-sensitive, start with a slash and have no trailing slash. The longest complete segment match wins. Duplicate prefixes and the `/api-gateway/health` namespace are rejected. For example, `/api/v1/orders/101?a=1` reaches `http://localhost:4001/api/v1/orders/101?a=1`. The path `/api/v1/orders-invalid` returns 404. Use the upstream's exact public prefix, including any version. The dashboard routes /api/v1/order-summary and /api/v1/invoice-summary each forward to /api/v1/summary on their respective service. The invoice service also handles /api/v1/settings.

## Request flow and security

1. Node parses HTTP with a 16 KiB header limit, 10-second header timeout, 30-second request receipt timeout and 5-second idle keep-alive timeout. Express assigns a fresh UUID, returns `X-Request-ID` and applies Helmet.
2. The gateway checks the request target, strips untrusted forwarding metadata and applies CORS. Explicit origins can use credentials and read `X-Request-ID`. Unknown origins receive 403. Requests without an Origin header are accepted.
3. The per-IP limiter emits `RateLimit` and `RateLimit-Policy`. The gateway checks Content-Length and counts streamed bytes, including chunked uploads. Health and preflights also pass through limits.
4. Health stays local. An allowed browser preflight on a known route receives 204. Other OPTIONS requests, GET, HEAD, POST, PUT, PATCH and DELETE use the configured service.
5. The proxy changes Host to the selected destination and passes the generated ID, application headers and body. Express trust proxy is off. The gateway derives `X-Forwarded-For`, `-Proto` and `-Port` from the direct socket. It omits forwarded host. Only deploy behind another proxy after defining a trusted peer policy.
6. The upstream status and body stream back directly, including errors, PDFs and binary data. Both hops remove connection-specific headers. The gateway owns CORS, request IDs, rate limits and security headers. TLS certificate verification stays enabled. Redirects pass through and requests are never retried.
7. One structured completion log records the ID, method, masked route, service, status, total duration, time to upstream headers when available and any failure or disconnect. Raw queries, nested path values, credentials, headers and bodies are excluded.

## Errors and operating limits

For example, an unavailable service produces HTTP 502 with this JSON structure.

```json
{"error":{"code":"UPSTREAM_UNAVAILABLE","message":"The requested service is unavailable.","requestId":"b5ea207b-27b2-4153-981b-5597cd47b28b"}}
```

| Status | Gateway condition |
| --- | --- |
| 400 / 403 / 404 | Invalid request, disallowed origin or unknown route |
| 413 / 429 | Body limit or per-IP rate limit exceeded |
| 500 | Unexpected gateway failure |
| 502 | Connection, DNS, TLS or upstream protocol failure |
| 504 | Upstream deadline or socket timeout |

Node may reject malformed HTTP before Express can assign an ID or return JSON. HEAD responses omit bodies. After response headers are sent, a failure closes the stream to avoid writing a second response.

- The upstream deadline includes connection setup, upload and download. It keeps running while data flows. Long streams need an appropriately sized timeout. Native inbound limits apply separately.
- Oversized uploads are aborted, with 413 when possible. A streaming service may already have received partial data. A client disconnect also cancels upstream work.
- Rate counters reset on restart. Each process maintains its own counters. Clients behind a shared proxy may share one limit.
- SIGINT and SIGTERM stop new connections, allow in-flight work to finish and close remaining connections at the deadline. Fatal errors stop the process.
- This development gateway serves plain HTTP to clients. TLS termination, caching, load balancing, failover, WebSockets and public deployment are outside its scope.

## Files and dependencies

```text
api-gateway/
├── gateway.js             # Application, configuration, proxy and HTTP lifecycle
├── package.json           # npm scripts and dependencies
├── package-lock.json      # Resolved versions
├── .env                   # Local values, ignored by Git
├── .env.example           # Example values
├── .gitignore
├── README.md
└── tests/gateway.test.js  # Node integration tests
```

Plain JavaScript uses Express for middleware, http-proxy-middleware for streaming, dotenv for local settings, cors for browser policy, Helmet for security headers, express-rate-limit for IP counters, Pino for JSON logs and pino-http for request-scoped logging. Import `createApp()` from `./gateway` for tests without opening a listener. `createServer(app)` applies the native HTTP limits.
