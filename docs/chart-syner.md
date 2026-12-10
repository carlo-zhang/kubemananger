# chart-syner offline bundles

Two self-contained offline bundles are published for each release:

- `chart-syner-v0.0.4-amd64.tar.gz` for `linux/amd64` nodes
- `chart-syner-v0.0.4-arm64.tar.gz` for `linux/arm64` nodes

Each bundle contains the kubemanager Helm chart and the images needed by
either built-in database choice for **one** architecture: kubemanager,
PostgreSQL and MySQL. Import the bundle matching each node where an
application or database Pod may run. In a mixed-architecture cluster, import
both bundles on their respective nodes. The two database images are bundled
even though one install uses only one of them.

## Create the bundles

Run after publishing the multi-platform kubemanager image:

```sh
scripts/build-chart-syner.sh \
  --version 0.0.4 \
  --chart-dir charts/kubemanager \
  --output-dir dist \
  --app-image ghcr.io/carlo-zhang/kubemananger:0.0.4 \
  --postgres-image postgres:16-alpine \
  --mysql-image mysql:8.4
```

This produces `dist/chart-syner-v0.0.4-amd64.tar.gz` and
`dist/chart-syner-v0.0.4-arm64.tar.gz`. To build only one architecture, pass
`--architecture amd64` or `--architecture arm64`.

The script needs Python 3, Helm 3, Docker and a Docker daemon supporting
`docker image save --platform` (API 1.48 or newer). For each architecture it
pulls the images, packages the chart, writes `MANIFEST.json` and
`SHA256SUMS`, and creates the bundle archive. It refuses to overwrite an
existing output so an earlier bundle is not silently replaced.

Each bundle has this layout (`<arch>` is `amd64` or `arm64`):

```text
chart-syner-v0.0.4-<arch>/
  charts/kubemanager-0.0.4.tgz
  images/{kubemanager,postgres,mysql}.tar.gz
  MANIFEST.json
  SHA256SUMS
  README.md
```

`MANIFEST.json` records the bundle's `architecture`, `platform`, chart checksum
and the checksum of every image archive.

## Verify and import

Unpack and verify the bundle for your node's architecture on the receiving
machine:

```sh
tar -xzf chart-syner-v0.0.4-amd64.tar.gz   # or -arm64.tar.gz
cd chart-syner-v0.0.4-amd64                 # or -arm64
sha256sum -c SHA256SUMS
```

On a node using Docker, load all bundled images:

```sh
for image in images/*.tar.gz; do docker load -i "$image"; done
```

For a Kubernetes node whose runtime is containerd, import into its `k8s.io`
namespace instead:

```sh
for image in images/*.tar.gz; do
  gzip -dc "$image" | sudo ctr -n k8s.io images import -
done
```

The image archives retain their published names and tags. Keep the chart's
image values aligned with `MANIFEST.json` and use `IfNotPresent` or `Never`
pull policy in an isolated cluster.

## Install

First create a values file with strong bootstrap and database credentials, or
reference Kubernetes Secrets as described in the chart's README. Install the
packaged chart from the bundle using the included image tags:

```sh
helm upgrade --install kubemanager charts/kubemanager-0.0.4.tgz \
  --namespace kubemanager-system --create-namespace \
  -f values-private.yaml
```

Set `database.type: postgres` or `database.type: mysql` when
`database.enabled: true`. Only the selected database is deployed. The database
uses its own PVC, so provision a StorageClass or configure the chart's storage
values for your cluster.

To run without a database Pod, set `database.enabled: false`. kubemanager then
uses embedded SQLite, stored under its `/data` hostPath. Label the chosen node
and pin the application to that label in `values-private.yaml`:

```sh
kubectl label node <node-name> kubemanager.io/storage=enabled
```

```yaml
database:
  enabled: false
storage:
  hostPath:
    path: /var/lib/kubemanager
    nodeSelector:
      kubemanager.io/storage: enabled
```

Use one application replica in SQLite mode. Back up the node directory and
keep the node label stable; hostPath data does not move with a rescheduled Pod.

The chart's `image.repository`, `image.tag`, `database.image.repository` and
`database.image.tag` values can be pointed at a private registry instead of
preloading archives. The selected database type determines which database
image values are used.
