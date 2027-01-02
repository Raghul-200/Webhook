export function parseTarget(input: string): { url: URL; ip: boolean };
export function verificationDomain(
  input: string | null | undefined,
  endpoints: string[],
): string | null;
