import { useEffect, useRef } from "react";
import { configured, type Project } from "../../api/projects.api";
import type { User } from "../../types/user.types";
import Icon from "../ui/Icon";

export type ProjectView =
  "All projects" | "Pending" | "Configured" | { id: string };

export default function ProjectMenu({
  user,
  projects,
  view,
  hasKey,
  disabled,
  onSelect,
  onSetup,
  onAdmin,
  adminOpen,
  onPanel,
}: {
  user: User;
  projects: Project[];
  view: ProjectView | null;
  hasKey: boolean;
  disabled: boolean;
  onSelect: (view: ProjectView) => void;
  onSetup: () => void;
  onAdmin: () => void;
  adminOpen: boolean;
  onPanel: (panel: "Setup guide" | "Account") => void;
}) {
  const drawer = useRef<HTMLDialogElement>(null);
  const initials = user.name
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
  const ready = projects.filter(configured).length;
  const counts = {
    "All projects": projects.length,
    Pending: projects.length - ready,
    Configured: ready,
  };
  const brand = (
    <div className="brand">
      <img src="/favicon.svg" width="32" height="32" alt="" />
      Webhook
    </div>
  );
  const avatar = <span className="avatar">{initials}</span>;

  useEffect(() => {
    const wide = window.matchMedia("(min-width: 921px)");
    function closeDrawer() {
      if (wide.matches) drawer.current?.close();
    }
    wide.addEventListener("change", closeDrawer);
    return () => wide.removeEventListener("change", closeDrawer);
  }, []);

  function select(next: ProjectView | null) {
    drawer.current?.close();
    if (next) onSelect(next);
    else onSetup();
    window.scrollTo(0, 0);
  }
  function openPanel(name: "Setup guide" | "Account") {
    drawer.current?.close();
    onPanel(name);
  }

  const menu = (
    <nav className="project-menu" aria-label="Workspace">
      <div className="menu-brand">
        {brand}
        <button
          className="close-menu"
          aria-label="Close menu"
          onClick={() => drawer.current?.close()}
        >
          <Icon name="close" size={22} />
        </button>
      </div>
      <div className="menu-list">
        {user.admin && (
          <button
            className="menu-create"
            disabled={disabled}
            aria-current={adminOpen ? "page" : undefined}
            onClick={() => {
              drawer.current?.close();
              onAdmin();
              window.scrollTo(0, 0);
            }}
          >
            <Icon name="shield" />
            Admin operations
          </button>
        )}
        <div className="menu-heading">
          <Icon name="folder" size={21} />
          Projects
        </div>
        {(["All projects", "Pending", "Configured"] as const).map((name) => (
          <button
            key={name}
            className="menu-filter"
            disabled={disabled}
            aria-current={view === name ? "page" : undefined}
            onClick={() => select(name)}
          >
            {name}
            <span>{counts[name]}</span>
          </button>
        ))}
        <button
          className="menu-create"
          disabled={disabled}
          aria-current={!adminOpen && !view && !disabled ? "page" : undefined}
          onClick={() => select(null)}
        >
          <Icon name={hasKey ? "key" : "plus"} size={20} />
          {hasKey ? "Secret key" : "Create project"}
        </button>
        {projects.length > 0 && (
          <>
            <h2>Saved projects</h2>
            {projects.map((project) => (
              <button
                key={project.id}
                className="menu-project"
                aria-current={
                  view && typeof view === "object" && view.id === project.id
                    ? "page"
                    : undefined
                }
                title={
                  project.organizationName +
                  " · " +
                  (project.domain ?? "IP only")
                }
                onClick={() => select({ id: project.id })}
              >
                <Icon name="building" size={18} />
                <span>
                  <strong>{project.organizationName}</strong>
                  <small>{project.domain ?? "IP only"}</small>
                </span>
              </button>
            ))}
          </>
        )}
      </div>
      <button className="menu-guide" onClick={() => openPanel("Setup guide")}>
        <Icon name="book" />
        Setup guide
      </button>
      <button
        className="menu-user"
        aria-label="Account"
        onClick={() => openPanel("Account")}
      >
        {avatar}
        <span>
          <strong>{user.name}</strong>
          <small>{user.email}</small>
        </span>
        <Icon name="down" size={15} />
      </button>
    </nav>
  );

  return (
    <>
      <aside className="sidebar">{menu}</aside>
      <header className="mobile-header">
        <button
          aria-label="Open projects menu"
          aria-haspopup="dialog"
          onClick={() => drawer.current?.showModal()}
        >
          <Icon name="menu" size={23} />
        </button>
        {brand}
        <button aria-label="Account" onClick={() => openPanel("Account")}>
          {avatar}
        </button>
      </header>
      <dialog
        className="menu-drawer"
        ref={drawer}
        aria-label="Project navigation"
        onClick={(event) => {
          if (event.target === event.currentTarget) drawer.current?.close();
        }}
      >
        {menu}
      </dialog>
    </>
  );
}
