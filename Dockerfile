# TimeCassie: three build stages and a minimal runtime, so nothing used to build reaches
# the running image.
#   build  – all dependencies, compiles the SvelteKit server
#   deps   – production dependencies only (clean install, not pruned)
#   run    – plain Alpine + the Node binary and the three libraries it links against,
#            the build output and the production dependencies; no npm, no apk, no shell tools
#            beyond busybox
#
# Both base images are pinned by digest (checked 2026-11-27): node 26.13.1 on Alpine 3.24.4,
# and Alpine 3.24.4 itself. They must be the same Alpine release (musl, libstdc++).
# To update: docker pull node:26-alpine alpine:3.24, then replace both digests.
ARG NODE_IMAGE=node:26-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5
ARG ALPINE_IMAGE=alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf

FROM ${NODE_IMAGE} AS build
# The program version (tools/version.ts); the build context has no .git, so it is passed in:
#   TIMECASSIE_VERSION=$(node tools/version.ts) docker compose build
ARG TIMECASSIE_VERSION=
ENV TIMECASSIE_VERSION=${TIMECASSIE_VERSION}
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npx svelte-kit sync && npm run build && find build -name "*.map" -delete

FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM ${ALPINE_IMAGE} AS run
# Latest Alpine fixes and Node's runtime libraries, then remove the package manager itself.
RUN apk upgrade --no-cache \
 && apk add --no-cache libstdc++ libgcc libatomic \
 && apk --purge del apk-tools \
 && addgroup -g 1000 node && adduser -u 1000 -G node -s /sbin/nologin -D -H node \
 && mkdir /data && chown node:node /data
COPY --from=build /usr/local/bin/node /usr/local/bin/node
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    CONFIG_DIR=/app/config \
    DATA_DIR=/data
WORKDIR /app
COPY --from=deps /app/package.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/build ./build
# The command-line verifier runs from source (Node strips the types):
#   docker compose exec -T timecassie node cli/verify.ts /dev/stdin < receipt.json
COPY --from=build /app/cli ./cli
COPY --from=build /app/src/lib ./src/lib
COPY config ./config
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/v1/service').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["node"]
CMD ["build"]
