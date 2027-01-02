export function configure(env = process.env) {
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL required');
  if (!/^[a-f0-9]{64}$/i.test(env.HB_MASTER_KEY ?? ''))
    throw new Error('Provide a stable 32-byte hex HB_MASTER_KEY');
}
