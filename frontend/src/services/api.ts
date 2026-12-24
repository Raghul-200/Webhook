import type { Doc } from "../types/records";
export const url = (path: string) =>
  "/" +
  (/^(invoices|settings|invoice-summary)/.test(path) ? "invoice" : "order") +
  "-api/" +
  path.replace(/^(order|invoice)-summary/, "summary");
export async function api<T = Doc>(
  path: string,
  body?: unknown,
  method = "POST",
): Promise<T> {
  const res = await fetch(url(path), {
    signal: AbortSignal.timeout(15000),
    ...(body === undefined
      ? {}
      : {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json)
    throw Error(json?.error || "Service unavailable. Please try again.");
  return json.data;
}
