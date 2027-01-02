import { useRef, useState, useId, type FormEvent } from "react";
import {
  createProject,
  updateProject,
  type Project,
  type CreatedProject,
} from "../../api/projects.api";
import { parseTarget, verificationDomain } from "../../../../shared/targets.js";
import Icon from "../ui/Icon";

type Props =
  | { project?: undefined; onCreate: (project: CreatedProject) => void }
  | {
      project: Project;
      onUpdate: (project: Project) => void;
      onCancel: () => void;
    };

function collect(values: string[]) {
  const urls = values.map((value) => parseTarget(value).url.href);
  if (new Set(urls).size !== urls.length)
    throw new Error("Each endpoint must be unique.");
  return urls;
}
function message(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError)
    ? error.message
    : "Connection failed. Please try again.";
}

export default function ProjectForm(props: Props) {
  const project = props.project;
  const [endpoints, setEndpoints] = useState(project?.endpoints ?? []);
  const [domain, setDomain] = useState(project?.domain ?? "");
  const [pending, setPending] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const field = useId();
  const full = endpoints.length === 10;
  const entries =
    pending.trim() || !endpoints.length ? [...endpoints, pending] : endpoints;
  let hint =
    "Use a URL or host:port. Enclose IPv6 in brackets. Bare targets use HTTPS.";
  try {
    const name = verificationDomain(domain, collect(entries));
    hint += name
      ? " Domain to verify: " + name + "."
      : " IP only. DNS verification is not required.";
  } catch {
    /* Report incomplete input on Add or Save. */
  }

  function addEndpoint() {
    try {
      setEndpoints(collect([...endpoints, pending]));
      setPending("");
      setError("");
      input.current?.focus();
    } catch (err) {
      setError(message(err));
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setError("");
    try {
      const urls = collect(entries);
      const data = {
        organizationName: String(
          new FormData(e.currentTarget).get("organizationName"),
        ),
        domain: verificationDomain(domain, urls),
        endpoints: urls,
      };
      if (props.project) {
        if (
          props.project.endpoints.some((url, i) => url !== urls[i]) &&
          !confirm(
            "Changed or removed service positions lose their publish keys, receiver settings, incoming routes and queued deliveries. Save changes?",
          )
        )
          return;
        setBusy(true);
        const saved = await updateProject(props.project.id, data);
        if (!saved) throw new Error("Could not save changes.");
        props.onUpdate(saved);
      } else {
        setBusy(true);
        const created = await createProject(data);
        if (!created) throw new Error("Could not create the project.");
        props.onCreate(created);
      }
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} onChange={() => setError("")}>
      <fieldset className="project-body" disabled={busy}>
        <div className="identity">
          <label>
            Organization name
            <span className="input-icon">
              <Icon name="building" />
              <input
                name="organizationName"
                defaultValue={project?.organizationName}
                required
                maxLength={100}
                autoComplete="organization"
                placeholder="Acme Inc."
                pattern=".*\S.*"
              />
            </span>
          </label>
          <label>
            Domain (optional)
            <span className="input-icon">
              <Icon name="globe" />
              <input
                name="domain"
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                maxLength={262}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="example.com"
              />
            </span>
          </label>
        </div>
        <p>
          Leave the domain blank for IP-only services. Otherwise the first
          hostname is used if this field is blank.
        </p>
        <div className="endpoint-group">
          <label htmlFor={field}>Backend endpoints</label>
          <p id={field + "-hint"}>{hint}</p>
          {endpoints.length > 0 && (
            <ul
              className="endpoint-list"
              aria-label="Added endpoints"
              aria-live="polite"
            >
              {endpoints.map((url, i) => (
                <li key={i}>
                  <Icon name="link" size={17} />
                  <input
                    aria-label={"Service " + (i + 1)}
                    required
                    maxLength={2048}
                    value={url}
                    spellCheck={false}
                    onChange={(e) =>
                      setEndpoints(
                        endpoints.map((v, index) =>
                          i === index ? e.target.value : v,
                        ),
                      )
                    }
                  />
                  <button
                    type="button"
                    aria-label={"Remove " + url}
                    onClick={() => {
                      setEndpoints(endpoints.filter((_, index) => i !== index));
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
                id={field}
                ref={input}
                type="text"
                aria-describedby={field + "-hint"}
                placeholder="api.example.com:8080 or [2001:db8::1]:8080"
                autoComplete="off"
                value={pending}
                onChange={(e) => setPending(e.target.value)}
                maxLength={2048}
                spellCheck={false}
                required={!endpoints.length}
                disabled={full}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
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
        {props.project ? (
          <button
            type="button"
            disabled={busy}
            className="secondary"
            onClick={props.onCancel}
          >
            Cancel
          </button>
        ) : (
          <span>
            <Icon name="key" size={17} />
            Your secret key will be generated on the next step.
          </span>
        )}
        <button className="primary" disabled={busy}>
          {busy ? "Saving..." : project ? "Save changes" : "Next"}
          <Icon name="arrow" size={19} />
        </button>
      </div>
    </form>
  );
}
