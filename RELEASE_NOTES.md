# v0.0.2 Release Notes

本版本在 v0.0.1 的基础上改进了文档、发布流水线与浅色主题下的界面可读性。镜像与 Chart 版本同步升级到 `0.0.2`。

## 文档

- 重构 README：按功能特性、版本与架构、快速安装、数据库选项、离线包与发布、本地开发组织，补充安全提示与目录。
- 修正 SQLite 示例：`nodeSelector` 位于 `storage.hostPath.nodeSelector`，与 Chart 模板校验一致。
- Chart 文档与离线包文档同步到 v0.0.2。

## 发布流水线

- chart-syner 离线包按架构拆分为两个独立包：
  - `chart-syner-v0.0.2-amd64.tar.gz`（linux/amd64）
  - `chart-syner-v0.0.2-arm64.tar.gz`（linux/arm64）
- 每个包自包含 Chart、对应架构的应用/PostgreSQL/MySQL 镜像、`MANIFEST.json` 与 `SHA256SUMS`。
- `build_chart_syner.py` 新增 `--architecture`（amd64/arm64/all，默认 all）。
- Release 流水线支持 `workflow_dispatch` 手动触发，便于在不打新 tag 的情况下重新构建产物。
- `SHA256SUMS` 与 Release 资产列表同步为两个包。

## 界面

- 浅色主题可读性修复：
  - Drain 节点等危险操作确认框改为浅红底 + 深红标题 + 灰色正文，替换原先硬编码的深色样式。
  - 节点详情指标卡片数值改为深色加粗、标签调整对比度，解决浅色主题下近白字看不清的问题。
  - 详情行的标签与数值统一字体族与字重，避免等宽字体与正文混杂。
- 新增 `dist/danger-confirm-light-v77.css`，并在 `index.html` 末尾引入。
- 修复总览 Warning Events 加载后残留的空状态留白，调整事件行间距、对齐与浅色主题对比度。
- 节点标签和注解弹窗支持按键或值即时检索；筛选仅改变可见行，不影响保存其他条目。

## 升级说明

- 应用镜像为 `ghcr.io/carlo-zhang/kubemananger:0.0.2`，OCI Chart 版本同为 `0.0.2`。
- v0.0.1 的旧版 `chart-syner-v0.0.1.tar.gz`（双架构混合包）仍保留在 v0.0.1 Release 中。v0.0.2 请使用按架构拆分的两个新包，勿混用。
