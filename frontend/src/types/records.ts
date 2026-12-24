import type { z } from "zod";
import type { source, customer, item } from "../../../shared/model";
export type Client = z.infer<typeof customer>;
export type Line = z.infer<typeof item>;
export type Doc = Omit<z.infer<typeof source>, "status"> &
  Client & {
    status: string;
    orderNumber: string;
    orderId: number;
    issueDate: string;
    dueDate: string;
    business: string;
    payments: { createdAt: string }[];
  };
export type Row = Doc;
export type Page = { count: number; rows: Row[] };
export type Event = {
  id: number;
  description: string;
  createdAt: string;
  number: string;
  ref: number;
};
