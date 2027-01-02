import type { Doc } from "../types/records";
export const url = (path: string) => "/api/v1/" + path;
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
  if (!res.ok || !json) {
    const error = json?.error;
    const message = typeof error === "string" ? error : error?.message;
    throw Error(
      typeof message === "string" && message.trim()
        ? message
        : "Service unavailable. Please try again.",
    );
  }
  return json.data;
}
