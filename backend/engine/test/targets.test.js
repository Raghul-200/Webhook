import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTarget, verificationDomain } from '../../../shared/targets.js';
import { Webhook } from '../../reference/hookbridge.mjs';
import { transport, destinationURL } from '../src/egress.js';

test('configuration accepts URLs, host:port, IPv4, IPv6 and mixed lists', () => {
  for (const [input, href, ip] of [
    ['Api.example.com:1', 'https://api.example.com:1/', false],
    ['https://api.example.com:8080/hook?id=1', 'https://api.example.com:8080/hook?id=1', false],
    ['http://localhost:4000', 'http://localhost:4000/', false],
    ['10.0.1.25:8080', 'https://10.0.1.25:8080/', true],
    ['[2001:db8::1]:65535', 'https://[2001:db8::1]:65535/', true],
    ['[::ffff:192.0.2.1]:443', 'https://[::ffff:c000:201]/', true],
  ]) {
    const parsed = parseTarget(input);
    assert.equal(parsed.url.href, href);
    assert.equal(parsed.ip, ip);
  }
  const targets = ['10.0.1.25:8080', '[2001:db8::1]:8080'];
  assert.equal(verificationDomain('', targets), null);
  assert.equal(verificationDomain('Example.org', targets), 'example.org');
  assert.equal(verificationDomain(null, [...targets, 'api.example.org:1234']), 'api.example.org');
  assert.equal(verificationDomain(undefined, ['api.example.org:8080']), 'api.example.org');
  assert.throws(() => verificationDomain('bad_host.com', targets));
});

test('invalid authority, port, ambiguous IP notation and fragments are rejected', () => {
  for (const input of [
    '',
    'http://',
    'api.example.com',
    'api.example.com:',
    'host..com:12',
    '-test.com:123',
    'test-.org:12',
    'a_b.example:80',
    '256.1.2.3:80',
    '012.0.0.1:1',
    '127.1:80',
    '2130706433:80',
    '0x7f000001:80',
    '2001:db8::1:80',
    '[::1:80',
    '[::g]:99',
    '[::1]',
    '[1.2.3.4]:80',
    '[fe80::1%25eth0]:80',
    'https://user@host.example:123',
    'https://api.example.com:',
    'https://api.example.com:0',
    '10.0.0.1:65536',
    '10.0.0.1:-1',
    '[::1]:4.5',
    'demo.example:+33',
    'demo.example:abc',
    'example.org:80#x',
    'https://api.example.org:80 path',
    'ftp://host.example:80',
  ]) {
    assert.throws(() => parseTarget(input), Error, input);
  }
});

test('HTTPS transport pins exact IP and port without DNS and restricts DNS names to approved ports', async () => {
  let lookups = 0;
  const calls = [];
  const send = transport(
    '10.0.1.25:8080,[2606:4700:4700::1111]:8443,api.example.org:8080,legacy.example,10.1.2.3',
    async () => {
      lookups++;
      return ['1.1.1.1'];
    },
    (options, cb) => {
      calls.push(options);
      return {
        on() {},
        end() {
          cb({ statusCode: 204, headers: {}, destroy() {} });
        },
      };
    },
  );
  const post = (url) => send({ url, timeoutMs: 3000 }, Buffer.from('{}'));
  await post('https://10.0.1.25:8080/path');
  await post('https://[2606:4700:4700::1111]:8443/');
  assert.equal(lookups, 0);
  await post('https://api.example.org:8080/');
  await post('https://legacy.example/');
  assert.equal(lookups, 2);
  assert.deepEqual(
    calls.map((o) => [o.hostname, o.port, o.headers.Host, o.servername, o.rejectUnauthorized]),
    [
      ['10.0.1.25', 8080, '10.0.1.25:8080', '', true],
      ['2606:4700:4700::1111', 8443, '[2606:4700:4700::1111]:8443', '', true],
      ['1.1.1.1', 8080, 'api.example.org:8080', 'api.example.org', true],
      ['1.1.1.1', 443, 'legacy.example', 'legacy.example', true],
    ],
  );
  for (const url of [
    'https://10.0.1.25:8081',
    'https://10.1.2.3',
    'https://legacy.example:8080',
    'https://api.example.org',
  ])
    await assert.rejects(post(url));
  for (const url of [
    'https://127.0.0.1:8080',
    'https://169.254.169.254:80',
    'https://[::1]:8443',
    'https://[2001:db8::1]:8080',
  ])
    assert.throws(() => destinationURL(url));
  assert.equal(calls.length, 4);
});

test('private HTTP needs explicit scheme and port and never follows redirects', async () => {
  const calls = [];
  const send = transport(
    '10.0.0.1:4000,http://10.0.0.2:4000,http://[fd00::2]:80,http://1.1.1.1:80',
    () => assert.fail('unexpected DNS lookup'),
    (options, cb) => {
      calls.push(options);
      return {
        on() {},
        end() {
          cb({ statusCode: 302, headers: { location: 'http://127.0.0.1' }, destroy() {} });
        },
      };
    },
  );
  const post = (url) => send({ url, timeoutMs: 1000 }, Buffer.from('{}'));
  for (const url of [
    'http://10.0.0.1:4000',
    'http://10.0.0.2:4001',
    'https://10.0.0.2:4000',
    'http://1.1.1.1',
    'http://127.0.0.1',
    'http://169.254.169.254',
    'http://[::1]',
    'http://[::ffff:10.0.0.2]',
    'http://hooks.example',
  ])
    await assert.rejects(post(url));
  assert.equal((await post('http://10.0.0.2:4000/receive?q=1')).status, 302);
  await post('http://[fd00::2]/');
  assert.deepEqual(
    calls.map((o) => [o.protocol, o.hostname, o.port, o.path]),
    [
      ['http:', '10.0.0.2', 4000, '/receive?q=1'],
      ['http:', 'fd00::2', 80, '/'],
    ],
  );
});

test('private HTTP SDK requires opt-in and production blocks HTTP receivers', () => {
  const baseURL = 'http://10.0.0.2:4000';
  const sdk = (origin, allowPrivateHttp) =>
    new Webhook({ baseURL: origin, apiKey: 'test', allowPrivateHttp });
  assert.throws(() => sdk(baseURL), /HTTPS/);
  assert.doesNotThrow(() => sdk(baseURL, true));
  assert.doesNotThrow(() => sdk('http://[fd00::2]', true));
  for (const url of [
    'http://10.example.org',
    'http://172.32.0.1',
    'http://1.1.1.1',
    'http://[::1]',
  ]) {
    assert.throws(() => sdk(url, true), /HTTPS/);
  }
  const previous = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    assert.throws(() => destinationURL(baseURL));
    assert.throws(() => sdk(baseURL, true), /HTTPS/);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});
