import { afterEach, expect, test, vi } from "vitest";
import { api } from "../frontend/src/services/api";

afterEach(() => {
  vi.unstubAllGlobals();
});

test.each([
  [
    { message: "The request origin is not allowed." },
    "The request origin is not allowed.",
  ],
  ["Invalid order", "Invalid order"],
  [{ code: "UNKNOWN" }, "Service unavailable. Please try again."],
] as const)("shows a readable message for %j", async (error, message) => {
  vi.stubGlobal("fetch", async () => Response.json({ error }, { status: 403 }));
  await expect(api("orders", {})).rejects.toThrow(message);
});
