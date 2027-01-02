export interface User {
  name: string;
  email: string;
  id?: string;
  admin?: boolean;
}
export type AuthAction = "home" | "login" | "register" | "logout";
