"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { homeFor } from "@/hooks/use-current-user";
import { errorMessage } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { authService } from "@/services/auth";

import { Field } from "./field";

/** Seeded demo logins (`npm run db:seed` in backend/). Shown only in local development. */
const DEMO_ACCOUNTS = [
  { label: "Demo customer", email: "demo@example.com", password: "Demo1234!" },
  { label: "Demo admin", email: "admin@example.com", password: "Admin1234!" },
] as const;

/** Only same-site paths are accepted as a post-login destination. */
export function safeNext(value: string | null, role: "customer" | "admin") {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return homeFor(role);
  const isAdminPath = value === "/admin" || value.startsWith("/admin/");
  return isAdminPath === (role === "admin") ? value : homeFor(role);
}

export function LoginForm() {
  const router = useRouter();
  const next = useSearchParams().get("next");
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const login = useMutation({
    mutationFn: authService.login,
    onSuccess: (user) => {
      queryClient.setQueryData(queryKeys.me, user);
      router.replace(safeNext(next, user.role));
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sign in</CardTitle>
        <CardDescription>Get help with your orders, refunds and questions.</CardDescription>
      </CardHeader>
      {process.env.NODE_ENV === "development" && (
        // Local development only: `next build` strips this block, so the demo logins never ship.
        <div className="flex gap-2 px-6">
          {DEMO_ACCOUNTS.map((account) => (
            <Button
              key={account.email}
              type="button"
              variant="outline"
              size="sm"
              className="flex-1"
              onClick={() => {
                setEmail(account.email);
                setPassword(account.password);
              }}
            >
              {account.label}
            </Button>
          ))}
        </div>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          login.mutate({ email, password });
        }}
      >
        <CardContent className="space-y-4">
          {login.isError && (
            <Alert variant="destructive">
              <AlertDescription>{errorMessage(login.error)}</AlertDescription>
            </Alert>
          )}
          <Field
            id="email"
            label="Email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <Field
            id="password"
            label="Password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </CardContent>
        <CardFooter className="mt-6 flex-col gap-3">
          <Button type="submit" className="w-full" disabled={login.isPending}>
            {login.isPending ? "Signing in…" : "Sign in"}
          </Button>
          <p className="text-sm text-muted-foreground">
            New here?{" "}
            <Link href="/register" className="font-medium text-foreground underline-offset-4 hover:underline">
              Create an account
            </Link>
          </p>
        </CardFooter>
      </form>
    </Card>
  );
}
