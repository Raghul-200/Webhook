import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, "");
  return {
    plugins: [react(), tailwindcss()],
    server: {
      host: "127.0.0.1",
      port: 5173,
      proxy: Object.fromEntries(
        ["order", "invoice"].map((k, i) => [
          "/" + k + "-api",
          {
            target:
              env[k.toUpperCase() + "_URL"] || "http://127.0.0.1:" + (4001 + i),
            rewrite: (p: string) => p.replace("/" + k + "-api", "/api/v1"),
          },
        ]),
      ),
    },
  };
});
