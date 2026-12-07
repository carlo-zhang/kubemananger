# chart-syner offline bundle

`chart-syner-v0.0.1.tar.gz` contains the kubemanager Helm chart and the images
needed by either built-in database choice. It includes separate `linux/amd64`
and `linux/arm64` archives for kubemanager, PostgreSQL and MySQL. Import the
matching architecture on **every node** where an application or database Pod
may run. The two database images are bundled even though one install uses only
one of them.

## Create the bundle

Run after publishing the multi-platform kubemanager image:

```sh
scripts/build-chart-syner.sh \
  --version 0.0.1 \
  --chart-dir charts/kubemanager \
  --output-dir dist/chart-syner-v0.0.1 \
  --app-image ghcr.io/carlo-zhang/kubemananger:0.0.1 \
  --postgres-image postgres:16-alpine \
  --mysql-image mysql:8.4
```

The script needs Python 3, Helm 3, Docker and a Docker daemon supporting
`docker image save --platform` (API 1.48 or newer). It pulls each image for
both architectures, packages the chart, writes `MANIFEST.json` and
`SHA256SUMS`, and creates `dist/chart-syner-v0.0.1.tar.gz`. It refuses to
overwrite an existing output so an earlier bundle is not silently replaced.

The bundle has this layout:

```text
chart-syner-v0.0.1/
  charts/kubemanager-0.0.1.tgz
  images/linux-amd64/{kubemanager,postgres,mysql}.tar.gz
  images/linux-arm64/{kubemanager,postgres,mysql}.tar.gz
  MANIFEST.json
  SHA256SUMS
  README.md
```

## Verify and import

Unpack and verify on the receiving machine:

```sh
tar -xzf chart-syner-v0.0.1.tar.gz
cd chart-syner-v0.0.1
sha256sum -c SHA256SUMS
```

On an `amd64` node using Docker, import `images/linux-amd64`; use
`images/linux-arm64` on an ARM node:

```sh
arch=$(uname -m)
case "$arch" in
  x86_64) arch=amd64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) echo "unsupported architecture: $arch" >&2; exit 1 ;;
esac
for image in "images/linux-${arch}"/*.tar.gz; do docker load -i "$image"; done
```

For a Kubernetes node whose runtime is containerd, import into its `k8s.io`
namespace instead:

```sh
for image in "images/linux-${arch}"/*.tar.gz; do
  gzip -dc "$image" | sudo ctr -n k8s.io images import -
done
```

The image archives retain their published names and tags. Keep the chart's
image values aligned with `MANIFEST.json` and use `IfNotPresent` or `Never`
pull policy in an isolated cluster.

## Install

First create a values file with strong bootstrap and database credentials, or
reference Kubernetes Secrets as described in the chart's README. Install the
packaged chart using the included image tags:

```sh
helm upgrade --install kubemanager charts/kubemanager-0.0.1.tgz \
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
