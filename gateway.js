'use strict';

// 1. Imports
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const { isIP } = require('node:net');
const path = require('node:path');
const dotenv = require('dotenv');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const { rateLimit } = require('express-rate-limit');
const { createProxyMiddleware, proxyEventsPlugin } = require('http-proxy-middleware');
const pino = require('pino');
const pinoHttp = require('pino-http');

// 2. Environment configuration
function environment() {
  const file = dotenv.config({ path: path.join(__dirname, '.env'), quiet: true, processEnv: {} });
  if (file.error && file.error.code !== 'ENOENT') throw file.error;
  return { ...file.parsed, ...process.env };
}

function readConfig(env, services = SERVICES) {
  const host = env.HOST ?? '127.0.0.1';
  if (!isIP(host) && !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host)) invalid('HOST');

  const logLevel = env.LOG_LEVEL ?? 'info';
  if (!['silent', 'fatal', 'error', 'warn', 'info', 'debug', 'trace'].includes(logLevel)) {
    invalid('LOG_LEVEL');
  }
  const origins = (env.ALLOWED_ORIGINS ?? 'http://localhost:5173').split(',')
    .map(value => origin(value.trim(), 'ALLOWED_ORIGINS'));

  return {
    host, logLevel, origins,
    nodeEnv: env.NODE_ENV ?? 'development',
    port: integer(env, 'PORT', 3000, 65535),
    timeoutMs: integer(env, 'REQUEST_TIMEOUT_MS', 10000),
    maxBodyBytes: integer(env, 'MAX_REQUEST_BODY_BYTES', 1048576, Number.MAX_SAFE_INTEGER),
    windowMs: integer(env, 'RATE_LIMIT_WINDOW_MS', 60000),
    maxRequests: integer(env, 'RATE_LIMIT_MAX_REQUESTS', 100),
    shutdownMs: integer(env, 'SHUTDOWN_TIMEOUT_MS', 10000),
    routes: buildRoutes(env, services),
  };
}

// 3. Validate before listening. Configuration errors identify keys, never their values.
function invalid(key) {
  throw Object.assign(new Error('Invalid configuration for ' + key), { configKey: key });
}

function integer(env, key, fallback, maximum = 2_147_483_647) {
  const raw = env[key] ?? fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1 || value > maximum) {
    invalid(key);
  }
  return value;
}

function origin(value, key) {
  // Only a bare origin is meaningful when the full incoming path must be retained.
  if (!/^https?:\/\/[^\s/?#@\\]+\/?$/i.test(value) || !URL.canParse(value)) invalid(key);
  const url = new URL(value);
  if (!url.hostname || url.port === '0' || url.username || url.password || /:\/?$/.test(value)) {
    invalid(key);
  }
  return url.origin;
}

const HEALTH_PATH = '/api-gateway/health';

// 4. Each entry defines one fixed destination and the public prefixes it owns.
const SERVICES = [
  {
    name: 'order-service', env: 'ORDER_SERVICE_URL', defaultUrl: 'http://localhost:4001',
    prefixes: ['/api/v1/order-summary', '/api/v1/orders', '/api/v1/customers', '/api/orders', '/api/customers'],
  },
  {
    name: 'invoice-service', env: 'INVOICE_SERVICE_URL', defaultUrl: 'http://localhost:4002',
    prefixes: ['/api/v1/invoice-summary', '/api/v1/settings', '/api/v1/invoices', '/api/invoices'],
  },
];

function buildRoutes(env, services) {
  const routes = [];
  const seen = new Set();
  for (const service of services) {
    const target = origin(env[service.env] ?? service.defaultUrl, service.env);
    for (const prefix of service.prefixes) {
      if (!/^(?:\/[\w~-][\w.~-]*)+$/.test(prefix) || prefix === HEALTH_PATH || prefix.startsWith(HEALTH_PATH + '/')) {
        invalid('route prefix');
      }
      if (seen.has(prefix)) invalid('duplicate route prefix');
      seen.add(prefix);
      routes.push({ prefix, target, name: service.name });
    }
  }
  return routes.sort((a, b) => b.prefix.length - a.prefix.length);
}

// 5. Use a request-scoped Pino child and a single allowlisted completion record.
function logOutcome(req, res) {
  const state = req.gateway;
  const disconnected = !res.writableFinished && !state.errorCode;
  const failure = state.timeoutCategory || state.connectionError || res.statusCode >= 500;
  const level = failure ? 'error' : (state.errorCode || disconnected ? 'warn' : 'info');
  req.log[level]({
    method: req.method,
    path: state.logPath,
    upstream: state.route?.name ?? null,
    statusCode: res.headersSent ? res.statusCode : null,
    durationMs: Math.round(performance.now() - state.started),
    upstreamResponseMs: state.upstreamResponseMs,
    errorCode: state.errorCode,
    connectionError: state.connectionError,
    timeoutCategory: state.timeoutCategory,
    clientDisconnected: disconnected,
  }, 'Request completed');
}

// 6. Express application factory. Importing this module never opens a socket.
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

function createApp(env = environment(), { services, logStream } = {}) {
  const config = readConfig(env, services);
  const logger = pino({ level: config.logLevel }, logStream);
  const app = express();
  app.locals.config = config;
  app.locals.logger = logger;
  app.set('env', config.nodeEnv);
  app.set('trust proxy', false);
  app.disable('x-powered-by');
  app.disable('etag');

  // 7. Request identifiers and lifecycle
  app.use(pinoHttp({
    logger, genReqId: () => randomUUID(), autoLogging: false,
    quietReqLogger: true, quietResLogger: true, customAttributeKeys: { reqId: 'requestId' },
    wrapSerializers: false, serializers: { req: () => undefined },
  }));
  app.use((req, res, next) => {
    const state = req.gateway = { started: performance.now(), logPath: '[unmatched]' };
    res.setHeader('X-Request-ID', req.id);
    res.once('close', () => {
      clearTimeout(state.deadline);
      if (!res.writableFinished) abortUpstream(req);
      logOutcome(req, res);
    });
    req.on('error', () => {
      if (!req.socket.destroyed) fail(req, res, 400);
    });
    res.on('error', () => res.destroy());
    next();
  });

  // 8. Security and CORS. Preflights still pass through limits and route checks.
  app.use(helmet());
  app.use(validateRequest);
  app.use(cors({
    origin: (value, done) => done(null, config.origins.includes(value)),
    credentials: true, methods: METHODS, exposedHeaders: ['X-Request-ID'],
    preflightContinue: true,
  }));

  // 9. Rate limiting by the direct socket peer, including health and preflights.
  app.use(rateLimit({
    windowMs: config.windowMs, limit: config.maxRequests, ipv6Subnet: false,
    standardHeaders: 'draft-7', legacyHeaders: false,
    handler: (req, res) => fail(req, res, 429),
  }));

  // 10. Body limits. Do not put a body parser in front of the proxy.
  app.use((req, res, next) => {
    if (Number(req.headers['content-length']) > config.maxBodyBytes) return fail(req, res, 413);
    // Pause before observing data so only pipe() or an explicit local drain starts reading.
    let bytes = 0;
    req.pause();
    req.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > config.maxBodyBytes) fail(req, res, 413);
    });
    next();
  });

  // 11. Process liveness is independent of all backend services.
  app.use((req, res, next) => {
    if (req.gateway.path !== HEALTH_PATH) return next();
    req.gateway.logPath = HEALTH_PATH;
    if (isPreflight(req)) return localReply(req, res, () => res.status(204).end());
    if (!['GET', 'HEAD'].includes(req.method)) return fail(req, res, 404);
    localReply(req, res, () => res.json({
      status: 'ok', service: 'api-gateway', uptime: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    }));
  });

  app.use(routeRequests(config));
  app.use((error, req, res, next) => fail(req, res, 500));
  return app;
}

function validateRequest(req, res, next) {
  const pathname = req.url.split('?', 1)[0];
  const encoding = req.headers['transfer-encoding'];
  if (!METHODS.includes(req.method) || !pathname.startsWith('/') || pathname.startsWith('//')
      || req.url.includes('#') || pathname.includes('\\') || /%(?![a-f\d]{2})/i.test(pathname)
      || /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(pathname)
      || (encoding && encoding.toLowerCase() !== 'chunked')) {
    return fail(req, res, 400);
  }
  req.gateway.path = pathname;
  for (const name of Object.keys(req.headers)) {
    if (name === 'forwarded' || name === 'x-real-ip' || name.startsWith('x-forwarded-')) {
      delete req.headers[name];
    }
  }
  res.vary('Origin');
  if (req.headers.origin !== undefined && !req.app.locals.config.origins.includes(req.headers.origin)) {
    return fail(req, res, 403);
  }
  next();
}

function isPreflight(req) {
  return req.method === 'OPTIONS' && req.headers.origin && req.headers['access-control-request-method'];
}

function localReply(req, res, respond) {
  req.once('end', () => {
    if (!res.writableEnded && !res.destroyed) respond();
  });
  req.resume();
}

// 12. Reverse proxy. Each connection negotiates its own framing.
const HOP_HEADERS = [
  'connection', 'proxy-connection', 'keep-alive', 'proxy-authenticate',
  'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade',
];

function stripHopHeaders(headers) {
  for (const names of [headers.connection, headers['proxy-connection']]) {
    for (const name of (names ?? '').split(',')) delete headers[name.trim().toLowerCase()];
  }
  for (const name of HOP_HEADERS) delete headers[name];
}

function prepareHeaders(req) {
  const headers = req.headers;
  const length = headers['content-length'];
  const chunked = headers['transfer-encoding'];
  stripHopHeaders(headers);
  // Node has already parsed framing and handled Expect: 100-continue.
  delete headers.expect;
  delete headers.proxy;
  if (length !== undefined) headers['content-length'] = length;
  if (chunked) headers['transfer-encoding'] = 'chunked';
  headers['x-request-id'] = req.id;
  headers['x-forwarded-for'] = req.socket.remoteAddress;
  headers['x-forwarded-proto'] = req.socket.encrypted ? 'https' : 'http';
  headers['x-forwarded-port'] = String(req.socket.localPort);
}

function forwardResponse(upstream, req, res) {
  const state = req.gateway;
  if (res.destroyed || res.writableEnded) return upstream.destroy();
  state.response = upstream;
  state.upstreamResponseMs = Math.round(performance.now() - state.forwarded);
  upstream.once('aborted', () => fail(req, res, 502, 'ECONNRESET'));

  if (upstream.statusCode < 200 || upstream.statusCode > 599) {
    return fail(req, res, 502, 'INVALID_UPSTREAM_STATUS');
  }
  stripHopHeaders(upstream.headers);
  // Validate Vary before copying any entity headers onto a possible error response.
  if (upstream.headers.vary !== undefined) {
    try {
      res.vary(upstream.headers.vary);
    } catch {
      return fail(req, res, 502, 'INVALID_UPSTREAM_VARY');
    }
  }
  for (const [name, value] of Object.entries(upstream.headers)) {
    if (!res.hasHeader(name) && !name.startsWith('access-control-') && name !== 'x-powered-by') {
      res.setHeader(name, value);
    }
  }
  res.statusCode = upstream.statusCode;
  res.flushHeaders();
  upstream.pipe(res);
}

function createProxy() {
  return createProxyMiddleware({
    router: req => req.gateway.route.target,
    changeOrigin: true, secure: true, followRedirects: false, xfwd: false,
    agent: false, selfHandleResponse: true,
    // Suppress default error pages and URL logging. Keep only the event hooks.
    ejectPlugins: true, plugins: [proxyEventsPlugin],
    on: {
      proxyReq(outgoing, req, res) {
        req.gateway.request = outgoing;
        if (res.destroyed || res.writableEnded) outgoing.destroy();
      },
      proxyRes: forwardResponse,
      error(error, req, res) {
        if (req.socket.destroyed) return;
        fail(req, res, error.code === 'ETIMEDOUT' ? 504 : 502, error.code);
      },
    },
  });
}

// 13. Match the longest complete prefix.
function routeRequests(config) {
  const proxy = createProxy();
  return (req, res, next) => {
    const state = req.gateway;
    const route = config.routes.find(({ prefix }) =>
      state.path === prefix || state.path.startsWith(prefix + '/'));
    if (!route) return fail(req, res, 404);
    state.route = route;
    state.logPath = state.path === route.prefix ? route.prefix : route.prefix + '/*';
    if (isPreflight(req)) return localReply(req, res, () => res.status(204).end());
    if (res.destroyed) return;

    // Both services expose their dashboard at the same upstream path.
    if (state.path === '/api/v1/order-summary' || state.path === '/api/v1/invoice-summary') {
      req.url = '/api/v1/summary' + req.url.slice(state.path.length);
    }
    prepareHeaders(req);
    state.forwarded = performance.now();
    // A total deadline also covers DNS, connecting, uploads and slow trickle responses.
    state.deadline = setTimeout(() => fail(req, res, 504), config.timeoutMs);
    return proxy(req, res, next);
  };
}

// 14. Gateway errors only. An upstream HTTP error is an ordinary proxied response.
const ERRORS = {
  400: ['INVALID_REQUEST', 'The request is invalid.'],
  403: ['ORIGIN_NOT_ALLOWED', 'The request origin is not allowed.'],
  404: ['ROUTE_NOT_FOUND', 'No matching route.'],
  413: ['PAYLOAD_TOO_LARGE', 'The request body is too large.'],
  429: ['RATE_LIMIT_EXCEEDED', 'Too many requests.'],
  500: ['INTERNAL_ERROR', 'An unexpected gateway error occurred.'],
  502: ['UPSTREAM_UNAVAILABLE', 'The requested service is unavailable.'],
  504: ['GATEWAY_TIMEOUT', 'The requested service did not respond in time.'],
};

function abortUpstream(req) {
  const { request, response } = req.gateway;
  if (request) {
    req.unpipe(request);
    request.destroy();
  }
  response?.destroy();
}

function fail(req, res, status, connectionError) {
  const state = req.gateway;
  if (state.errorCode || res.destroyed || res.writableEnded) return;
  const [code, message] = ERRORS[status];
  state.errorCode = code;
  state.connectionError = connectionError;
  if (status === 504) state.timeoutCategory = connectionError ? 'upstream_socket' : 'upstream_deadline';
  abortUpstream(req);
  if (res.headersSent) return res.destroy();
  if (!req.complete || status === 413) res.setHeader('Connection', 'close');
  res.status(status).json({ error: { code, message, requestId: req.id } });
}

// 15. Native HTTP limits apply even before Express has a complete request.
function createServer(app) {
  return http.createServer({
    maxHeaderSize: 16 * 1024, headersTimeout: 10000, requestTimeout: 30000,
    connectionsCheckingInterval: 1000, keepAliveTimeout: 5000,
  }, app);
}

function start() {
  const app = createApp();
  const { config, logger } = app.locals;
  const server = createServer(app);
  server.on('error', error => {
    logger.fatal({ code: error.code }, 'HTTP server failed');
    process.exit(1);
  });
  server.listen(config.port, config.host, () => {
    logger.info({ host: config.host, port: config.port }, 'Gateway listening');
  });

  // 16. Graceful shutdown. Closing client sockets also cancels their upstream calls.
  let stopping = false;
  function shutdown(signal) {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'Gateway shutting down');
    const deadline = setTimeout(() => {
      logger.warn('Shutdown deadline reached, closing active connections');
      server.closeAllConnections();
    }, config.shutdownMs);
    server.close(() => {
      clearTimeout(deadline);
      logger.info('Gateway stopped');
    });
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  function fatal() {
    logger.fatal('Fatal gateway error, terminating');
    server.closeAllConnections();
    process.exit(1);
  }
  process.on('uncaughtException', fatal);
  process.on('unhandledRejection', fatal);
}

if (require.main === module) {
  try {
    start();
  } catch (error) {
    pino().fatal({ key: error.configKey, code: error.code }, 'Gateway startup failed');
    process.exitCode = 1;
  }
}

module.exports = { createApp, createServer, readConfig };
