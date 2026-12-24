import { Router } from "express";
import auth from "./auth.routes.js";
import { requestContext } from "../middleware/requestContext.js";
export default Router().use("/auth", requestContext, auth);
