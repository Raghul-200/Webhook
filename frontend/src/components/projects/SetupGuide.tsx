import { useState } from "react";
import type { Project } from "../../api/projects.api";
import Icon from "../ui/Icon";

const guides = {
  Domain: {
    sender: "https://payments.example.com/events",
    receiver: "https://orders.example.com/receive",
    allow: "orders.example.com",
  },
  "IP only": {
    sender: "10.0.1.24:8080/events",
    receiver: "10.0.1.25:8080/receive",
    allow: "10.0.1.25:8080",
  },
  "Domain + IP": {
    sender: "https://payments.example.com/events",
    receiver: "10.0.1.25:8080/receive",
    allow: "10.0.1.25:8080",
  },
};
type Mode = keyof typeof guides;

function initialMode(project?: Project): Mode {
  if (!project) return "Domain";
  if (!project.domain) return "IP only";
  return project.endpoints.some((endpoint) => {
    const host = new URL(endpoint).hostname;
    return host.startsWith("[") || /^\d+\.\d+\.\d+\.\d+$/.test(host);
  })
    ? "Domain + IP"
    : "Domain";
}

const publishExample = `import { Webhook } from "./hookbridge.mjs";
import { randomUUID } from "node:crypto";

const client = new Webhook({
  baseURL: process.env.HB_BASE_URL,
  apiKey: process.env.HB_API_KEY,
  allowLocalHttp: process.env.NODE_ENV === "development"
});

const idempotencyKey = process.argv[2] ?? randomUUID();
console.log("Retry key", idempotencyKey);
const result = await client.publish("demo.ping", {
  message: "Hello from service-1"
}, { idempotencyKey });
console.log(result.eventId);`;

function Example({ name, code }: { name: string; code: string }) {
  const [label, setLabel] = useState("Copy");
  return (
    <div className="guide-example">
      <div>
        <strong>{name}</strong>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(code);
              setLabel("Copied");
            } catch {
              setLabel("Select and copy manually");
            }
          }}
        >
          <Icon name="copy" size={15} />
          <span aria-live="polite">{label}</span>
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

export default function SetupGuide({ project }: { project?: Project }) {
  const [mode, setMode] = useState<Mode>(() => initialMode(project));
  const { sender, receiver, allow } = guides[mode];
  const ipOnly = mode === "IP only";
  return (
    <div className="guide-content">
      <p>
        Send a test event from one backend service to another. Choose the
        addresses you use to see the matching instructions.
      </p>
      <div
        role="group"
        aria-label="Example target type"
        className="guide-modes"
      >
        {(Object.keys(guides) as Mode[]).map((option) => (
          <button
            type="button"
            key={option}
            aria-pressed={mode === option}
            onClick={() => setMode(option)}
          >
            {option}
          </button>
        ))}
      </div>
      <ol className="guide-steps">
        <li>
          <details open>
            <summary>
              Add the two services
              <Icon name="down" size={16} />
            </summary>
            <p>
              Choose <strong>Create project</strong> and enter your
              organization. Replace the examples below with addresses you
              control.
            </p>
            <dl className="guide-targets">
              <dt>Domain</dt>
              <dd>
                {ipOnly ? (
                  <strong>Leave blank</strong>
                ) : (
                  <code>example.com</code>
                )}
              </dd>
              <dt>1 · Sender</dt>
              <dd>
                <code>{sender}</code>
              </dd>
              <dt>2 · Receiver</dt>
              <dd>
                <code>{receiver}</code>
              </dd>
            </dl>
            <p>
              {ipOnly ? (
                <>
                  Every endpoint must be an IP address. For IPv6, use brackets
                  as in <code>[fd00::25]:8080/receive</code>.
                </>
              ) : (
                <>
                  Enter the domain without a path or port. If you leave it
                  blank, Webhook verifies the first hostname in the list.
                  {mode === "Domain + IP" &&
                    " Adding an IP does not skip the domain check."}
                </>
              )}
            </p>
            <p>
              Under <strong>Backend endpoints</strong>, enter the sender and
              select <strong>Add</strong>. Enter the receiver and select{" "}
              <strong>Next</strong>. Use ports 1–65535. Addresses without a
              scheme use HTTPS.
            </p>
            <p>
              For an existing project, choose <strong>Edit targets</strong>.
              Changing or reordering connected addresses resets keys, receiver
              settings, incoming routes and queued deliveries for the affected
              positions.
            </p>
          </details>
        </li>
        <li>
          <details>
            <summary>
              {ipOnly
                ? "Confirm that DNS is skipped"
                : "Verify your project domain"}
              <Icon name="down" size={16} />
            </summary>
            {ipOnly ? (
              <>
                <p>
                  Check for <strong>DNS not required</strong> and select{" "}
                  <strong>Done</strong>. Save the one-time project key if you
                  might add a domain later.
                </p>
                <p>
                  If you still see <strong>Verify</strong>, clear the Domain
                  field and replace every hostname under{" "}
                  <strong>Edit targets</strong>. You will still verify the
                  receiver in step 4.
                </p>
              </>
            ) : (
              <>
                <p>
                  On <strong>Your secret key</strong>, select{" "}
                  <strong>Copy .env line</strong>. Save{" "}
                  <code>WEBHOOK_SECRET</code> on the server that serves your
                  project domain. This key is shown once.
                </p>
                <p>
                  Expand <strong>Domain verification request</strong> and select{" "}
                  <strong>Copy handler</strong>. In Express, place the handler
                  after <code>app.use(express.json())</code> and before
                  catch-all routes. Deploy or restart that server.
                </p>
                <p>
                  Webhook sends a POST to{" "}
                  <code>
                    https://example.com/.well-known/webhook-verification
                  </code>{" "}
                  on port 443, even if the receiver uses another port. Use the
                  exact URL shown on your project.
                </p>
                <p>
                  Select <strong>Verify</strong>. When you see{" "}
                  <strong>Domain verified</strong>, confirm you saved the key
                  and select <strong>Done</strong>.
                </p>
              </>
            )}
          </details>
        </li>
        <li>
          <details>
            <summary>
              Connect services and set up the sender
              <Icon name="down" size={16} />
            </summary>
            <p>
              Open your project in <strong>Projects</strong>. Expand{" "}
              <strong>Service messaging</strong> and select{" "}
              <strong>Connect services</strong>. In <strong>Services</strong>,
              match each service ID to its saved address.
            </p>
            <p>
              On <strong>service-1</strong>, choose{" "}
              <strong>Issue publish key</strong>. Copy <code>HB_API_KEY</code>{" "}
              into the sender’s server-side environment before choosing{" "}
              <strong>I saved it</strong>.
            </p>
            <p>
              Set <code>HB_BASE_URL</code> to the Webhook API origin, without a
              path. For local development use <code>http://localhost:3000</code>{" "}
              and <code>NODE_ENV=development</code>. Use HTTPS in production.
            </p>
            <p>
              Copy <code>backend/reference/hookbridge.mjs</code> into the
              sender’s app directory. Keep all keys out of browser code and
              source control.
            </p>
          </details>
        </li>
        <li>
          <details>
            <summary>
              Enable and verify the receiver
              <Icon name="down" size={16} />
            </summary>
            <p>
              Under <strong>Services</strong>, find the receiver at{" "}
              <code>{allow}</code> and choose <strong>Request approval</strong>{" "}
              if needed. The administrator reviews the developer, project and
              receiver URL under <strong>Service approvals</strong> and selects{" "}
              <strong>Approve</strong>. Wait for <strong>Worker</strong> to show{" "}
              <strong>running</strong>.
            </p>
            <p>
              <strong>Receiver developer</strong> · On{" "}
              <strong>service-2</strong>, select{" "}
              <strong>Stage signing secret</strong>. Save the one-time{" "}
              <code>HB_SIGNING_SECRET</code> and the displayed destination ID as{" "}
              <code>HB_DESTINATION_ID</code> on the receiver. Select{" "}
              <strong>I saved it</strong>.
            </p>
            <p>
              Copy <code>hookbridge.mjs</code> and <code>receiver.mjs</code>{" "}
              from <code>backend/reference</code> into the receiver app. Expand{" "}
              <strong>Node.js integration guide</strong> in Services for the
              Express example.
            </p>
            <p>
              Mount the receiver on the saved POST path, here{" "}
              <code>/receive</code>, <strong>before</strong>{" "}
              <code>express.json()</code>. Implement <code>processOnce</code> to
              record the event ID and apply changes in one database transaction.
              Ignore previously committed IDs.
            </p>
            <p>
              For HTTPS, use a trusted certificate matching{" "}
              {mode === "Domain" ? "the hostname" : "the IP address"}.
            </p>
            {mode !== "Domain" && (
              <p>
                <strong>Private HTTP test</strong> · In development, save an
                explicit URL like <code>http://10.122.116.29:4000/receive</code>
                . Request approval for that exact URL in Services. Use test data
                only. HTTP sends the payload without encryption.
              </p>
            )}
            <p>
              Select <strong>Activate &amp; verify</strong> and wait for{" "}
              <strong>verified</strong>. The worker sends a challenge to the
              exact saved URL. The receiver must return HTTP 200 with a valid{" "}
              <code>X-HookBridge-Proof</code> header. This unlocks{" "}
              <strong>Add route</strong>.
            </p>
          </details>
        </li>
        <li>
          <details>
            <summary>
              Route and send a test event
              <Icon name="down" size={16} />
            </summary>
            <p>
              In <strong>Routes</strong>, choose producer{" "}
              <strong>service-1</strong>, enter <code>demo.ping</code> as the
              event name and select receiver <strong>service-2</strong>. Select{" "}
              <strong>Add route</strong> before publishing.
            </p>
            <p>
              On the sender, save this file beside <code>hookbridge.mjs</code>.
              Use Node.js 22.19 or 24 with the sender settings from step 3.
            </p>
            <Example name="publish.mjs" code={publishExample} />
            <p>
              Run <code>node --env-file=.env publish.mjs</code> from that
              directory. Each run generates a new key. To retry the same event,
              append the printed retry key to the command.
            </p>
            <p>
              Find the printed event ID in <strong>Activity</strong>. HTTP 202
              means Webhook accepted the event. Look for{" "}
              <strong>delivered</strong> and <strong>HTTP 204</strong> to
              confirm the receiver acknowledged it.
            </p>
          </details>
        </li>
      </ol>
      <details className="guide-help">
        <summary>
          Having trouble?
          <Icon name="down" size={16} />
        </summary>
        <p>
          <strong>No successful response</strong> · Check the exact verification
          URL. It must accept POST without redirects and return HTTP 200 with a
          JSON proof within six seconds. Opening the URL in a browser sends GET.
        </p>
        <p>
          <strong>Proof did not match</strong> · Check the project ID, domain
          and <code>WEBHOOK_SECRET</code> on the domain server. Restart it after
          changing the key.
        </p>
        <p>
          <strong>Testing locally</strong> · In development, use{" "}
          <code>localhost</code> as the project domain and run the domain
          handler on <code>127.0.0.1:4000</code> by default. For delivery, use a
          reachable HTTPS receiver or an approved private HTTP address in
          development. Loopback receivers are blocked.
        </p>
        <p>
          <strong>Receiver unavailable</strong> · Check the worker, approved
          host and port, certificate, destination ID and signing secret. Then
          choose <strong>Retry verification</strong>.
        </p>
        <p>
          <strong>No matching route</strong> · Check the event name and producer
          in <strong>Routes</strong>, then publish a new test event. For a{" "}
          <strong>dead letter</strong>, fix the receiver first and use{" "}
          <strong>Replay</strong> in Activity.
        </p>
      </details>
    </div>
  );
}
