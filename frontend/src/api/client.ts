// Use the local proxy for API requests to keep the JWT cookie same-origin.
const base = new URL(
  import.meta.env.VITE_API_BASE_URL || "/webhook",
  location.origin,
).pathname;
export async function requestJson<T>(
  path: string,
  data?: object,
  method = data ? "POST" : "GET",
): Promise<T | null> {
  const response = await fetch(
    base + path,
    data
      ? {
          method,
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify(data),
        }
      : { method, headers: { Accept: "application/json" } },
  );
  if (response.status === 204 || (path === "/home" && response.status === 401))
    return null;
  const result = await response.json().catch(() => null);
  if (!result || typeof result !== "object") {
    throw new Error("The server is unavailable. Please try again shortly.");
  }
  if (!response.ok)
    throw new Error(result.error || "Request failed. Please try again.");
  return result;
}
