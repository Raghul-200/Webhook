import { requestJson } from "./client";
import type { AuthAction, User } from "../types/user.types";
export const request = (action: AuthAction, data?: object) =>
  requestJson<User>("/auth/" + action, data);
