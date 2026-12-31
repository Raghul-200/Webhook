export interface User {
  name: string;
  email: string;
  id?: string;
}
export type AuthAction = "home" | "login" | "register" | "logout";
