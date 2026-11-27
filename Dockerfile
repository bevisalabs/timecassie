# timething: build once, run as an unprivileged user on a read-only root filesystem.
# Configuration (config/services.json, the trust document) is baked in and can be
# replaced by a read-only bind mount; state (signing key, health history, tickets)
# lives in the /data volume.

FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npx svelte-kit sync && npm run build && npm prune --omit=dev --ignore-scripts

FROM node:26-alpine
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    CONFIG_DIR=/app/config \
    DATA_DIR=/data
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/build ./build
# The command-line verifier runs from source (Node strips the types):
#   docker compose exec timething node cli/verify.ts receipt.json
COPY --from=build /app/cli ./cli
COPY --from=build /app/src/lib ./src/lib
COPY config ./config
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:3000/api/v1/service').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "build"]
