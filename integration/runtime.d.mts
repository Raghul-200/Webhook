import type { Store } from "../shared/db.js";
import type { Express } from "express";
import type { CompletedOrder } from "../shared/bridge.js";
export const outbox: string;
export function bridge(
  db: Store,
  service: "order" | "invoice",
  validate: (data: unknown) => CompletedOrder,
  env?: NodeJS.ProcessEnv,
):
  | {
      complete(order: Record<string, unknown>): void;
      invoice(id: number): void;
      mount(app: Express, createDraft: (order: CompletedOrder) => number): void;
      flush(): Promise<void>;
      recover(id: number): Promise<void>;
    }
  | undefined;
