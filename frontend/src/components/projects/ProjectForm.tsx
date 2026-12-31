import { useRef, useState, type FormEvent } from "react";
import { createProject, type CreatedProject } from "../../api/projects.api";
import Icon from "../ui/Icon";

export default function ProjectForm({
  onCreate,
}: {
  onCreate: (project: CreatedProject) => void;
}) {
  const [endpoints, setEndpoints] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const full = endpoints.length >= 10;

  function readEndpoint() {
    const field = input.current!;
    const value = field.value.trim();
    let url: URL;
    try {
      url = new URL(value);
      if (
        !/^https?:\/\/[^/\s]/i.test(value) ||
        /[\s#\\]/.test(value) ||
        url.username ||
        url.password ||
        url.href.length > 2048
      )
        throw new Error();
    } catch {
      field.setCustomValidity(
        "Enter a full HTTP or HTTPS URL without credentials or a fragment.",
      );
      field.reportValidity();
      return;
    }
    if (endpoints.includes(url.href)) {
      field.setCustomValidity("This endpoint is already on the list.");
      field.reportValidity();
      return;
    }
    return url.href;
  }

  function addEndpoint() {
    const url = readEndpoint();
    if (!url) return;
    setEndpoints([...endpoints, url]);
    input.current!.value = "";
    input.current!.focus();
    setError("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    let urls = endpoints;
    if (!full && (input.current!.value.trim() || !endpoints.length)) {
      const url = readEndpoint();
      if (!url) return;
      urls = [...endpoints, url];
    }
    setError("");
    setBusy(true);
    try {
      const project = await createProject({
        organizationName: String(fields.get("organizationName")),
        domain: String(fields.get("domain")),
        endpoints: urls,
      });
      if (!project)
        throw new Error("Couldn’t create the project. Please try again.");
      onCreate(project);
    } catch (err) {
      setError(
        err instanceof Error && !(err instanceof TypeError)
          ? err.message
          : "Connection failed. Please try again.",
      );
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <fieldset className="project-body" disabled={busy}>
        <div className="identity">
          <label>
            Organization name
            <span className="input-icon">
              <Icon name="building" />
              <input
                name="organizationName"
                required
                maxLength={100}
                autoComplete="organization"
                placeholder="Acme Inc."
                pattern=".*\S.*"
              />
            </span>
          </label>
          <label>
            Domain
            <span className="input-icon">
              <Icon name="globe" />
              <input
                name="domain"
                required
                maxLength={262}
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="none"
                placeholder="example.com"
              />
            </span>
          </label>
        </div>
        <div className="endpoint-group">
          <label htmlFor="endpoint">Backend endpoints</label>
          <p id="endpoint-hint">
            Add the URLs where your services receive webhook events.
          </p>
          {endpoints.length > 0 && (
            <ul
              className="endpoint-list"
              aria-label="Added endpoints"
              aria-live="polite"
            >
              {endpoints.map((url) => (
                <li key={url}>
                  <Icon name="link" size={17} />
                  <span>{url}</span>
                  <button
                    type="button"
                    aria-label={"Remove " + url}
                    onClick={() => {
                      setEndpoints(endpoints.filter((item) => item !== url));
                      input.current!.setCustomValidity("");
                      setError("");
                    }}
                  >
                    <Icon name="close" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="add-row" hidden={full}>
            <span className="input-icon">
              <Icon name="link" />
              <input
                type="url"
                id="endpoint"
                ref={input}
                aria-describedby="endpoint-hint"
                placeholder="https://example.com/hook"
                maxLength={2048}
                spellCheck={false}
                autoComplete="off"
                required={endpoints.length === 0}
                disabled={full}
                onInput={(event) => event.currentTarget.setCustomValidity("")}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addEndpoint();
                  }
                }}
              />
            </span>
            <button type="button" className="secondary" onClick={addEndpoint}>
              <Icon name="plus" />
              Add
            </button>
          </div>
          {full && <small>All 10 endpoints added.</small>}
        </div>
        {error && <div role="alert">{error}</div>}
      </fieldset>
      <div className="card-actions">
        <span>
          <Icon name="key" size={17} />
          Your secret key will be generated on the next step.
        </span>
        <button className="primary" disabled={busy}>
          {busy ? "Creating…" : "Next"}
          <Icon name="arrow" size={19} />
        </button>
      </div>
    </form>
  );
}
