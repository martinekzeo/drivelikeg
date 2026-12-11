# DRIVE LIKE G – client (Vite build) + multiplayer server in one image.
# Build:  docker build -t drivelikeg .
# Run:    docker run -p 8787:8787 drivelikeg      → http://localhost:8787  (WebSocket at /ws, health at /healthz)
# Behind Dokploy/Traefik: route the domain (HTTPS) to container port 8787; WebSockets pass through.

# ---------- stage 1: build the client ----------
FROM node:22-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# optional: point the client at a different game server (default: same origin)
ARG VITE_SERVER_URL=
ENV VITE_SERVER_URL=${VITE_SERVER_URL}
RUN npm run build && node server/precompress.mjs dist

# ---------- stage 2: runtime ----------
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8787
COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server/index.js server/precompress.mjs ./server/
COPY src/net/protocol.js ./src/net/protocol.js
COPY --from=build /src/dist ./dist
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" >/dev/null || exit 1
CMD ["node", "server/index.js"]
