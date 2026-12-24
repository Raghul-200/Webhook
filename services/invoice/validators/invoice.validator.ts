import { z } from "zod";
import { filters, bills, business, id, money } from "../../../shared/model.js";
export const invoiceQuery = filters.extend({
  status: z.enum(bills).optional(),
});
export const settingsInput = z.strictObject({ business });
export const invoiceInput = z.strictObject({
  orderId: id,
  dueDate: z.iso.date(),
});
export const paymentInput = z.strictObject({ amount: money.positive() });
export const issueInput = z.strictObject({ dueDate: z.iso.date().optional() });
export const cancelInput = z.strictObject({});
