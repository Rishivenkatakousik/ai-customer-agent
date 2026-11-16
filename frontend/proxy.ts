import { NextResponse, type NextRequest } from "next/server";

/**
 * Optimistic routing on the session cookie the backend sets at login.
 *
 * This only decides where to send people: it reads the role from the token without
 * verifying the signature (it does not have the secret). Every request for data is
 * still authenticated and authorised by the backend, so a forged cookie gets past
 * this redirect and then sees nothing.
 */

const SESSION_COOKIE = "token";
const CUSTOMER_AREAS = ["/dashboard", "/chat", "/orders", "/tickets"];
const AUTH_PAGES = ["/login", "/register"];

type Session = { role: "customer" | "admin" } | null;

function readSession(request: NextRequest): Session {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const payload = token?.split(".")[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as { role?: string; exp?: number };
    if (typeof claims.exp === "number" && claims.exp * 1000 < Date.now()) return null;
    return claims.role === "admin" || claims.role === "customer" ? { role: claims.role } : null;
  } catch {
    return null;
  }
}

const startsWith = (path: string, areas: string[]) => areas.some((area) => path === area || path.startsWith(`${area}/`));

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const session = readSession(request);
  const home = session?.role === "admin" ? "/admin" : "/dashboard";
  const redirect = (to: string) => NextResponse.redirect(new URL(to, request.url));

  if (pathname === "/") return redirect(session ? home : "/login");

  if (startsWith(pathname, AUTH_PAGES)) return session ? redirect(home) : NextResponse.next();

  const wantsAdmin = startsWith(pathname, ["/admin"]);
  if (wantsAdmin || startsWith(pathname, CUSTOMER_AREAS)) {
    if (!session) {
      const login = new URL("/login", request.url);
      login.searchParams.set("next", pathname + search);
      return NextResponse.redirect(login);
    }
    // Each role has its own area.
    if (wantsAdmin && session.role !== "admin") return redirect("/dashboard");
    if (!wantsAdmin && session.role === "admin") return redirect("/admin");
  }
  return NextResponse.next();
}

export const config = {
  // Pages only: API calls, Next internals and static files are never redirected.
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|.*\\.[\\w]+$).*)"],
};
