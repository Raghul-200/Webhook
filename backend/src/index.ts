import { bridge } from "./services/bridge.js";
import { app } from "./app.js";
import { initialize } from "./config/database.js";
import { env } from "./config/env.js";
await initialize();
await bridge();
app.listen(env.PORT, "localhost", () =>
  console.log("API http://localhost:" + env.PORT),
);
