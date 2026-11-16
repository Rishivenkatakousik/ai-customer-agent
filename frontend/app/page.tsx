import { Button } from "@/components/ui/button";

/** Placeholder until the customer and admin pages are built. */
export default function Home() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
      <h1 className="text-2xl font-semibold tracking-tight">Brightcart Support</h1>
      <p className="max-w-md text-muted-foreground">
        The frontend is set up. Pages for chat, orders, tickets and the admin dashboard come next.
      </p>
      <Button>Get started</Button>
    </main>
  );
}
