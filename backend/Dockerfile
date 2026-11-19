# syntax=docker/dockerfile:1

FROM node:24.22.3-slim AS base
WORKDIR /app/backend

# All dependencies (including dev) for compiling.
FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS build
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# Sources plus dev dependencies, for one-off jobs that are not part of the running
# service: loading demo data (`npm run db:seed`, `npm run db:seed:knowledge`).
FROM deps AS tools
ENV NODE_ENV=development
COPY . .
CMD ["npm", "run", "db:seed"]

# What actually runs in production: compiled code and production dependencies only.
FROM base AS runtime
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/backend/dist ./dist
# Uploaded knowledge-base files live on a volume mounted here.
RUN mkdir -p /data/uploads && chown -R node:node /data
USER node
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=6 \
  CMD node -e "fetch('http://127.0.0.1:4000/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]
