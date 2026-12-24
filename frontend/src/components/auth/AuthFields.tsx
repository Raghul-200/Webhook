import { useState } from "react";
import { TextField } from "../ui/TextField";
export function AuthFields({ register }: { register: boolean }) {
  const [show, setShow] = useState(false);
  return (
    <>
      {" "}
      <p>
        {register
          ? "Enter your details to get started."
          : "Sign in to your account."}
      </p>
      {register && (
        <TextField
          label="Full name"
          name="name"
          autoComplete="name"
          placeholder="Your full name"
          maxLength={80}
          required
        />
      )}
      <TextField
        label="Email address"
        name="email"
        type="email"
        autoComplete="email"
        placeholder="you@example.com"
        maxLength={254}
        required
      />
      <label>
        Password
        <span className="password">
          <input
            name="password"
            type={show ? "text" : "password"}
            required
            minLength={register ? 12 : 1}
            maxLength={128}
            autoComplete={register ? "new-password" : "current-password"}
            placeholder={register ? "Create a password" : "Enter your password"}
          />
          <button
            type="button"
            aria-label={show ? "Hide password" : "Show password"}
            onClick={() => setShow(!show)}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
            >
              <path d="M2 12Q12 -3 22 12Q12 27 2 12Z" />
              <circle cx="12" cy="12" r="3" />
              {show && <path d="M3 3L21 21" />}
            </svg>
          </button>
        </span>
      </label>
      {register && <small>Use at least 12 characters.</small>}
    </>
  );
}
