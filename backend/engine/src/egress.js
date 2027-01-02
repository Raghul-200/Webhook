import { parseTarget } from '../../../shared/targets.js';
import http from 'node:http';
import https from 'node:https';
import { Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { check, string } from './common.js';

const special = [
  '192.0.0.0/24',
  '192.88.99.0/24',
  '192.31.196.0/24',
  '192.52.193.0/24',
  '192.175.48.0/24',
  '168.63.129.16/32',
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
  '2620:4f:8000::/48',
  '3fff::/20',
].map((x) => ipaddr.parseCIDR(x));
export function publicIP(ip) {
  if (!isIP(ip) || ip.includes('%')) return false;
  const addr = ipaddr.parse(ip);
  if (addr.kind() === 'ipv6' && !addr.match(ipaddr.parseCIDR('2000::/3'))) return false;
  return (
    addr.range() === 'unicast' &&
    !special.some(([network, bits]) => addr.kind() === network.kind() && addr.match(network, bits))
  );
}

function literal(hostname) {
  return hostname.startsWith('[') ? hostname.slice(1, -1) : hostname;
}
function privateIP(ip) {
  return ['private', 'uniqueLocal'].includes(ipaddr.parse(ip).range());
}

export function destinationURL(value) {
  check(string(value, 2048));
  let parsed;
  try {
    parsed = parseTarget(value);
  } catch {
    check(false);
  }
  const { url, ip } = parsed;
  const host = literal(url.hostname);
  if (url.protocol === 'http:') {
    // Development only. Never use DNS or a public address for plaintext delivery.
    check(process.env.NODE_ENV !== 'production' && ip && privateIP(host));
    return url;
  }
  check(url.protocol === 'https:');
  if (ip) check(publicIP(host) || privateIP(host));
  else check(!/(^|\.)(localhost|local|internal|home|arpa)$/i.test(host));
  return url;
}

// Bare DNS names retain the legacy HTTPS/443 policy. IPs (including private
// literals) and other ports require an explicit operator-approved authority.
export function allowedTarget(allowed, target) {
  const host = target.hostname;
  // An existing TLS approval must never implicitly authorize a downgrade.
  if (target.protocol === 'http:') {
    return allowed.has('http://' + host + ':' + (target.port || 80));
  }
  return (
    allowed.has(host + ':' + (target.port || 443)) ||
    (!target.port && !isIP(literal(host)) && allowed.has(host))
  );
}

async function addresses(host, signal) {
  const resolver = new Resolver({ timeout: 2000, tries: 1 });
  signal.addEventListener('abort', () => resolver.cancel(), { once: true });
  const optional = (err) => {
    if (err.code === 'ENODATA') return [];
    throw err;
  };
  return (
    await Promise.all([
      resolver.resolve4(host).catch(optional),
      resolver.resolve6(host).catch(optional),
    ])
  ).flat();
}

// An exact hostname allowlist supplements address checks. A fresh socket uses one
// validated address while TLS certificate verification and SNI use the DNS name.
export function transport(
  hosts = process.env.HB_EGRESS_HOSTS ?? '',
  resolve = addresses,
  request,
  isApproved = () => false,
) {
  const allowed = new Set(
    hosts
      .toLowerCase()
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
  );
  return async (destination, rawBody, headers = {}) => {
    const { url, timeoutMs } = destination;
    const target = destinationURL(url);
    const host = literal(target.hostname);
    const fixed = allowedTarget(allowed, target);
    check(fixed || (await isApproved(destination)), 400, 'EGRESS_DENIED', 'Destination blocked');
    const signal = AbortSignal.timeout(timeoutMs);
    const direct = isIP(host);
    let address = host;
    if (!direct) {
      const ips = await resolve(host, signal);
      signal.throwIfAborted();
      check(ips.length && ips.every(publicIP), 400, 'EGRESS_DENIED', 'Destination blocked');
      address = ips[0];
      check(fixed || (await isApproved(destination)), 400, 'EGRESS_DENIED', 'Destination blocked');
    }
    const tls = target.protocol === 'https:';
    const post = request ?? (tls ? https.request : http.request);
    return new Promise((done, fail) => {
      const req = post(
        {
          protocol: target.protocol,
          hostname: address,
          port: Number(target.port || (tls ? 443 : 80)),
          // Literal IP certificates must match the IP SAN. Do not send an IP as SNI.
          ...(tls && { servername: direct ? '' : host, rejectUnauthorized: true }),
          method: 'POST',
          path: target.pathname + target.search,
          agent: false,
          signal,
          maxHeaderSize: 8192,
          headers: {
            ...headers,
            Host: target.host,
            'Content-Type': 'application/json',
            'Content-Length': rawBody.length,
            Connection: 'close',
          },
        },
        (res) => {
          // Only headers matter. No response buffering, decompression or redirects.
          done({
            status: res.statusCode,
            retryAfter: res.headers['retry-after'],
            proof: res.headers['x-hookbridge-proof'],
          });
          res.destroy();
        },
      );
      req.on('error', fail);
      req.end(rawBody);
    });
  };
}
