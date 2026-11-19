# syntax=docker/dockerfile:1

FROM node:24.22.3-slim AS base
WORKDIR /app/frontend
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS build
# Where /api/* is forwarded when a request reaches Next directly. It is fixed at build
# time. In the production stack Caddy sends /api/* straight to the backend, so this is
# only the fallback route.
ARG BACKEND_URL=http://backend:4000
ENV BACKEND_URL=$BACKEND_URL NEXT_OUTPUT=standalone
COPY . .
RUN npm run build

# The standalone output is a self-contained server: no node_modules install needed.
FROM base AS runtime
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/frontend/.next/standalone ./
COPY --from=build --chown=node:node /app/frontend/.next/static ./.next/static
COPY --from=build --chown=node:node /app/frontend/public ./public
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=6 \
  CMD node -e "fetch('http://127.0.0.1:3000/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
