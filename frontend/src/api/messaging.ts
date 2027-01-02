export interface Service {
  serviceId: string;
  keys: string[];
  receiver: boolean;
  allowed: boolean;
  approval?: "pending" | "approved" | "rejected" | "revoked" | "configured";
  destinationId?: string;
  staged: boolean;
  status: string;
}
export interface Attempt {
  deliveryId: string;
  attemptCount: number;
  errorCategory?: string;
  httpStatus?: number;
}
export interface Messaging {
  connected: true;
  worker: string;
  project: string;
  services: Service[];
  issued?: { apiKey?: string; secret?: string; keyId?: string };
  events: { name: string; producerServiceId: string }[];
  routes: {
    subscriptionId: string;
    name: string;
    producerServiceId: string;
    receiver: string;
  }[];
  recent: (Attempt & {
    eventId: string;
    name: string;
    createdAt: number;
    due: number | null;
    serviceId: string;
    status: string;
  })[];
  workflows: {
    name: string;
    versionId: string;
    status: string;
    instances: number;
  }[];
}
export interface Approval {
  requestId: string;
  organization: string;
  developer: string;
  project: string;
  serviceId: string;
  url: string;
  requestedAt: number;
  decidedAt: number | null;
  status: "pending" | "approved" | "rejected" | "revoked";
}
export interface Overview {
  approvals: Approval[];
  worker: string;
  hosts: string[];
  projects: number;
  events: number;
  receivers: number;
  totals: { status: string; n: number }[];
  failures: (Attempt & { project: string; endedAt: number })[];
}
