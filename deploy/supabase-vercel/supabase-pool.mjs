import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chownSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const database = new URL(process.env.DATABASE_URL);
const [command, ...args] = process.argv.slice(2);
const bindHost = '127.0.0.1';
const bindPort = 6432;
let application;
let pool;
let stopping = false;

function quote(value) {
  if (/[\r\n\0]/.test(value)) throw new Error('Invalid character in PostgreSQL connection setting');
  return `'${value.replaceAll("'", "''")}'`;
}

function preparePool(upstream) {
  if (upstream.port && upstream.port !== '5432') {
    throw new Error('PgBouncer requires the Supabase session endpoint on port 5432');
  }

  const directory = mkdtempSync('/tmp/affine-pgbouncer-');
  const config = join(directory, 'pgbouncer.ini');
  const authFile = join(directory, 'users.txt');
  const user = 'affine_local';
  const password = randomBytes(32).toString('base64url');
  const dbName = decodeURIComponent(upstream.pathname.slice(1));
  const dbUser = decodeURIComponent(upstream.username);
  const dbPassword = decodeURIComponent(upstream.password);
  const workerMode = process.env.AFFINE_WORKER_MODE === '1';
  const maxConnections = 2;

  writeFileSync(authFile, `"${user}" "${password}"\n`, { mode: 0o600 });
  writeFileSync(config, `[databases]
affine = host=${quote(upstream.hostname)} port=5432 dbname=${quote(dbName)} user=${quote(dbUser)} password=${quote(dbPassword)}

[pgbouncer]
listen_addr = ${bindHost}
listen_port = ${bindPort}
unix_socket_dir =
auth_type = scram-sha-256
auth_file = ${authFile}
pool_mode = transaction
default_pool_size = ${maxConnections}
max_db_connections = ${maxConnections}
max_prepared_statements = 200
ignore_startup_parameters = extra_float_digits,options
server_idle_timeout = 5
server_tls_sslmode = verify-full
server_tls_ca_file = /opt/affine-deploy/supabase-root.crt
`, { mode: 0o600 });

  // Give Debian's unprivileged nobody account access to the private pool files.
  for (const path of [authFile, config, directory]) chownSync(path, 65534, 65534);

  const localUrl = new URL(`postgresql://${bindHost}:${bindPort}/affine`);
  localUrl.username = user;
  localUrl.password = password;
  localUrl.searchParams.set('schema', 'affine');
  localUrl.searchParams.set('sslmode', 'disable');
  localUrl.searchParams.set('connection_limit', workerMode ? '3' : '8');
  localUrl.searchParams.set('pool_timeout', '20');
  return { config, localUrl };
}

function probePool() {
  return new Promise(resolve => {
    const socket = createConnection({ host: bindHost, port: bindPort });
    const finish = ready => {
      socket.destroy();
      resolve(ready);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(300, () => finish(false));
  });
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    stopping = true;
    (application ?? pool)?.kill(signal);
  });
}

if (database.hostname.endsWith('.pooler.supabase.com')) {
  const { config, localUrl } = preparePool(database);
  pool = spawn('/usr/local/bin/pgbouncer', ['-u', 'nobody', config], {
    stdio: 'inherit',
    env: { PATH: process.env.PATH },
  });
  pool.on('exit', () => {
    if (!stopping) {
      process.exitCode = 1;
      application?.kill('SIGTERM');
    }
  });

  const deadline = Date.now() + 5000;
  while (!(await probePool())) {
    if (stopping || pool.exitCode !== null || Date.now() >= deadline) {
      stopping = true;
      pool.kill('SIGTERM');
      throw new Error('Local PgBouncer failed to start');
    }
    await delay(50);
  }
  process.env.DATABASE_URL = localUrl.href;
}

application = spawn(command, args, { stdio: 'inherit' });
application.on('exit', code => {
  process.exitCode ||= code ?? (stopping ? 0 : 1);
  stopping = true;
  pool?.kill('SIGTERM');
});
