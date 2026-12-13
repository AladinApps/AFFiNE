#!/bin/sh
set -eu

umask 077

if [ "${1:-}" = worker ]; then
  export DATABASE_URL="${AFFINE_WORKER_DATABASE_URL:?Missing AFFINE_WORKER_DATABASE_URL}"
  export AFFINE_WORKER_MODE=1
  shift
fi

node /opt/affine-deploy/configure.mjs

if [ "${1:-}" = migrate ]; then
  exec node ./scripts/self-host-predeploy.js
fi

exec node /opt/affine-deploy/supabase-pool.mjs "$@"
