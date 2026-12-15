# kubemanager

> Kubernetes 集群管理界面 —— 工作负载、节点、网络、存储、Helm、访问控制与集群控制台，集中在一个界面中完成日常运维。

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)
![Version](https://img.shields.io/badge/version-v0.0.7-green.svg)
![Architectures](https://img.shields.io/badge/arch-amd64%20%7C%20arm64-lightgrey.svg)

## 功能特性

- **工作负载** —— 管理集群中的各类工作负载
- **节点** —— 查看与管理集群节点
- **网络** —— 管理集群网络资源
- **存储** —— 管理存储相关资源
- **Helm** —— 管理 Helm 应用
- **访问控制** —— 管理平台访问权限
- **集群控制台** —— 在同一个界面中操作集群
- **[插件中心](docs/plugin-center.md)** —— 按需启用 Helm、集群控制台、多集群管理和 OIDC 身份提供商。没有保存过开关状态的插件默认关闭。

## 目录

- [版本与架构](#版本与架构)
- [快速安装（Helm）](#快速安装helm)
- [数据库选项](#数据库选项)
- [离线包与发布](#离线包与发布)
- [本地开发](#本地开发)
- [许可证](#许可证)

## 版本与架构

当前版本 **v0.0.7**，容器镜像同时支持 `linux/amd64` 与 `linux/arm64`：

```text
ghcr.io/carlo-zhang/kubemananger:0.0.7
```

Helm Chart 位于 [`charts/kubemanager`](charts/kubemanager)，发布至 OCI 仓库：

```text
oci://ghcr.io/carlo-zhang/charts/kubemanager
```

GitHub Release 同时提供 Chart 包与包含镜像的 chart-syner 离线包。

## 快速安装（Helm）

建议将安装固定到 `kubemanager-system` 命名空间。

### 1. 准备私有配置

创建一个**不提交到 Git** 的 `values.private.yaml`：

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
    # rootPassword: "替换为数据库 root 随机密码"
```

> [!IMPORTANT]
> 请替换示例中的全部密码与密钥。`credentialKey` 需要长期保存：一旦丢失，已加密的凭据将无法解密。请把 `values.private.yaml` 加入 `.gitignore`。

### 2. 安装 Chart

```bash
helm upgrade --install kubemanager charts/kubemanager \
  --namespace kubemanager-system --create-namespace \
  --values values.private.yaml
```

安装后可通过以下命令确认状态：

```bash
kubectl get pods -n kubemanager-system
```

## 数据库选项

### 独立数据库（默认）

`database.enabled=true` 时，Chart 会根据 `database.type` 部署 PostgreSQL 或 MySQL，并为其创建持久卷声明（PVC）。

可以通过以下字段指定镜像：

| 用途 | 字段 |
| --- | --- |
| 应用镜像 | `image.repository`、`image.tag` |
| 数据库镜像 | `database.image.repository`、`database.image.tag` |

完整配置项、使用已有 Secret 的方式及其他数据库选项，见 [Chart 文档](charts/kubemanager/README.md)。

### 内嵌 SQLite

关闭独立数据库后，应用改用内嵌 SQLite，不会部署 PostgreSQL 或 MySQL：

```yaml
database:
  enabled: false

storage:
  hostPath:
    path: /var/lib/kubemanager
    nodeSelector:
      kubemanager.io/storage: enabled
```

由于 SQLite 数据写入指定节点的 `hostPath`，需要先为目标节点打标签：

```bash
kubectl label node <节点名> kubemanager.io/storage=enabled
```

> [!WARNING]
> `hostPath` 模式请保持**单副本**，并定期备份目标节点上的 `/var/lib/kubemanager` 数据目录。扩容到多副本会导致数据不一致。

## 离线包与发布

离线包按架构分成两个独立文件，每个都包含 Chart 以及该架构下应用、PostgreSQL、MySQL 的镜像归档：

| 包 | 适用节点 |
| --- | --- |
| `chart-syner-v0.0.7-amd64.tar.gz` | `linux/amd64`（x86_64） |
| `chart-syner-v0.0.7-arm64.tar.gz` | `linux/arm64`（aarch64） |

只需在目标节点导入对应架构的包；混合架构集群则按节点架构分别导入。制作与导入方法见 [离线包文档](docs/chart-syner.md)。

推送 `v0.0.7` 标签时，GitHub Actions 会校验源码与 Chart、构建双架构镜像，并生成 Chart、两个离线包和 GitHub Release。

## 本地开发

服务端源码位于 `server/`，浏览器资源位于 `dist/`。运行服务端测试：

```bash
GOCACHE=/tmp/kubemanager-go-cache go test ./server
```

多架构镜像由仓库根目录的 `Dockerfile` 构建。旧的本地 ARM64 可执行文件不属于源码或发布内容。

`k8s/` 目录中的清单是早期部署示例；新的部署请使用 Helm Chart。

## 许可证

本项目以 [Apache-2.0](LICENSE) 许可发布，支持个人部署、Fork、修改和再分发。详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。
