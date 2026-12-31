import { useAuthForm } from "../hooks/useSession";
import { AuthFields } from "../components/auth/AuthFields";
import { paths } from "../utils/routes";

export default function AuthPage({ register }: { register: boolean }) {
  const { error, busy, submit } = useAuthForm(register);
  return (
    <form onSubmit={submit}>
      <h1>{register ? "Create your account" : "Welcome back"}</h1>
      <p>
        {register
          ? "Create an account to set up your first webhook."
          : "Sign in to manage your webhook endpoints."}
      </p>
      <AuthFields register={register} />
      {error && <div role="alert">{error}</div>}
      <button className="primary" disabled={busy}>
        {busy ? "Please wait…" : register ? "Create account" : "Sign in"}
        <svg
          aria-hidden="true"
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        >
          <path d="M3 12H21M14 5L21 12L14 19" />
        </svg>
      </button>
      <footer>
        {register ? "Already have an account?" : "Don't have an account?"}{" "}
        <a href={register ? paths.login : paths.register}>
          {register ? "Sign in" : "Create account"}
        </a>
      </footer>
    </form>
  );
}
