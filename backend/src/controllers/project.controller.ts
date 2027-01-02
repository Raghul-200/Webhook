import type { RequestHandler } from "express";
import { me } from "../services/auth.service.js";
import {
  create,
  list,
  verify,
  remove,
  update,
} from "../services/project.service.js";

export const createProject: RequestHandler = async (req, res) => {
  const user = await me(res.locals.claims);
  res.status(201).json(await create(user.id, req.body));
};

export const listProjects: RequestHandler = async (_, res) => {
  const user = await me(res.locals.claims);
  res.json(await list(user.id));
};

export const verifyProject: RequestHandler = async (req, res) => {
  const user = await me(res.locals.claims);
  res.json(await verify(user.id, req.params.id));
};

export const updateProject: RequestHandler = async (req, res) => {
  const user = await me(res.locals.claims);
  res.json(await update(user.id, req.params.id, req.body));
};

export const deleteProject: RequestHandler = async (req, res) => {
  const user = await me(res.locals.claims);
  await remove(user.id, req.params.id);
  res.sendStatus(204);
};
