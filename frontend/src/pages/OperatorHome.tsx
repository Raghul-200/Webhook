import { useEffect, useState } from "react";
import { requestJson } from "../api/client";
import { paths } from "../utils/routes";
import AdminPage from "./AdminPage";

export default function OperatorHome() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    async function check() {
      try {
        const result = await requestJson<{ admin: boolean }>("/admin/session");
        if (!active) return;
        if (!result?.admin) location.replace(paths.adminLogin);
        else {
          setReady(true);
          setError("");
        }
      } catch {
        if (active) {
          setReady(false);
          setError("Cannot reach the operator API. Retrying shortly.");
        }
      }
    }
    void check();
    const timer = setInterval(check, 15000);
    window.addEventListener("focus", check);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, []);
  async function logout() {
    try {
      await requestJson("/admin/logout", {});
      location.replace(paths.adminLogin);
    } catch {
      setError("Sign out failed. Please try again.");
    }
  }
  return (
    <div className="workspace operator">
      <header>
        <strong>Webhook · Administrator</strong>
        {ready && (
          <button className="secondary" onClick={logout}>
            Sign out
          </button>
        )}
      </header>
      {error && <p role="alert">{error}</p>}
      {ready ? (
        <AdminPage />
      ) : (
        !error && <p role="status">Checking admin access…</p>
      )}
    </div>
  );
}
