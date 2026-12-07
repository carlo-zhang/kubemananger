# Platform user storage

kubemanager stores platform users, bcrypt password hashes and login sessions in a SQL database. Kubernetes Secrets only inject the bootstrap administrator and database connection; they do not hold created user accounts.

The `credential-key` in `kubemanager-auth` encrypts Helm repository passwords
and identity-provider client/bind secrets before they are stored in SQL. Keep
this key stable across restarts and replicas; changing it without re-encrypting
existing records makes those saved credentials unreadable.

## Local PostgreSQL

For this repository's isolated local verification environment, apply
`kubemanager-auth.local.yaml`. It intentionally configures the login
`admin` / `admin` and enables `allow-weak-passwords`. Never apply this file to
a shared or production cluster. This local override contains only the auth
Secret, so it does not rotate or replace an already initialized database.

For every non-local environment, copy `kubemanager-secrets.example.yaml` to a
private file and replace both placeholder passwords with strong random values.
Keep `allow-weak-passwords: "false"`. Use URL-safe characters for the database
password, or percent-encode it in `database-dsn`.

Apply the namespace from `kubemanager.yaml`, then your private copy of
`kubemanager-secrets.example.yaml`. For the isolated local login, apply
`kubemanager-auth.local.yaml` after that private file so only the auth Secret is
overridden. Finally apply `postgres.yaml` and `kubemanager.yaml`. PostgreSQL is
exposed only as a ClusterIP. Use `kubectl port-forward` for maintenance access
instead of a NodePort.

The application container is capped at 1 CPU and 1 GiB memory in
`kubemanager.yaml`. Adjust requests and limits together when moving beyond a
single-user local cluster.

## Embedded SQLite for a single replica

When neither `DATABASE_DSN` nor `DATABASE_URL` is configured, kubemanager uses
an embedded SQLite database at `/data/kubemanager.db`. The deployment mounts
the `kubemanager-data` PVC at `/data`, so users, sessions, audit records,
platform settings and Helm repository metadata survive Pod restarts without an
external database. Keep this mode at one kubemanager replica and back up the
PVC. Use an external PostgreSQL/MySQL-compatible database before scaling the
control plane horizontally.

## Supported database engines

The identity store recognizes the following `driver` values. Compatibility-mode
engines share the same SQL dialect, placeholder binding and native wire protocol:

| Engine | `driver` | `database-dsn` format |
| --- | --- | --- |
| Embedded SQLite | `sqlite` | omit the DSN to use `/data/kubemanager.db` |
| PostgreSQL | `postgres` or `postgresql` | `postgres://user:password@host:5432/database?sslmode=require` |
| CockroachDB | `cockroachdb` | `postgresql://user:password@host:26257/database?sslmode=verify-full` |
| YugabyteDB | `yugabytedb` | `postgresql://user:password@host:5433/database?sslmode=verify-full` |
| MySQL 8+ | `mysql` | `user:password@tcp(host:3306)/database?parseTime=true&charset=utf8mb4` |
| MariaDB | `mariadb` | `user:password@tcp(host:3306)/database?parseTime=true&charset=utf8mb4` |
| TiDB | `tidb` | `user:password@tcp(host:4000)/database?parseTime=true&charset=utf8mb4` |

PostgreSQL remains the recommended external default. Managed services that expose a
compatible protocol (for example Aurora PostgreSQL or Aurora MySQL) use the
matching `postgres` or `mysql` driver. Embedded SQLite is intended only for a
single kubemanager replica because it cannot provide shared storage across
replicas. etcd is deliberately unsupported because it is Kubernetes
control-plane storage, not an application identity database.

## External database

Do not apply `postgres.yaml`. Keep the Secret names and keys expected by `kubemanager.yaml` and set:

- Select a `driver` and DSN from the compatibility table above.
- Set `access-type: readwrite`; user, session and schema migration operations need writes.
- Set `tls-mode` to `auto`, `disabled`, `required`, `verify-ca`, or `verify-full`.
  `auto` keeps the DSN unchanged, so a MySQL DSN without `tls` remains unencrypted.
  Use `disabled` only for a trusted in-cluster/self-managed network. Prefer
  `verify-full` for an external managed database.
- Mount any private CA certificate into the kubemanager container and reference
  it in the PostgreSQL URL or a registered MySQL TLS profile.

`DATABASE_DSN` takes precedence over the legacy `DATABASE_URL`; existing Secrets
using `database-url` continue to work. A Ghippo-style MySQL configuration maps
directly to the Secret keys:

```yaml
stringData:
  driver: mysql
  access-type: readwrite
  tls-mode: disabled
  database-dsn: ghippo:password@tcp(mysql.example:3306)/ghippo?charset=utf8mb4&multiStatements=true&parseTime=true
```

The corresponding environment variables are `DATABASE_DRIVER`,
`DATABASE_ACCESS_TYPE`, `DATABASE_TLS_MODE`, and `DATABASE_DSN`.

The application creates its tables on startup. The database account therefore needs permission to create and modify tables in the selected database.

The built-in deployment and CI path use PostgreSQL. CockroachDB, YugabyteDB,
MariaDB and TiDB are protocol-compatibility modes; validate TLS, failover and
backup behavior against the exact managed-service/version combination before
production rollout.

The bootstrap administrator is synchronized from `admin-username` and `admin-password` on each start. Rotating the password invalidates its existing sessions. Additional users have `admin`, `editor`, or `viewer` roles and may optionally have an expiration time.

## Roles and user groups

The three built-in roles remain immutable. Administrators may create custom
roles that map to one of those backend execution levels and select which
platform modules are visible. This preserves the existing server-side
authorization checks while allowing a smaller, task-oriented navigation for
operators. Cluster and namespace grants remain attached to individual users.

Users may belong to multiple groups. Each group binds one built-in or custom
role; members inherit the highest backend execution level and the union of
visible modules across their direct role and all groups. Removing a member or
changing a group takes effect on the next authenticated request. Role, group,
membership and user tables are created automatically during startup migration.

For a local-only demonstration, `allow-weak-passwords: "true"` in
`kubemanager-auth` permits a short bootstrap administrator password. This flag
does not weaken passwords created or reset through the platform API and should
remain `false` outside an isolated development cluster.

## Login security

- `KUBEMANAGER_MAX_LOGIN_FAILURES` (default `5`) and
  `KUBEMANAGER_LOGIN_LOCKOUT_MINUTES` (default `15`) seed the database-backed
  login policy. Platform administrators can later change both values in User
  Management without restarting the pod.
- Administrators may issue a temporary password to a non-bootstrap user and
  require it to be changed on first login. Resetting a password invalidates all
  of that user's sessions.
- Users can bind Google Authenticator-compatible TOTP from the account menu.
  The setup secret is returned only while binding and is never included in user
  list or session responses. Protect database backups because the server needs
  the TOTP seed to validate future codes.
