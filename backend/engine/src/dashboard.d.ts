import type { Express } from "express";
export class Problem extends Error {
  status: number;
  error: { code: string; message: string };
}
export function createBridge(): Promise<{
  api: Express;
  installation: string;
  close(): Promise<void>;
  overview(): Promise<{
    approvals: { project: string; owner: string; url: string }[];
  }>;
  decide(actor: string, cmd: object): Promise<object>;
  retry(actor: string, cmd: object): Promise<object>;
  manage(
    project: {
      id: string;
      owner: string;
      endpoints: string[];
      version: number;
    },
    cmd: { action: string; previous?: string[] },
  ): Promise<object | undefined>;
}>;
