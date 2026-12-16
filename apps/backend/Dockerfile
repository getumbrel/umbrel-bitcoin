# Multi-stage Dockerfile for Umbrel Bitcoin Node app
#
# * dev: `docker compose up` builds the **dev** stage only
# hot-reloading backend container (the UI dev server lives in its own
# apps/ui/Dockerfile; both share a hoisted node_modules volume in the compose file).
#
# * production: `docker build ...` produces a single self-contained image containing:
#  – compiled backend
#  – bundled React UI (Vite output → dist/public)
#  – compiled shared libs (libs/settings, libs/shared-types)
#  – Bitcoin Core binaries

###########################################
# Bitcoin Core
###########################################
# https://github.com/getumbrel/docker-bitcoind
#
# Each version is staged under /opt/bitcoind/<version> and then copied into the dev and runtime images as
# its own `COPY --link` layer. File mtimes are preserved from the upstream image and directory mtimes are
# pinned, so a version's layer is byte-identical across builds. App updates can then reuse the Bitcoin Core
# layers already on a user's device instead of re-downloading every bundled version.
#
# Bitcoin Core binaries:
# - bitcoind: normal monolithic daemon
# - bitcoin-cli: RPC client used by the backend and manual container execs
# - bitcoin + bitcoin-node: multiprocess IPC mode, available in bundled v30.2+ releases
FROM ghcr.io/getumbrel/docker-bitcoind:v32.1@sha256:21181ae7f34176f6e9541f821b0b2b2e8cb09a00ae28175098b18e70f832edf7 AS bitcoind_32_1
RUN mkdir -p /opt/bitcoind/v32.1 \
 && cp -p /bin/bitcoind /bin/bitcoin-cli /bin/bitcoin /usr/bin/bitcoin-node /opt/bitcoind/v32.1/ \
 && find /opt -type d -exec touch -d @0 {} +

FROM ghcr.io/getumbrel/docker-bitcoind:v31.2@sha256:4379dba6da9dd3dd93d9dcfc7579dab42658002db46b94e2c4a997817838fe26 AS bitcoind_31_2
RUN mkdir -p /opt/bitcoind/v31.2 \
 && cp -p /bin/bitcoind /bin/bitcoin-cli /bin/bitcoin /usr/bin/bitcoin-node /opt/bitcoind/v31.2/ \
 && find /opt -type d -exec touch -d @0 {} +

FROM ghcr.io/getumbrel/docker-bitcoind:v31.1@sha256:e0a94f8390f4fee796faba306719860a1ba61e8fa841416bca26fd4e1e94cb8c AS bitcoind_31_1
RUN mkdir -p /opt/bitcoind/v31.1 \
 && cp -p /bin/bitcoind /bin/bitcoin-cli /bin/bitcoin /usr/bin/bitcoin-node /opt/bitcoind/v31.1/ \
 && find /opt -type d -exec touch -d @0 {} +

FROM ghcr.io/getumbrel/docker-bitcoind:v31.0@sha256:89185fc2792a9824cbe18f7ad4ead02a3a9a14adf5b34eb42f60ebec36201fa0 AS bitcoind_31_0
RUN mkdir -p /opt/bitcoind/v31.0 \
 && cp -p /bin/bitcoind /bin/bitcoin-cli /bin/bitcoin /usr/bin/bitcoin-node /opt/bitcoind/v31.0/ \
 && find /opt -type d -exec touch -d @0 {} +

FROM ghcr.io/getumbrel/docker-bitcoind:v30.4@sha256:ecd45fa9f96e7f9bbafcd029033fed17ffbdaccd08fa636c587f3afddf505a0c AS bitcoind_30_4
RUN mkdir -p /opt/bitcoind/v30.4 \
 && cp -p /bin/bitcoind /bin/bitcoin-cli /bin/bitcoin /usr/bin/bitcoin-node /opt/bitcoind/v30.4/ \
 && find /opt -type d -exec touch -d @0 {} +

FROM ghcr.io/getumbrel/docker-bitcoind:v30.3@sha256:eb0ceb12b51a884943e92c76cdbb80205e2c29d936d0cdd48845074b6f5f4c06 AS bitcoind_30_3
RUN mkdir -p /opt/bitcoind/v30.3 \
 && cp -p /bin/bitcoind /bin/bitcoin-cli /bin/bitcoin /usr/bin/bitcoin-node /opt/bitcoind/v30.3/ \
 && find /opt -type d -exec touch -d @0 {} +

FROM ghcr.io/getumbrel/docker-bitcoind:v30.2@sha256:28d1630adbf31fddcc1536954066b03de555ccd98e12aa48479e48da03ce076b AS bitcoind_30_2
RUN mkdir -p /opt/bitcoind/v30.2 \
 && cp -p /bin/bitcoind /bin/bitcoin-cli /bin/bitcoin /usr/bin/bitcoin-node /opt/bitcoind/v30.2/ \
 && find /opt -type d -exec touch -d @0 {} +

FROM ghcr.io/getumbrel/docker-bitcoind:v30.0@sha256:f5826a32aed9287cc5ffdec0996f5272634c4b346529cb8627224986ff555101 AS bitcoind_30_0
RUN mkdir -p /opt/bitcoind/v30.0 \
 && cp -p /bin/bitcoind /bin/bitcoin-cli /opt/bitcoind/v30.0/ \
 && find /opt -type d -exec touch -d @0 {} +

FROM ghcr.io/getumbrel/docker-bitcoind:v29.5@sha256:8f4b707f183fc7ef960e4424b4aa92a9acaeb7765cee4430ec9bba59fd75346d AS bitcoind_29_5
RUN mkdir -p /opt/bitcoind/v29.5 \
 && cp -p /bin/bitcoind /bin/bitcoin-cli /opt/bitcoind/v29.5/ \
 && find /opt -type d -exec touch -d @0 {} +

FROM ghcr.io/getumbrel/docker-bitcoind:v29.4@sha256:6d2fe6b5016f3dc9e0dc9acb099282fb1c4defc54a904ea052a8a9e74a9cad87 AS bitcoind_29_4
RUN mkdir -p /opt/bitcoind/v29.4 \
 && cp -p /bin/bitcoind /bin/bitcoin-cli /opt/bitcoind/v29.4/ \
 && find /opt -type d -exec touch -d @0 {} +

FROM ghcr.io/getumbrel/docker-bitcoind:v29.2@sha256:381c3df19bb16bc5f5e99998de84225a5838754903a6bb75dcea529354d91120 AS bitcoind_29_2
RUN mkdir -p /opt/bitcoind/v29.2 \
 && cp -p /bin/bitcoind /bin/bitcoin-cli /opt/bitcoind/v29.2/ \
 && find /opt -type d -exec touch -d @0 {} +

##########################################################
# Dependencies layer — install every workspace deps
# Functions as a shared cache for dev & app-builder stages
#
# Runs on the builder's native platform. The build output (compiled backend, UI bundle, libs) is plain JavaScript
# that's identical whichever architecture builds it, and building natively avoids running esbuild's Go binary
# under QEMU, which crashes (`fatal error: lfstack.push`) when building amd64 on an arm64 host.
##########################################################
FROM --platform=$BUILDPLATFORM node:24.22.3-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS deps
WORKDIR /repo

# Copy only dependency manifests to keep this layer cache-friendly
COPY package*.json ./
COPY apps/backend/package*.json apps/backend/
COPY apps/ui/package*.json apps/ui/

RUN npm ci --workspaces --include-workspace-root --install-strategy=hoisted

# Add npm binaries to PATH so subsequent stages can invoke tsc / vite / etc.
ENV PATH="/repo/node_modules/.bin:$PATH"

####################################################
# DEV-ONLY build stage: Backend hot-reload image
# - Not referenced by later COPY --from=… steps,
#   so it’s skipped during a plain `docker build`.
# - `docker compose up` targets it via `target: dev`
#   in the docker-compose.yml file.
####################################################
FROM deps AS dev
WORKDIR /repo/apps/backend

VOLUME /data

# Bitcoin Core binaries (see the Bitcoin Core section above)
COPY --link --from=bitcoind_29_2 /opt /opt
COPY --link --from=bitcoind_29_4 /opt /opt
COPY --link --from=bitcoind_29_5 /opt /opt
COPY --link --from=bitcoind_30_0 /opt /opt
COPY --link --from=bitcoind_30_2 /opt /opt
COPY --link --from=bitcoind_30_3 /opt /opt
COPY --link --from=bitcoind_30_4 /opt /opt
COPY --link --from=bitcoind_31_0 /opt /opt
COPY --link --from=bitcoind_31_1 /opt /opt
COPY --link --from=bitcoind_31_2 /opt /opt
COPY --link --from=bitcoind_32_1 /opt /opt

# Give 1000:1000 write permissions to /opt/bitcoind itself so we can flip
# the current-version symlink while the container runs as 1000:1000.
RUN chown 1000:1000 /opt/bitcoind

# Symbolic links for default Bitcoin Core binaries
# By default we point to the latest version of Bitcoin Core
RUN ln -sfn /opt/bitcoind/v32.1 /opt/bitcoind/current
RUN ln -sfn /opt/bitcoind/current/bitcoind     /usr/local/bin/bitcoind
RUN ln -sfn /opt/bitcoind/current/bitcoin-cli  /usr/local/bin/bitcoin-cli
RUN ln -sfn /opt/bitcoind/current/bitcoin      /usr/local/bin/bitcoin
RUN ln -sfn /opt/bitcoind/current/bitcoin-node /usr/local/bin/bitcoin-node

# Symlink for datadir so bitcoin-cli auto-finds the RPC cookie
# Allows exec'ing bitcoin-cli inside the container without specifying credentials
RUN ln -sfn /data/bitcoin /root/.bitcoin
RUN mkdir -p /home/node \
 && ln -sfn /data/bitcoin /home/node/.bitcoin \
 && chown -h 1000:1000 /home/node/.bitcoin

CMD ["npm","run","dev"]

#################################################
# app-builder stage
#################################################
FROM deps AS app-builder
WORKDIR /repo
COPY . .

# build shared libraries (libs/*/dist)
# build backend (ts → js) (apps/backend/dist)
# bundle UI (vite build) (apps/ui/dist)
RUN tsc -b libs/shared-types libs/settings apps/backend \
 && npm run --workspace apps/ui build

########################################
# runtime stage — final production image
########################################
FROM node:24.22.3-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS runtime

# Bitcoin Core binaries (see the Bitcoin Core section above)
# These come first so they sit directly on the base image. Docker can only reuse a layer it already has
# when every layer below it is also unchanged, so append new versions at the end (regardless of version
# number) to keep the existing layers in place.
COPY --link --from=bitcoind_29_2 /opt /opt
COPY --link --from=bitcoind_29_4 /opt /opt
COPY --link --from=bitcoind_29_5 /opt /opt
COPY --link --from=bitcoind_30_0 /opt /opt
COPY --link --from=bitcoind_30_2 /opt /opt
COPY --link --from=bitcoind_30_3 /opt /opt
COPY --link --from=bitcoind_30_4 /opt /opt
COPY --link --from=bitcoind_31_0 /opt /opt
COPY --link --from=bitcoind_31_1 /opt /opt
COPY --link --from=bitcoind_31_2 /opt /opt
COPY --link --from=bitcoind_32_1 /opt /opt

WORKDIR /app

# Install production dependencies only
# Note: import-map lives in package.json, so is also needed so Node can resolve "#settings/#types"
COPY package*.json ./
COPY apps/backend/package*.json apps/backend/
# npm is only needed to install dependencies; remove it from the production image to reduce runtime attack surface.
# npm also leaves a V8 compile cache in /tmp/node-compile-cache whose contents differ on every build, so remove it to
# keep this layer reproducible.
RUN npm ci --omit=dev --install-strategy=hoisted --ignore-scripts \
 && rm -rf /root/.npm /tmp/node-compile-cache /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

# Backend JS bundle
COPY --from=app-builder /repo/apps/backend/dist ./dist

# Pre-bundled React UI → backend serves this from /public/*
COPY --from=app-builder /repo/apps/ui/dist ./dist/public

# Compiled shared libs (referenced at runtime via import-map)
COPY --from=app-builder /repo/libs/settings/dist ./libs/settings/dist
COPY --from=app-builder /repo/libs/shared-types/dist ./libs/shared-types/dist

# Give 1000:1000 write permissions to /opt/bitcoind itself so we can flip
# the current-version symlink while the container runs as 1000:1000.
RUN chown 1000:1000 /opt/bitcoind

# Symbolic links for default Bitcoin Core binaries
# By default we point to the latest version of Bitcoin Core
RUN ln -sfn /opt/bitcoind/v32.1 /opt/bitcoind/current
RUN ln -sfn /opt/bitcoind/current/bitcoind     /usr/local/bin/bitcoind
RUN ln -sfn /opt/bitcoind/current/bitcoin-cli  /usr/local/bin/bitcoin-cli
RUN ln -sfn /opt/bitcoind/current/bitcoin      /usr/local/bin/bitcoin
RUN ln -sfn /opt/bitcoind/current/bitcoin-node /usr/local/bin/bitcoin-node

# Symlink for datadir so bitcoin-cli auto-finds the RPC cookie
# Allows exec'ing bitcoin-cli inside the container without specifying credentials
RUN ln -sfn /data/bitcoin /root/.bitcoin
RUN mkdir -p /home/node \
 && ln -sfn /data/bitcoin /home/node/.bitcoin \
 && chown -h 1000:1000 /home/node/.bitcoin

ENV NODE_ENV=production

# Data dirs inside /data
ENV BITCOIN_DIR=/data/bitcoin
ENV APP_STATE_DIR=/data/app

# 3000 = HTTP API, 8332 = RPC, 8333 = P2P
EXPOSE 3000 8332 8333
# app and bitcoind data
VOLUME /data

CMD ["node", "dist/server.js"]
