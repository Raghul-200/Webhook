import { useEffect, useRef, useState } from "react";
import type { CreatedProject, Verification } from "../../api/projects.api";
import DomainVerification, { VerificationStatus } from "./DomainVerification";
import Icon from "../ui/Icon";

export default function SecretKey({
  project,
  onDone,
  onCheck,
}: {
  project: CreatedProject;
  onDone: () => void;
  onCheck: (result: Verification) => void;
}) {
  const [copied, setCopied] = useState("");
  const [saved, setSaved] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const assignment = "WEBHOOK_SECRET=" + project.secretKey;

  useEffect(() => {
    heading.current?.focus();
  }, []);

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(value);
    } catch {
      setCopied("failed");
    }
  }

  return (
    <>
      <div className="project-body">
        <h2 ref={heading} tabIndex={-1}>
          Save your secret key
        </h2>
        <p>This is the only time you’ll see it. Store it in a secure place.</p>
        <div className="secret-row">
          <code>{project.secretKey}</code>
          <button
            type="button"
            className="secondary"
            onClick={() => copy(project.secretKey)}
          >
            <Icon name={copied === project.secretKey ? "check" : "copy"} />
            {copied === project.secretKey ? "Copied" : "Copy"}
          </button>
        </div>
        {project.domain ? (
          <div className="domain-setup">
            <div className="config-heading">
              <h2>Configure {project.domain}</h2>
              <VerificationStatus project={project} />
            </div>
            <p>
              Set <code>WEBHOOK_SECRET</code> to this key in your backend’s
              environment and restart the service. Keep it out of frontend code.
            </p>
            <button type="button" onClick={() => copy(assignment)}>
              <Icon name={copied === assignment ? "check" : "copy"} size={16} />
              {copied === assignment
                ? "Copied environment variable"
                : "Copy .env line"}
            </button>
          </div>
        ) : (
          <p>
            IP-only projects skip domain verification. Keep this key if you plan
            to add a domain later.
          </p>
        )}
        {copied === "failed" && (
          <div role="alert">
            Clipboard unavailable. Select the key and copy it manually.
          </div>
        )}
        <DomainVerification project={project} onCheck={onCheck} />
      </div>
      <div className="card-actions">
        {project.domain ? (
          <label>
            <input
              type="checkbox"
              checked={saved}
              onChange={(event) => setSaved(event.target.checked)}
            />
            I’ve saved my secret key
          </label>
        ) : (
          <VerificationStatus project={project} />
        )}
        <button
          className="primary"
          disabled={!!project.domain && !saved}
          onClick={onDone}
        >
          Done
          <Icon name="check" />
        </button>
      </div>
    </>
  );
}
