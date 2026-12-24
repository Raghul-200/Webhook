import { useState, useEffect, type FormEvent } from "react";
import { request } from "../api/auth.api";
import type { User } from "../types/user.types";
export function useSession(register: boolean) {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const heading = user
    ? "Your account"
    : register
      ? "Create account"
      : "Welcome back";

  function display(account: User | null) {
    setUser(account);
    const path = account
      ? "/account"
      : register && !user
        ? "/register"
        : "/login";
    history.replaceState(null, "", path);
  }
  useEffect(() => {
    request("me")
      .then(display)
      .catch(() => {
        setUser(null);
        setError("Could not connect to the server.");
      });
  }, []);
  useEffect(() => {
    document.title = heading;
    if (!user) return;
    const refresh = () =>
      request("me")
        .then(display)
        .catch(() => setError("Could not refresh session."));
    const timer = setInterval(refresh, 60000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [user]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data = Object.fromEntries(new FormData(event.currentTarget));
      display(
        await request(user ? "logout" : register ? "register" : "login", data),
      );
    } catch (err) {
      setError(
        !(err instanceof Error) || err instanceof TypeError
          ? "Connection failed. Try again."
          : err.message,
      );
    } finally {
      setBusy(false);
    }
  }

  return { user, heading, error, busy, submit };
}
