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
      allowedHosts: env.TEST_TUNNEL_HOST ? [env.TEST_TUNNEL_HOST] : [],
      proxy: {
        "^/webhooks/orders$": {
          target: "http://127.0.0.1:4002",
          changeOrigin: true,
          bypass(req) {
            if (req.method !== "POST") return false;
          },
        },
        "/api/v1/": {
          target: env.GATEWAY_URL || "http://127.0.0.1:3000",
          changeOrigin: true,
        },
      },
    },
  };
});
