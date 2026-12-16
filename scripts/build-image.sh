#!/usr/bin/env bash
# Reproducibly build the production image.
#
# This is the exact build CI uses to publish releases, so anyone can rebuild a release tag and get
# byte-identical image digests.
#
# Usage:
#   scripts/build-image.sh <buildx output>
#
# Examples:
#   # Publish (CI)
#   scripts/build-image.sh type=registry,name=ghcr.io/getumbrel/umbrel-bitcoin:v1.5.0
#
#   # Verify a release: rebuild into a local OCI archive and compare its digest to the published one
#   git checkout v1.5.0
#   scripts/build-image.sh type=oci,dest=umbrel-bitcoin.tar
#   tar -xOf umbrel-bitcoin.tar index.json | jq -r '.manifests[0].digest'
#   docker buildx imagetools inspect ghcr.io/getumbrel/umbrel-bitcoin:v1.5.0 --format '{{json .Manifest.Digest}}'
#
# Set PLATFORMS to build a subset of platforms (default: linux/amd64,linux/arm64). The per-platform manifest
# digests are reproducible on their own, the index digest only matches when building every platform.
#
# What makes the build reproducible:
# - The build context is `git archive HEAD` rather than the working tree. It only contains committed files, and
#   every file has the commit time as its mtime and a 644/755 mode, regardless of when or with what umask the
#   checkout was made. (rewrite-timestamp below only clamps newer timestamps, so files checked out before the
#   commit time would otherwise keep their checkout time, and a umask of 002 would give 664 modes.)
#   core.autocrlf is turned off so Git for Windows doesn't convert line endings in the archive.
# - BuildKit is pinned by digest, so layer compression and image metadata are produced by the same code
# - SOURCE_DATE_EPOCH is set to the commit time, which BuildKit uses for image config/history timestamps
# - rewrite-timestamp=true clamps file mtimes in the layers we create to SOURCE_DATE_EPOCH
# - Provenance/SBOM attestations are disabled since they embed build timestamps and CI run metadata in the index
# - All base images are pinned by digest in the Dockerfile and dependencies are installed from package-lock.json

set -euo pipefail

BUILDKIT_IMAGE="moby/buildkit:v0.33.1@sha256:cec9f139f45e93c5c69c60f8b07cfad9f43f4ef6b6a6cd917527fea5ff2e3dea"
# The builder name includes the pinned digest, so bumping the pin creates a new builder instead of reusing one
# that runs an older BuildKit.
BUILDKIT_DIGEST="${BUILDKIT_IMAGE##*@sha256:}"
BUILDER="umbrel-bitcoin-reproducible-${BUILDKIT_DIGEST:0:12}"
PLATFORMS="${PLATFORMS:-linux/amd64,linux/arm64}"

if [[ $# -ne 1 ]]; then
	echo "Usage: $0 <buildx output, e.g. type=oci,dest=image.tar>" >&2
	exit 1
fi
output="$1"

cd "$(git rev-parse --show-toplevel)"

if [[ -n "$(git status --porcelain)" ]]; then
	echo "Note: uncommitted changes are not included, the image is built from $(git rev-parse --short HEAD)" >&2
fi

# Use a dedicated builder running the pinned BuildKit version
if ! docker buildx inspect "${BUILDER}" > /dev/null 2>&1; then
	docker buildx create --name "${BUILDER}" --driver docker-container --driver-opt "image=${BUILDKIT_IMAGE}" > /dev/null
fi

SOURCE_DATE_EPOCH="$(git log -1 --format=%ct)"
export SOURCE_DATE_EPOCH

git -c core.autocrlf=false -c tar.umask=0022 archive --format=tar HEAD | docker buildx build \
	--builder "${BUILDER}" \
	--platform "${PLATFORMS}" \
	--file apps/backend/Dockerfile \
	--provenance=false \
	--sbom=false \
	--output "${output},rewrite-timestamp=true" \
	-
