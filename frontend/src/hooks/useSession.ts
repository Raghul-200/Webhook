import { useState, useEffect, type FormEvent } from "react";
import { requestJson } from "../api/client";
import { request } from "../api/auth.api";
import { paths } from "../utils/routes";
import type { User } from "../types/user.types";

export function useHomeSession() {
  const [session, setSession] = useState<User | null>(null);
  useEffect(() => {
    let active = true;
    async function check() {
      try {
        const user = await request("home");
        if (!active) return;
        if (!user) location.replace(paths.login);
        else setSession(user);
      } catch {
        if (active) location.replace(paths.login);
      }
    }
    void check();
    const timer = setInterval(check, 60000);
    window.addEventListener("focus", check);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, []);
  return session;
}

export function useAuthForm(register: boolean, admin = false) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const data = Object.fromEntries(new FormData(event.currentTarget));
      const user = admin
        ? await requestJson<{ admin: true }>("/admin/login", data)
        : await request(register ? "register" : "login", data);
      if (!user) throw Error("Could not start your session. Please try again.");
      location.replace(admin ? paths.adminHome : paths.home);
    } catch (err) {
      setError(
        !(err instanceof Error) || err instanceof TypeError
          ? "Connection failed. Try again."
          : err.message,
      );
      setBusy(false);
    }
  }
  return { error, busy, submit };
}
