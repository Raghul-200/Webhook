import type { ErrorRequestHandler } from "express";
import { ApiError } from "../utils/ApiError.js";
export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (err instanceof ApiError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err.status >= 400 && err.status < 500) {
    res.status(err.status).json({ error: "Invalid request." });
    return;
  }
  console.error(err.code || err.name);
  res
    .status(500)
    .json({ error: "Unable to complete request. Please try again." });
};
