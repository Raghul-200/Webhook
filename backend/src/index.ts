import { app } from "./app.js";
import { initialize } from "./config/database.js";
import { env } from "./config/env.js";
await initialize();
app.listen(env.PORT, "127.0.0.1", () =>
  console.log("API http://127.0.0.1:" + env.PORT),
);
