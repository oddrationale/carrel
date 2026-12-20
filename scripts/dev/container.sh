#!/usr/bin/env bash
# Prints the container runtime to use: $CONTAINER_RUNTIME if set, else docker if it works
# without sudo, else podman. (Omarchy ships both; it doesn't put you in the docker group, so
# rootless podman is what usually works there.)
set -euo pipefail
for bin in ${CONTAINER_RUNTIME:-} docker podman; do
  if command -v "$bin" >/dev/null 2>&1 && "$bin" info >/dev/null 2>&1; then
    echo "$bin"; exit 0
  fi
done
echo "error: no usable container runtime. Install Docker (and add yourself to the docker group) or Podman, or set CONTAINER_RUNTIME." >&2
exit 1
