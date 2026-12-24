export const isRegistrationPath = (path: string) =>
  path.replace(/\/$/, "") === "/register";
