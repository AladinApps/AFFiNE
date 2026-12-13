import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

function readUrl(name, protocols) {
  const value = required(name);
  if (!URL.canParse(value)) throw new Error(`Invalid ${name}`);
  const url = new URL(value);
  if (!url.hostname || !protocols.includes(url.protocol)) {
    throw new Error(`Invalid protocol or host in ${name}`);
  }
  return url;
}

const onVercel = process.env.VERCEL === '1';
const webProtocols = onVercel ? ['https:'] : ['https:', 'http:'];
const database = readUrl('DATABASE_URL', ['postgres:', 'postgresql:']);
if (database.searchParams.get('schema') !== 'affine') {
  throw new Error('DATABASE_URL must use the affine schema');
}
if (onVercel && database.searchParams.get('sslmode') !== 'require') {
  throw new Error('DATABASE_URL must require TLS on Vercel');
}

required('AFFINE_PRIVATE_KEY');
const externalUrl = readUrl('AFFINE_SERVER_EXTERNAL_URL', webProtocols);
const secondaryUrl = process.env.AFFINE_SERVER_SECONDARY_URL
  ? readUrl('AFFINE_SERVER_SECONDARY_URL', [externalUrl.protocol])
  : null;
const redis = readUrl('REDIS_URL', onVercel ? ['rediss:'] : ['rediss:', 'redis:']);
const redisDatabase = Number(redis.pathname.slice(1));
if (!Number.isInteger(redisDatabase) || redisDatabase < 0 || redisDatabase > 10) {
  throw new Error('REDIS_URL must select a database between 0 and 10');
}

const endpoint = readUrl('AFFINE_S3_ENDPOINT', webProtocols);
// The native S3 client resolves bucket paths relative to this URL.
if (!endpoint.pathname.endsWith('/')) {
  endpoint.pathname += '/';
}
const storageConfig = {
  endpoint: endpoint.href,
  region: required('AFFINE_S3_REGION'),
  forcePathStyle: true,
  credentials: {
    accessKeyId: required('AFFINE_S3_ACCESS_KEY_ID'),
    secretAccessKey: required('AFFINE_S3_SECRET_ACCESS_KEY'),
  },
};

const port = Number(process.env.PORT ?? (onVercel ? 80 : 3010));
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be a valid TCP port');
}

const config = {
  server: {
    externalUrl: externalUrl.origin,
    port,
    ...(secondaryUrl && {
      https: externalUrl.protocol === 'https:',
      hosts: [secondaryUrl.host],
    }),
  },
  auth: { allowSignup: false, allowSignupForOauth: false },
  redis: {
    host: redis.hostname,
    port: Number(redis.port || 6379),
    username: decodeURIComponent(redis.username),
    password: decodeURIComponent(redis.password),
    db: redisDatabase,
    ioredis: redis.protocol === 'rediss:' ? { tls: { servername: redis.hostname } } : {},
  },
  storages: {
    avatar: {
      storage: {
        provider: 'aws-s3',
        bucket: process.env.AFFINE_S3_AVATAR_BUCKET || 'affine-avatars',
        config: storageConfig,
      },
    },
    blob: {
      storage: {
        provider: 'aws-s3',
        bucket: process.env.AFFINE_S3_BLOB_BUCKET || 'affine-blobs',
        config: { ...storageConfig, usePresignedURL: { enabled: true } },
      },
    },
  },
};

if (onVercel && process.env.AFFINE_WORKER_MODE !== '1') {
  config.job = { worker: { autorun: false } };
}

const directory = join(homedir(), '.affine', 'config');
mkdirSync(directory, { recursive: true, mode: 0o700 });
writeFileSync(join(directory, 'config.json'), JSON.stringify(config), { mode: 0o600 });
