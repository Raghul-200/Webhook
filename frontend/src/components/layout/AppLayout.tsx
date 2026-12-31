import type { ReactNode } from "react";
import EventMap from "./EventMap";

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <main className="auth">
      <section>
        <header className="brand">
          <img src="/favicon.svg" width="34" height="34" alt="" />
          Webhook
        </header>
        {children}
        <EventMap />
      </section>
    </main>
  );
}
