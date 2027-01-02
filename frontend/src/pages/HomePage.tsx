import { useEffect, useRef, useState } from "react";
import { request } from "../api/auth.api";
import {
  listProjects,
  type Project,
  type CreatedProject,
  type Verification,
} from "../api/projects.api";
import Icon from "../components/ui/Icon";
import SetupGuide from "../components/projects/SetupGuide";
import ProjectForm from "../components/projects/ProjectForm";
import Projects from "../components/projects/Projects";
import ProjectMenu, {
  type ProjectView,
} from "../components/projects/ProjectMenu";
import SecretKey from "../components/projects/SecretKey";
import { useHomeSession } from "../hooks/useSession";
import type { User } from "../types/user.types";
import { paths } from "../utils/routes";
import "../styles/home.css";
import "../styles/messaging.css";
import AdminPage from "./AdminPage";

export default function HomePage() {
  const user = useHomeSession();
  if (!user) return <main className="workspace" aria-busy="true" />;
  return <Workspace key={user.id} user={user} />;
}

function Workspace({ user }: { user: User }) {
  const [created, setCreated] = useState<CreatedProject | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [view, setView] = useState<ProjectView>("All projects");
  const [screen, setScreen] = useState<
    "loading" | "failed" | "projects" | "setup" | "admin"
  >("loading");
  const [panel, setPanel] = useState<"Setup guide" | "Account" | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [logoutError, setLogoutError] = useState(false);

  useEffect(() => {
    if (screen !== "loading") return;
    listProjects()
      .then((data) => {
        setProjects(data ?? []);
        setScreen(data?.length ? "projects" : "setup");
      })
      .catch(() => setScreen("failed"));
  }, [screen]);

  function addProject(result: CreatedProject) {
    const { secretKey, ...project } = result;
    setProjects((items) => [project, ...items]);
    setCreated(result);
  }

  function updateCheck(id: string, result: Verification) {
    setProjects((items) =>
      items.map((item) => (item.id === id ? { ...item, ...result } : item)),
    );
    setCreated((item) => (item?.id === id ? { ...item, ...result } : item));
  }

  useEffect(() => {
    if (panel) dialog.current?.showModal();
  }, [panel]);

  async function signOut() {
    try {
      await request("logout", {});
      location.replace(paths.login);
    } catch {
      setLogoutError(true);
    }
  }

  function showProjects(next: ProjectView) {
    setView(next);
    setScreen("projects");
  }
  return (
    <div className="workspace">
      <ProjectMenu
        user={user}
        projects={projects}
        view={screen === "projects" ? view : null}
        hasKey={Boolean(created)}
        disabled={screen === "loading" || screen === "failed"}
        onSelect={showProjects}
        adminOpen={screen === "admin"}
        onAdmin={() => setScreen("admin")}
        onSetup={() => setScreen("setup")}
        onPanel={setPanel}
      />
      {screen === "admin" &&
        (user.admin ? (
          <AdminPage />
        ) : (
          <main className="projects">Administrator access is required.</main>
        ))}
      {screen === "loading" && (
        <main className="setup" role="status">
          Loading projects…
        </main>
      )}
      {screen === "failed" && (
        <main className="setup">
          <p role="alert">Couldn’t load your projects.</p>
          <button className="secondary" onClick={() => setScreen("loading")}>
            Retry
          </button>
        </main>
      )}
      {screen === "projects" && (
        <Projects
          key={typeof view === "string" ? view : view.id}
          filter={view}
          projects={projects}
          hasKey={Boolean(created)}
          onCreate={() => setScreen("setup")}
          onCheck={updateCheck}
          onUpdate={(project) => {
            setProjects((items) =>
              items.map((item) => (item.id === project.id ? project : item)),
            );
            setCreated((item) =>
              item?.id === project.id
                ? { ...project, secretKey: item.secretKey }
                : item,
            );
            showProjects({ id: project.id });
          }}
          onDelete={(id) => {
            setProjects((items) => items.filter((item) => item.id !== id));
            setCreated((item) => (item?.id === id ? null : item));
            if (typeof view !== "string" && view.id === id)
              setView("All projects");
          }}
        />
      )}
      <main className="setup" hidden={screen !== "setup"}>
        <ol aria-label="Project setup" className="steps">
          <li aria-current={!created ? "step" : undefined}>
            <span>{created ? <Icon name="check" size={16} /> : 1}</span>Project
            details
          </li>
          <li aria-current={created ? "step" : undefined}>
            <span>2</span>Secret key
          </li>
        </ol>
        <section className="project-card">
          <header className="banner">
            <h1>{created ? "Your secret key" : "Create project"}</h1>
            <p>
              {created
                ? "Project created for " +
                  (created.domain ?? created.organizationName)
                : "Connect your backend services to Webhook."}
            </p>
          </header>
          {created ? (
            <SecretKey
              project={created}
              onCheck={(result) => updateCheck(created.id, result)}
              onDone={() => {
                setCreated(null);
                showProjects("All projects");
              }}
            />
          ) : (
            <ProjectForm onCreate={addProject} />
          )}
        </section>
      </main>

      <dialog
        ref={dialog}
        className={panel === "Setup guide" ? "setup-guide" : undefined}
        aria-labelledby="panel-title"
        onClose={() => setPanel(null)}
      >
        <div className="dialog-heading">
          <h2 id="panel-title">{panel}</h2>
          <button aria-label="Close" onClick={() => dialog.current?.close()}>
            <Icon name="close" size={21} />
          </button>
        </div>
        {panel === "Setup guide" && (
          <SetupGuide
            project={
              screen === "setup"
                ? (created ?? undefined)
                : screen === "projects" && typeof view === "object"
                  ? projects.find((p) => p.id === view.id)
                  : undefined
            }
          />
        )}
        {panel === "Account" && (
          <>
            <strong>{user.name}</strong>
            <p>{user.email}</p>
            <p>{user.admin ? "Administrator" : "Developer"}</p>
            <p>
              Account ID <code>{user.id}</code>
            </p>
            <button className="secondary" onClick={signOut}>
              <Icon name="logout" />
              Sign out
            </button>
            {logoutError && <p role="alert">Couldn’t sign out. Try again.</p>}
          </>
        )}
      </dialog>
    </div>
  );
}
