import { apiFetch } from "@/lib/api-client";
import type { User } from "@/types/api";

export const authService = {
  me: () => apiFetch<{ data: User }>("/api/auth/me").then((r) => r.data),
  login: (input: { email: string; password: string }) =>
    apiFetch<{ data: User }>("/api/auth/login", { method: "POST", body: input }).then((r) => r.data),
  register: (input: { name: string; email: string; password: string }) =>
    apiFetch<{ data: User }>("/api/auth/register", { method: "POST", body: input }).then((r) => r.data),
  logout: () => apiFetch<void>("/api/auth/logout", { method: "POST" }),
};
