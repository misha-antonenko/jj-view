#!/bin/sh
# Copyright 2026 Google LLC
# SPDX-License-Identifier: Apache-2.0
#
# Usage: check-linux-watcher.sh <node image> <target>
#
# Fails unless the watcher in dist/ for <target>, such as x64-musl, survives interrupted waits and exhausted file
# descriptors in a container of <node image>. The processor of the host must match <target>.

set -eu
image=$1
binding=/repository/dist/node_modules/@parcel/watcher-linux-$2/watcher.node
repository=$(cd "$(dirname "$0")/.." && pwd)

run_scenario() {
    docker run --rm --init --ulimit nofile=128 --volume "$repository:/repository:ro" "$image" \
        timeout -s KILL 60 node /repository/src/test/fixtures/watcher-fault-child.cjs "$1" \
        /repository/node_modules/@parcel/watcher/wrapper.js "$binding" /srv
}

expect() {
    case $2 in
        $3) echo "$image $1: $2" ;;
        *) echo "$image $1: expected $3, got $2" >&2; exit 1 ;;
    esac
}

expect interruptBySignals "$(run_scenario interruptBySignals)" \
    '{"errorCount":0,"hasEvents":true,"inotifyInstances":1}'
expect exhaustDescriptors "$(run_scenario exhaustDescriptors)" \
    '{"firstError":"*","inotifyInstances":1,"inotifyInstancesAfterUnsubscribe":0}'
