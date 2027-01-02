import { randomUUID, createHash } from 'node:crypto';

export const id = randomUUID;
export const limit = 256 * 1024;
export const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
export const digest = (data) => createHash('sha256').update(data).digest('hex');
export const object = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
export const string = (s, max = 256) => typeof s === 'string' && s.length <= max && !!s.trim();
export const segment = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]+$/.test(s);
export const fields = (o, keys) => object(o) && Object.keys(o).every((k) => keys.includes(k));
export const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
export class Problem extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.error = { code, message };
  }
}
export function check(ok, status = 400, code = 'INVALID_REQUEST', msg = 'Invalid request') {
  if (!ok) throw new Problem(status, code, msg);
}
export function found(row) {
  check(row, 404, 'NOT_FOUND', 'Resource not found');
  return row;
}
export function conflict(ok) {
  check(ok, 409, 'CONFLICT', 'Operation conflicts with existing state');
}

export function canonical(x, depth = 0) {
  check(depth < 64 && (typeof x !== 'number' || Number.isFinite(x)));
  if (Array.isArray(x)) return '[' + x.map((v) => canonical(v, depth + 1)).join(',') + ']';
  if (!object(x)) return JSON.stringify(x);
  return (
    '{' +
    Object.keys(x)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + canonical(x[k], depth + 1))
      .join(',') +
    '}'
  );
}
