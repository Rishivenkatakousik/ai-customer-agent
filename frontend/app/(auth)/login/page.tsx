import type { Metadata } from "next";
import { Suspense } from "react";

import { LoginForm } from "@/components/auth/login-form";

export const metadata: Metadata = { title: "Sign in" };

export default function LoginPage() {
  return (
    // The form reads ?next= from the URL, which is only known at request time.
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
