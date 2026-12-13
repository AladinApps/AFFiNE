# AFFiNE on Supabase and Vercel

This deployment runs the official AFFiNE 0.27.4 self-host image. Supabase provides PostgreSQL and S3-compatible file storage. AFFiNE handles application accounts and sessions. Redis or Valkey provides the cache, live collaboration and job queues.

## Set up the database and storage

1. Use a dedicated Supabase project. As the database administrator, run `bootstrap.sql` against its `postgres` database. It creates the private `affine` schema, installs pgvector there, and gives the `affine_app` role the search path AFFiNE's native queries need. Keep `affine` out of the Data API's exposed schemas.
2. Set separate passwords for `affine_app`, `affine_web` and `affine_worker` with `\password` in an administrator `psql` session. Use the Supavisor **session** connection on port `5432`, append `.<project-ref>` to each role name, and add `schema=affine&sslmode=require&connection_limit=3`. Use the direct connection where IPv6 is available.
3. Create two private Storage buckets, `affine-avatars` and `affine-blobs`. Enable the S3 protocol and generate server-side S3 credentials in that project. Use the S3 endpoint and region shown in Supabase. AFFiNE signs file uploads so the browser can upload directly to Storage.
4. Use a dedicated Redis or Valkey server with TLS and numbered databases. AFFiNE uses offsets `0`, `2`, `3` and `4` from the database in `REDIS_URL`. The server must also support Pub/Sub and BullMQ's blocking operations.

## Supply the runtime configuration

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | The `affine_web` connection on Vercel or the `affine_app` connection when migrating |
| `AFFINE_WORKER_DATABASE_URL` | The separate `affine_worker` connection used by the Vercel daemon |
| `REDIS_URL` | Redis or Valkey connection such as `rediss://default:<password>@<host>:<port>/0` |
| `AFFINE_PRIVATE_KEY` | One persistent PEM key generated with `openssl ecparam -name prime256v1 -genkey -noout` |
| `AFFINE_SERVER_EXTERNAL_URL` | The HTTPS origin users open in this environment |
| `AFFINE_SERVER_SECONDARY_URL` | An optional HTTPS origin for an existing hostname on the same deployment |
| `AFFINE_S3_ENDPOINT` | The project's Supabase S3 endpoint, including `/storage/v1/s3` |
| `AFFINE_S3_REGION` | The S3 region Supabase shows |
| `AFFINE_S3_ACCESS_KEY_ID` and `AFFINE_S3_SECRET_ACCESS_KEY` | The project's server-side S3 credentials |
| `AFFINE_S3_AVATAR_BUCKET` and `AFFINE_S3_BLOB_BUCKET` | Optional names for the private buckets if they differ from the defaults |

Set these variables for both the migration and the runtime. In Vercel, one project supplies them to the HTTP container and daemon. Keep the same signing key across restarts and deployments for that environment.

## Migrate and deploy

With the required values exported, run these commands from this directory. The one-off migration applies AFFiNE's own Prisma and data migrations before the runtime starts.

```sh
podman build -f Containerfile.vercel -t affine-vercel .
podman run --rm \
  --env DATABASE_URL --env REDIS_URL --env AFFINE_PRIVATE_KEY \
  --env AFFINE_SERVER_EXTERNAL_URL --env AFFINE_S3_ENDPOINT --env AFFINE_S3_REGION \
  --env AFFINE_S3_ACCESS_KEY_ID --env AFFINE_S3_SECRET_ACCESS_KEY \
  --env AFFINE_S3_AVATAR_BUCKET --env AFFINE_S3_BLOB_BUCKET affine-vercel migrate
```

Set `deploy/supabase-vercel` as the root directory and Services as the framework preset for Git deployments. The HTTP services and production job daemon target Frankfurt. The static assets service serves the published AFFiNE JavaScript, styles, and media without opening database connections. Stage the initial release with restricted access and create the first AFFiNE administrator at `/admin` before opening access.

When a database URL points to the shared Supabase pooler, the image starts a loopback PgBouncer instance. It multiplexes Prisma and SQLx connections over up to two TLS-verified Supavisor sessions per HTTP container or daemon. The daemon uses its own database role and consumes the BullMQ jobs. Keep both upstream URLs in Supavisor session mode so PgBouncer can track prepared statements. The `migrate` command connects to Supavisor directly.

The image switches the two bundled web sync workers to WebSocket at build time. The upstream self-hosted web client starts with HTTP polling, which can fail across Vercel instances. When upgrading the image, update the worker paths and verify the transport selector in the new bundles. [Vercel WebSockets](https://vercel.com/docs/functions/websockets)

On Vercel, verify document sync between two browser sessions, a reconnect after a WebSocket timeout, and direct file upload and download before assigning the production domain.
