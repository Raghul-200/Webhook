import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const frontend = new URL(
    env.VITE_LOGIN_URL || "http://localhost:5173/webhook/login",
  );
  const api = new URL(env.VITE_API_BASE_URL || "http://localhost:3000/webhook");
  return {
    server: {
      host: frontend.hostname,
      port: Number(frontend.port || 5173),
      strictPort: true,
      fs: { allow: [".", "../shared"] },
      proxy: {
        "/api": api.origin,
        [api.pathname + "/"]: {
          target: api.origin,
          // Browser navigations load React. JSON requests use the same paths.
          bypass(req) {
            if (
              req.method === "GET" &&
              req.headers.accept?.includes("text/html")
            )
              return "/index.html";
          },
        },
      },
    },
  };
});
