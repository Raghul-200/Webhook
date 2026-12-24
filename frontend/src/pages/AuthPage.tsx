import { useSession } from "../hooks/useSession";
import { AuthFields } from "../components/auth/AuthFields";
export default function AuthPage({ register }: { register: boolean }) {
  const { user, heading, error, busy, submit } = useSession(register);
  return (
    <>
      {" "}
      {user === undefined ? (
        <p role="status">Loading…</p>
      ) : (
        <form onSubmit={submit} key={heading}>
          <h1>{heading}</h1>
          {user ? (
            <p>
              {user.name}
              <br />
              {user.email}
            </p>
          ) : (
            <>
              <AuthFields register={register} />{" "}
            </>
          )}
          {error && <div role="alert">{error}</div>}
          <button className="primary" disabled={busy}>
            {busy
              ? "Please wait…"
              : user
                ? "Sign out everywhere"
                : register
                  ? "Create account"
                  : "Sign in"}
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
            >
              <path d="M3 12H21M14 5L21 12L14 19" />
            </svg>
          </button>
          {!user && (
            <footer>
              {register ? "Already have an account?" : "Don't have an account?"}{" "}
              <a href={register ? "/login" : "/register"}>
                {register ? "Sign in" : "Create an account"}
              </a>
            </footer>
          )}
        </form>
      )}
    </>
  );
}
