import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { listen } from './fixture.js';
import { transport } from '../src/egress.js';
export async function tlsReceiver(t, dir, receiver) {
  const git = 'C:/Program Files/Git/usr/bin/openssl.exe';
  const openssl = process.env.OPENSSL ?? (existsSync(git) ? git : 'openssl');
  const certPath = join(dir, 'cert.pem'),
    keyPath = join(dir, 'private.pem');
  const conf = join(dir, 'openssl.cnf');
  writeFileSync(conf, '[req]\ndistinguished_name=dn\n[dn]\n');
  execFileSync(
    openssl,
    [
      'req',
      '-config',
      conf,
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=hooks.example',
      '-addext',
      'subjectAltName=DNS:hooks.example',
      '-out',
      certPath,
      '-keyout',
      keyPath,
    ],
    { stdio: 'pipe', windowsHide: true },
  );
  const cert = readFileSync(certPath);
  const server = https.createServer({ key: readFileSync(keyPath), cert }, receiver);
  await listen(t, server);
  // Inject only DNS and the last hop. TLS, SNI, body delivery and response parsing are real.
  const send = transport(
    'hooks.example',
    async () => ['93.184.216.34'],
    (options, callback) => {
      assert.equal(options.hostname, '93.184.216.34');
      assert.equal(options.servername, 'hooks.example');
      assert.equal(options.headers.Host, 'hooks.example');
      return https.request(
        { ...options, hostname: '127.0.0.1', port: server.address().port, ca: cert },
        callback,
      );
    },
  );

  return send;
}
