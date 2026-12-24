import { z } from "zod";
export class Fault extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export function check(ok: unknown, message: string, status = 400): asserts ok {
  if (!ok) throw new Fault(status, message);
}
export const id = z.int().positive();
const str = (n: number) =>
  z
    .string()
    .trim()
    .max(n)
    .regex(/^[^\x00-\x08\x0B\x0C\x0E-\x1F]*$/);
export const business = str(100).min(1);
export const contact = z.strictObject({
  name: business,
  email: z.string().trim().max(200).email(),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[\d ().-]{7,25}$/)
    .refine(
      (v) => /^\d{7,15}$/.test(v.replace(/\D/g, "")),
      "Enter 7–15 digits",
    ),
  address: str(500).min(1),
});
export const customer = contact.extend({
  id,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export const money = z.int().min(0).max(1e12);
export const item = z.strictObject({
  name: business,
  description: str(250),
  quantity: id.max(100000),
  unitPrice: money,
  discount: money,
  taxRate: z.int().min(0).max(10000),
});
export const draft = z.strictObject({
  customerId: id,
  currency: z.enum(["USD", "EUR", "GBP", "INR"]),
  notes: str(1000),
  items: z.array(item).min(1).max(100),
});
export const states = [
  "DRAFT",
  "CONFIRMED",
  "PROCESSING",
  "COMPLETED",
  "CANCELLED",
] as const;
export const bills = ["DRAFT", "ISSUED", "PAID", "CANCELLED"] as const;
export const source = draft.extend({
  id,
  number: business,
  version: id,
  customer,
  status: z.enum(states),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  subtotal: money,
  discount: money,
  tax: money,
  total: money,
  items: z
    .array(item.extend({ id, orderId: id, lineTotal: money }))
    .min(1)
    .max(100),
});
export function calculate(items: z.infer<typeof item>[]) {
  let subtotal = 0,
    discount = 0,
    tax = 0;
  const rows = items.map((i) => {
    const gross = i.quantity * i.unitPrice;
    check(
      gross <= 1e12 && i.discount <= gross,
      "Check item amount and discount",
    );
    const net = gross - i.discount,
      fee = Number((BigInt(net) * BigInt(i.taxRate) + 5000n) / 10000n);
    subtotal += gross;
    discount += i.discount;
    tax += fee;
    return { ...i, lineTotal: net + fee };
  });
  const total = subtotal - discount + tax;
  check(subtotal <= 1e12 && total <= 1e12, "Amount exceeds limit");
  return { subtotal, discount, tax, total, items: rows };
}
export const filters = z.strictObject({
  q: str(100).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  page: z.coerce.number().int().min(1).max(1e7).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
});
export const now = () => new Date().toISOString();
