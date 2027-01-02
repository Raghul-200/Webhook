import ProjectForm from "./ProjectForm";
import ProjectMessaging from "./Messaging";
import { useRef, useState } from "react";
import {
  configured,
  deleteProject,
  type Project,
  type Verification,
} from "../../api/projects.api";
import Icon from "../ui/Icon";
import DomainVerification, { VerificationStatus } from "./DomainVerification";
import type { ProjectView } from "./ProjectMenu";

export default function Projects({
  projects,
  filter,
  hasKey,
  onCreate,
  onDelete,
  onCheck,
  onUpdate,
}: {
  projects: Project[];
  filter: ProjectView;
  hasKey: boolean;
  onCreate: () => void;
  onDelete: (id: string) => void;
  onUpdate: (project: Project) => void;
  onCheck: (id: string, result: Verification) => void;
}) {
  const [editing, setEditing] = useState<string>();
  const [target, setTarget] = useState<Project>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const visible = projects.filter((project) => {
    if (typeof filter !== "string") return project.id === filter.id;
    if (filter === "All projects") return true;
    return configured(project) === (filter === "Configured");
  });
  const title =
    typeof filter !== "string"
      ? "Project details"
      : filter === "All projects"
        ? "Projects"
        : filter + " projects";

  async function remove() {
    if (!target || busy) return;
    setBusy(true);
    try {
      await deleteProject(target.id);
      onDelete(target.id);
      setNotice(`${target.organizationName} was deleted.`);
      dialog.current?.close();
    } catch (e) {
      setError(
        e instanceof Error && !(e instanceof TypeError)
          ? e.message
          : "Unable to delete. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="projects">
      <div className="project-heading">
        <div>
          <h1>{title}</h1>
          <p>Manage webhook endpoints and verify your domains.</p>
        </div>
        <button className="primary" onClick={onCreate}>
          <Icon name={hasKey ? "key" : "plus"} />
          {hasKey ? "Return to secret key" : "Create project"}
        </button>
      </div>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {visible.length === 0 && (
        <section className="project-card empty">
          <Icon
            name={filter === "Configured" ? "shield" : "folder"}
            size={32}
          />
          <h2>
            {filter === "Configured"
              ? "No configured projects"
              : filter === "Pending"
                ? "No pending projects"
                : "No projects yet"}
          </h2>
          <p>
            {filter === "Configured"
              ? "Verify a project’s domain to see it here."
              : filter === "Pending"
                ? "Projects awaiting verification appear here."
                : "Create a project to register your first endpoint."}
          </p>
        </section>
      )}
      {visible.map((project) => (
        <article className="project-card managed" key={project.id}>
          <header className="project-info">
            <span className="project-symbol">
              <Icon name="building" size={24} />
            </span>
            <div className="project-name">
              <h2>{project.organizationName}</h2>
              <p>{project.domain ?? "IP only"}</p>
            </div>
            <VerificationStatus project={project} />
            <button
              className="delete"
              title="Delete project"
              aria-label={"Delete project " + project.organizationName}
              onClick={() => {
                setTarget(project);
                setError("");
                dialog.current?.showModal();
              }}
            >
              <Icon name="trash" />
            </button>
          </header>
          {editing === project.id ? (
            <ProjectForm
              project={project}
              onCancel={() => setEditing(undefined)}
              onUpdate={(saved) => {
                setEditing(undefined);
                setNotice("Project settings saved.");
                onUpdate(saved);
              }}
            />
          ) : (
            <>
              <button
                className="edit-targets"
                onClick={() => {
                  setEditing(project.id);
                  setNotice("");
                }}
              >
                Edit targets
              </button>
              <details
                className="project-endpoints"
                open={typeof filter !== "string"}
              >
                <summary>
                  <Icon name="link" size={16} />
                  Backend endpoints ({project.endpoints.length})
                  <Icon name="down" size={16} />
                </summary>
                <ul>
                  {project.endpoints.map((url) => (
                    <li key={url}>{url}</li>
                  ))}
                </ul>
              </details>
              <DomainVerification
                project={project}
                onCheck={(result) => {
                  onCheck(project.id, result);
                  setNotice(
                    filter === "Pending" && configured(result)
                      ? project.domain + " is now configured."
                      : filter === "Configured" && !configured(result)
                        ? project.domain +
                          " moved to Pending. " +
                          result.verificationError
                        : "",
                  );
                }}
              />
              <ProjectMessaging project={project} />
            </>
          )}
        </article>
      ))}
      <dialog
        ref={dialog}
        aria-labelledby="delete-title"
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
      >
        <h2 id="delete-title">Delete project?</h2>
        <p>
          This permanently removes <strong>{target?.organizationName}</strong> (
          {target?.domain ?? "IP only"}), its endpoints and verification record.
          This revokes publishing keys and stops new deliveries. Delivery
          history is retained. Remove secrets from your services separately.
        </p>
        {error && <div role="alert">{error}</div>}
        <div className="delete-actions">
          <button disabled={busy} onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button className="primary" disabled={busy} onClick={remove}>
            {busy ? "Deleting…" : "Delete project"}
          </button>
        </div>
      </dialog>
    </main>
  );
}
