import { requestJson } from "./client";

export interface ProjectInput {
  organizationName: string;
  domain: string | null;
  endpoints: string[];
}
export interface Verification {
  dnsStatus?: "not_required";
  checkedAt: string | null;
  verificationError: string | null;
}
export interface Project extends ProjectInput, Verification {
  id: string;
  verificationUrl: string | null;
}
export interface CreatedProject extends Project {
  secretKey: string;
}

export function createProject(data: ProjectInput) {
  return requestJson<CreatedProject>("/projects", data);
}
export function updateProject(id: string, data: ProjectInput) {
  return requestJson<Project>("/projects/" + id, data, "PATCH");
}
export function listProjects() {
  return requestJson<Project[]>("/projects");
}
export function verifyProject(id: string) {
  return requestJson<Verification>(`/projects/${id}/verify`, {});
}
export function deleteProject(id: string) {
  return requestJson<never>(`/projects/${id}`, undefined, "DELETE");
}
export function configured(project: Verification) {
  return (
    project.dnsStatus === "not_required" ||
    Boolean(project.checkedAt && !project.verificationError)
  );
}
