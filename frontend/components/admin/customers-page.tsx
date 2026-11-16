"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Search, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/shared/page-header";
import { Pagination } from "@/components/shared/pagination";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/shared/states";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { formatDate, formatMoney } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { adminService } from "@/services/admin";

export function AdminCustomersPage() {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const term = useDebouncedValue(search.trim());
  const query = { page, limit: 20, search: term || undefined };
  const customers = useQuery({
    queryKey: queryKeys.admin.customers(query),
    queryFn: () => adminService.customers(query),
    placeholderData: keepPreviousData,
  });

  return (
    <PageContainer className="max-w-7xl">
      <PageHeader
        title="Customers"
        description="Accounts, their orders and anything open with support."
        actions={
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="Search customers"
              placeholder="Search by name or email"
              className="pl-8"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </div>
        }
      />
      {customers.isPending ? (
        <ListSkeleton rows={6} />
      ) : customers.isError ? (
        <ErrorState error={customers.error} onRetry={() => void customers.refetch()} />
      ) : customers.data.data.length === 0 ? (
        <EmptyState icon={Users} title="No customers found" description={term ? `Nobody matches “${term}”.` : undefined} />
      ) : (
        <div className="space-y-4">
          <div className="rounded-xl border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Customer</TableHead>
                  <TableHead className="text-right">Orders</TableHead>
                  <TableHead className="text-right">Total spent</TableHead>
                  <TableHead className="text-right">Open tickets</TableHead>
                  <TableHead className="text-right">Customer since</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {customers.data.data.map((c) => (
                  <TableRow key={c.id} className="cursor-pointer" onClick={() => router.push(`/admin/customers/${c.id}`)}>
                    <TableCell>
                      <p className="font-medium">{c.name}</p>
                      <p className="text-xs text-muted-foreground">{c.email}</p>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{c.orderCount}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatMoney(c.totalSpent)}</TableCell>
                    <TableCell className="text-right tabular-nums">{c.openTickets || "—"}</TableCell>
                    <TableCell className="text-right text-sm text-muted-foreground">{formatDate(c.createdAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <Pagination pagination={customers.data.pagination} onPageChange={setPage} />
        </div>
      )}
    </PageContainer>
  );
}
