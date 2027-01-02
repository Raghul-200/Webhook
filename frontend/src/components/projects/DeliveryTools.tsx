import { useRef, useState } from "react";
import type { Attempt } from "../../api/messaging";

export function Badge({ value }: { value: string }) {
  const style = ["verified", "running", "delivered", "completed"].includes(
    value,
  )
    ? "success"
    : ["failed", "offline", "dead_letter", "overdue", "cancelled"].includes(
          value,
        )
      ? "failed"
      : "";
  return (
    <span className={"status " + style}>{value.replaceAll("_", " ")}</span>
  );
}

export function AttemptInfo({ item }: { item: Attempt }) {
  return (
    <small>
      {item.attemptCount} {item.attemptCount === 1 ? "attempt" : "attempts"}
      {item.httpStatus ? " · HTTP " + item.httpStatus : ""}
      {item.errorCategory
        ? " · " + item.errorCategory.replaceAll("_", " ")
        : ""}
    </small>
  );
}
export function Replay({
  onSend,
}: {
  onSend: (details: { reason: string; key: string }) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ reason: string; key: string } | null>(null);
  if (!open)
    return (
      <button className="secondary" onClick={() => setOpen(true)}>
        Replay
      </button>
    );
  return (
    <form
      className="bridge-row"
      onSubmit={async (e) => {
        e.preventDefault();
        const reason = String(
          new FormData(e.currentTarget).get("reason"),
        ).trim();
        if (!reason || busy) return;
        if (pending.current?.reason !== reason)
          pending.current = { reason, key: crypto.randomUUID() };
        setBusy(true);
        try {
          if (await onSend(pending.current)) {
            pending.current = null;
            setOpen(false);
          }
        } finally {
          setBusy(false);
        }
      }}
    >
      <input
        name="reason"
        aria-label="Reason for replay"
        placeholder="Reason for replay"
        maxLength={1024}
        required
      />
      <button className="secondary" disabled={busy}>
        Queue replay
      </button>
      <button type="button" disabled={busy} onClick={() => setOpen(false)}>
        Cancel
      </button>
    </form>
  );
}
