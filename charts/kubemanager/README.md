# kubemanager Helm chart

Chart and application version: `0.0.3`. The same chart works on Linux AMD64 and
ARM64 nodes when the selected images contain both architectures.

Install this release in `kubemanager-system`. The current server stores managed
cluster credentials in that namespace, so the chart rejects any other release
namespace until the server supports configuring it.

## Install with built-in PostgreSQL

Copy the following into a **private** `values-private.yaml` and replace each
example secret with a unique random value. Do not commit the private file.

```yaml
auth:
  adminUsername: admin
  adminPassword: "replace-with-a-unique-password-of-at-least-12-characters"
  credentialKey: "replace-with-an-independent-key-of-at-least-32-characters"
database:
  enabled: true
  type: postgres
  auth:
    password: "replace-with-a-URL-safe-password-of-at-least-12-characters"
```

Then install:

```sh
helm upgrade --install kubemanager ./charts/kubemanager \
  --namespace kubemanager-system --create-namespace \
  -f values-private.yaml
```

The application image defaults to `ghcr.io/carlo-zhang/kubemananger:0.0.3`.
Override `image.repository`, `image.tag`, and `image.pullPolicy` for a mirror or
private registry. PostgreSQL defaults to `postgres:16-alpine`; override
`database.image.repository`, `database.image.tag`, and
`database.image.pullPolicy` independently. The database uses a persistent
volume claim with configurable `database.persistence.size` and
`database.persistence.storageClass`. The application Service defaults to
`ClusterIP`; configure `service.type=NodePort` and `service.nodePort` only if
node-level exposure is required.

## Built-in MySQL

Use the same private values as above, changing `database` to:

```yaml
database:
  enabled: true
  type: mysql
  auth:
    password: "replace-with-a-URL-safe-password-of-at-least-12-characters"
    rootPassword: "replace-with-a-different-URL-safe-password"
```

MySQL defaults to `mysql:8.4`. The chart deploys only the selected database
StatefulSet and its headless Service. The generated database Secret supplies
the connection string to the application.

## Embedded SQLite on a labeled node

Disabling the database deploys no PostgreSQL or MySQL resources. The app uses
SQLite in `/data/kubemanager.db`, backed by a node `hostPath` directory. Label
the node that will hold the data:

```sh
kubectl label node YOUR_NODE kubemanager.io/storage=enabled
```

Set the following in your private values file:

```yaml
database:
  enabled: false
storage:
  hostPath:
    path: /var/lib/kubemanager
    nodeSelector:
      kubemanager.io/storage: enabled
```

The chart requires an explicit node selector and rejects more than one app
replica in this mode. It uses the app
image in a short init container to set the directory owner to UID 65532; set
`storage.hostPath.fixPermissions: false` only if the directory and its contents
are already writable by that UID. Keep the app pinned to the same node and
back up this directory before moving or replacing the node. See Kubernetes'
[hostPath documentation](https://kubernetes.io/docs/reference/storage/volume-types/#hostpath)
for the node-local storage behavior.

## Existing Secrets

For a secret manager, set `auth.existingSecret` instead of password values. The
Secret must have keys `admin-username`, `admin-password`, and `credential-key`.
The credential key encrypts stored integration credentials and must stay stable
across upgrades.

With a built-in database, set `database.auth.existingSecret` to use an existing
Secret with keys `database-name`, `username`, `password`, `database-dsn`, and
also `root-password` for MySQL. The DSN must target the chart's database
Service (`RELEASE-kubemanager-postgres` or `RELEASE-kubemanager-mysql` unless
the release name already contains `kubemanager`). If the chart generates the
database Secret, the password is restricted to URL-safe letters, digits,
underscores, and hyphens to keep the DSN unambiguous.

## Permissions and upgrades

By default, the chart binds the application ServiceAccount to the Kubernetes
`cluster-admin` ClusterRole because the platform manages cluster-wide
resources. Set `rbac.clusterAdmin: false` only when supplying your own suitable
binding. Set `serviceAccount.create: false` and `serviceAccount.name` when using
an existing ServiceAccount.

Treat `database.type` and the SQLite/database switch as data migrations, not
ordinary Helm upgrades. Back up the old database, migrate its data, then change
the values. Changing these settings alone creates a new empty store. Keep the
bootstrap credential key stable. `helm template` and `helm lint` require the
secret values or existing Secret names for each selected mode; they do not
generate insecure default credentials.
