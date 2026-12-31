import { requestJson } from "./client";

export interface ProjectInput {
  organizationName: string;
  domain: string;
  endpoints: string[];
}
export interface Verification {
  checkedAt: string | null;
  verificationError: string | null;
}
export interface Project extends ProjectInput, Verification {
  id: string;
  verificationUrl: string;
}
export interface CreatedProject extends Project {
  secretKey: string;
}

export function createProject(data: ProjectInput) {
  return requestJson<CreatedProject>("/projects", data);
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
  return Boolean(project.checkedAt && !project.verificationError);
}
