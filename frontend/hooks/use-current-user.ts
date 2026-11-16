"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";

import { queryKeys } from "@/lib/query-keys";
import { authService } from "@/services/auth";

/** The signed-in user, or an error (401) when the session has ended. */
export function useCurrentUser() {
  return useQuery({ queryKey: queryKeys.me, queryFn: authService.me, staleTime: 5 * 60_000, retry: false });
}

export function useLogout() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: authService.logout,
    onSettled: () => {
      queryClient.clear();
      router.replace("/login");
    },
  });
}

export const homeFor = (role: "customer" | "admin") => (role === "admin" ? "/admin" : "/dashboard");
