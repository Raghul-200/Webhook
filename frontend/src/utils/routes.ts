// Keep navigation on the current origin so the session cookie works in production too.
const pagePath = (url: string | undefined, fallback: string) =>
  new URL(url || fallback, window.location.origin).pathname;

export const paths = {
  adminLogin: "/admin/login",
  adminHome: "/admin/home",
  login: pagePath(import.meta.env.VITE_LOGIN_URL, "/webhook/login"),
  register: pagePath(import.meta.env.VITE_REGISTER_URL, "/webhook/register"),
  home: pagePath(import.meta.env.VITE_HOME_URL, "/webhook/home"),
};

export function currentPage() {
  const path = location.pathname.replace(/\/$/, "");
  if (path === paths.adminLogin) return "adminLogin";
  if (path === paths.adminHome) return "adminHome";
  if (path === paths.home || path === "/account") return "home";
  if (path === paths.register || path === "/register") return "register";
  return "login";
}
