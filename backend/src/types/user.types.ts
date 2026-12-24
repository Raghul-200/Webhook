export interface User {
  id: string;
  name: string;
  email: string;
}
export interface SessionUser extends User {
  session_version: number;
}
export interface StoredUser extends SessionUser {
  password_hash: string;
}
export interface Claims {
  sub: string;
  v: number;
}
