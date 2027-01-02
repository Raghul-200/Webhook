import { orders } from "./app.js";
import { env } from "./config/env.js";
import { start } from "../../shared/http.js";
const { app, db, hooks } = orders(env.ORDER_DB, env.ORIGIN);
start(app, db, env.ORDER_PORT, hooks);
