export interface User {
  name: string;
  email: string;
  id?: string;
}
export type AuthAction = "me" | "login" | "register" | "logout";
