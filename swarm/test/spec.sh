#!/bin/sh
set -eu
cd "$(dirname "$0")/../spec"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
for cap in 0 1 2; do
    tlc -workers 2 -metadir "$tmp/model-$cap" -config "Cap$cap.cfg" Swarm.tla
done
tlc -workers 2 -metadir "$tmp/delivery" -config Delivery.cfg Delivery.tla
