# kubemanager

kubemanager 是 Kubernetes 集群管理界面，提供工作负载、节点、网络、存储、Helm、访问控制和集群控制台等功能。项目以 Apache-2.0 许可发布，支持个人部署、Fork、修改和再分发；详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。

## 版本与架构

v0.0.1 的容器镜像同时支持 `linux/amd64` 和 `linux/arm64`：

```text
ghcr.io/carlo-zhang/kubemananger:0.0.1
```

Helm Chart 位于 [`charts/kubemanager`](charts/kubemanager)，发布到 `oci://ghcr.io/carlo-zhang/charts/kubemanager`。GitHub Release 同时提供 Chart 包和包含镜像的 `chart-syner` 离线包。

## Helm 安装

先建立一个不提交到 Git 的 `values.private.yaml`：

```yaml
auth:
  adminUsername: admin
  adminPassword: "替换为至少 12 位的随机密码"
  credentialKey: "替换为长期保存的随机加密密钥"
database:
  enabled: true
  type: postgres # 或 mysql
  auth:
    password: "替换为数据库随机密码"
    # type: mysql 时还需设置 rootPassword
```

替换示例中的密码与密钥后，在固定的 `kubemanager-system` 命名空间安装 Chart：

```sh
helm upgrade --install kubemanager charts/kubemanager \
  --namespace kubemanager-system --create-namespace \
  --values values.private.yaml
```

`database.enabled=true` 时，Chart 根据 `database.type` 部署 PostgreSQL 或 MySQL，并为数据库创建持久卷声明。可通过 `image.repository`、`image.tag`、`database.image.repository` 和 `database.image.tag` 指定镜像。

如果关闭独立数据库，应用改用内嵌 SQLite，不会部署 PostgreSQL 或 MySQL。SQLite 数据写入指定节点的 hostPath，因此先给目标节点打标签，并在私有配置中关闭数据库：

```sh
kubectl label node <节点名> kubemanager.io/storage=enabled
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

此模式应保持单副本，并备份目标节点上的数据目录。完整配置、已有 Secret 的用法和数据库选项见 [Chart 文档](charts/kubemanager/README.md)。

## 离线包与发布

`chart-syner-v0.0.1.tar.gz` 包含 Chart 和应用、PostgreSQL、MySQL 的 AMD64/ARM64 镜像归档。制作与导入方法见 [离线包文档](docs/chart-syner.md)。推送 `v0.0.1` 标签时，GitHub Actions 校验源码与 Chart，构建双架构镜像，并生成 Chart、离线包和 GitHub Release。

## 本地开发

```sh
GOCACHE=/tmp/kubemanager-go-cache go test ./server
```

服务端源码在 `server/`，浏览器资源在 `dist/`。多架构镜像由仓库根目录的 `Dockerfile` 构建；旧的本地 ARM64 可执行文件不属于源码或发布内容。`k8s/` 中的清单是早期部署示例，新的部署推荐使用 Helm Chart。
