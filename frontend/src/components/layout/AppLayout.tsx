import type { ReactNode } from "react";
import Landscape from "./Landscape";
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <main>
      <section>
        <header>
          <svg width="34" height="34" viewBox="0 0 36 36" aria-hidden="true">
            <path
              fill="currentColor"
              d="M0 28 14 5h9L9 28zm13 0L26 7l5 8-8 13zm14 0 6-10 3 10z"
            />
          </svg>

        </header>
        {children}
      </section>
      <Landscape />
    </main>
  );
}
