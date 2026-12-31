import { useEffect, useRef, useState } from "react";
import { request } from "../api/auth.api";
import {
  listProjects,
  type Project,
  type CreatedProject,
  type Verification,
} from "../api/projects.api";
import Icon from "../components/ui/Icon";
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
    "loading" | "failed" | "projects" | "setup"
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
        onSetup={() => setScreen("setup")}
        onPanel={setPanel}
      />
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
                ? "Project created for " + created.domain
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
          <ol className="instructions">
            <li>
              Enter your organization and the domain that will use the key, such
              as example.com.
            </li>
            <li>
              Enter a full backend URL for each service. Use{" "}
              <strong>Add</strong> for more endpoints. You can register up to
              10.
            </li>
            <li>
              Select <strong>Next</strong> to save the project and generate its
              secret key. Copy it before closing the page.
            </li>
            <li>
              Set <code>WEBHOOK_SECRET</code> in your server’s environment. Keep
              it out of browser code and source control.
            </li>
            <li>
              Open <strong>Domain verification request</strong> for the route
              and sample handler. Deploy it on your domain, then select{" "}
              <strong>Verify</strong>.
            </li>
            <li>
              Open <strong>Projects</strong> to retry verification, filter by{" "}
              <strong>Configured</strong>, or delete a project.
            </li>
          </ol>
        )}
        {panel === "Account" && (
          <>
            <strong>{user.name}</strong>
            <p>{user.email}</p>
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
