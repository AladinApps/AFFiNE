#!/bin/sh
set -eu

umask 077
node /opt/affine-deploy/configure.mjs

if [ "${1:-}" = migrate ]; then
  exec node ./scripts/self-host-predeploy.js
fi

exec node /opt/affine-deploy/supabase-pool.mjs "$@"
