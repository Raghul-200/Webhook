import type { RequestHandler } from "express";
import { verify } from "../services/auth.service.js";
export const requestContext: RequestHandler = (req, res, next) => {
  res.locals.claims = verify(
    req.headers.cookie?.match(/(?:^|;\s*)relay=([^;]+)/)?.[1],
  );
  next();
};
