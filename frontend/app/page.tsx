import { redirect } from "next/navigation";

/** proxy.ts sends "/" to the right home for the visitor; this only runs if it is bypassed. */
export default function Home() {
  redirect("/login");
}
