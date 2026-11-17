import type { NextConfig } from "next";

/**
 * Where the Node backend runs. Server-side only: the browser always calls this app's
 * own origin (/api/...), and Next forwards the request. Keeping everything on one
 * origin means the backend's httpOnly session cookie just works, with no CORS.
 */
const backendUrl = process.env.BACKEND_URL ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  // The Docker image is built with NEXT_OUTPUT=standalone (a self-contained server).
  ...(process.env.NEXT_OUTPUT === "standalone" ? { output: "standalone" as const } : {}),
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${backendUrl}/api/:path*` }];
  },
};

export default nextConfig;
