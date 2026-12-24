const base = import.meta.env.VITE_API_BASE_URL || "/api/v1";
export async function requestJson<T>(
  path: string,
  data?: object,
): Promise<T | null> {
  const response = await fetch(
    base + path,
    data
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }
      : {},
  );
  if (
    response.status === 204 ||
    (path === "/auth/me" && response.status === 401)
  )
    return null;
  const result = await response.json().catch(() => null);
  if (!result || typeof result !== "object") {
    throw new Error("The server is unavailable. Please try again shortly.");
  }
  if (!response.ok) throw new Error(result.error || "Request failed. Please try again.");
  return result;
}
