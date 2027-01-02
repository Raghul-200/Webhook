import { useEffect, useRef, useState } from "react";
import {
  configured,
  verifyProject,
  type Project,
  type Verification,
} from "../../api/projects.api";
import example from "../../examples/verification.mjs?raw";
import Icon from "../ui/Icon";

export function VerificationStatus({ project }: { project: Project }) {
  if (project.dnsStatus === "not_required")
    return <span className="status skipped">DNS not required</span>;
  const success = configured(project);
  return (
    <span
      className={`status ${success ? "success" : project.verificationError ? "failed" : ""}`}
    >
      <Icon
        name={success ? "check" : project.verificationError ? "close" : "clock"}
        size={14}
      />
      {success
        ? "Domain verified"
        : project.verificationError
          ? "Verification failed"
          : "Pending verification"}
    </span>
  );
}

export default function DomainVerification({
  project,
  onCheck,
}: {
  project: Project;
  onCheck: (result: Verification) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copy, setCopy] = useState("");
  const current = useRef(true);
  useEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
    };
  }, []);
  if (project.dnsStatus === "not_required") return null;
  const code =
    example +
    `\ninstallVerification(app, "${project.domain}", "${project.id}");`;
  const success = configured(project);

  async function verify() {
    setBusy(true);
    setError("");
    try {
      const result = await verifyProject(project.id);
      if (!result) throw new Error("No result returned. Please retry.");
      if (current.current) onCheck(result);
    } catch (e) {
      setError(
        e instanceof Error && !(e instanceof TypeError)
          ? e.message
          : "Connection failed. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function copyHandler() {
    try {
      await navigator.clipboard.writeText(code);
      setCopy("Copied");
    } catch {
      setCopy("Select and copy the code manually");
    }
  }

  return (
    <div className="verification">
      <div className="verify-head">
        <div>
          <h3>Domain verification</h3>
          <p>
            {success
              ? "The domain returned a valid proof."
              : "Install the handler on your backend, then verify the key."}
          </p>
        </div>
        <button
          type="button"
          className={success ? "secondary" : "primary"}
          disabled={busy}
          onClick={verify}
        >
          <Icon name="shield" />
          {busy ? "Verifying…" : success ? "Verify again" : "Verify"}
        </button>
      </div>
      <details className="request">
        <summary>
          <Icon name="down" size={16} />
          Domain verification request
        </summary>
        <div className="request-body">
          <code className="url">
            <b>POST</b> {project.verificationUrl}
          </code>
          <p>
            We send a new challenge with each request. Your server uses{" "}
            <code>WEBHOOK_SECRET</code> to sign it and returns only the proof.
          </p>
          <pre>
            {JSON.stringify(
              {
                domain: project.domain,
                projectId: project.id,
                challenge: "<64 random hex characters>",
              },
              null,
              2,
            )}
          </pre>
          <h3>Node.js / Express handler</h3>
          <p>
            Add this to your Express module after{" "}
            <code>app.use(express.json())</code>. Set the key in the server
            environment and restart the service.
          </p>
          <button className="copy-handler" onClick={copyHandler}>
            <Icon name="copy" size={16} />
            {copy || "Copy handler"}
          </button>
          <pre>{code}</pre>
        </div>
      </details>
      <div aria-live="polite">
        {error && <div role="alert">{error}</div>}
        {project.verificationError && (
          <div role="alert">{project.verificationError}</div>
        )}
        {project.checkedAt && (
          <small>
            Last checked {new Date(project.checkedAt).toLocaleString()}
          </small>
        )}
      </div>
    </div>
  );
}
