import { z } from "zod";
import { filters, states, draft, id } from "../../../shared/model.js";
import { key } from "../../../shared/http.js";
export const orderQuery = filters.extend({
  customerId: key.optional(),
  status: z.enum(states).optional(),
});
export const editDraft = draft.partial().extend({ version: id });
export const transitionInput = z.strictObject({ version: id.optional() });
