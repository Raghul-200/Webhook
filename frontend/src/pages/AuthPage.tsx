import { useAuthForm } from "../hooks/useSession";
import { AuthFields } from "../components/auth/AuthFields";
import { paths } from "../utils/routes";

export default function AuthPage({
  register,
  admin = false,
}: {
  register: boolean;
  admin?: boolean;
}) {
  const { error, busy, submit } = useAuthForm(register, admin);
  return (
    <form onSubmit={submit}>
      <h1>
        {admin
          ? "Admin sign in"
          : register
            ? "Create your account"
            : "Welcome back"}
      </h1>
      <p>
        {admin
          ? "Sign in to monitor delivery across projects."
          : register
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
      {admin ? (
        <footer>
          <a href={paths.login}>Developer sign in</a>
        </footer>
      ) : (
        <footer>
          {register ? "Already have an account?" : "Don't have an account?"}{" "}
          <a href={register ? paths.login : paths.register}>
            {register ? "Sign in" : "Create account"}
          </a>
        </footer>
      )}
      {!admin && !register && (
        <footer>
          <a href={paths.adminLogin}>Admin sign in</a>
        </footer>
      )}
    </form>
  );
}
