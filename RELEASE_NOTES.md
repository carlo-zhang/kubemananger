# v0.0.3 Release Notes

本版本在 v0.0.2 的基础上完成了一次完整的界面可读性改造，并把登录页（默认主页）换成全新的 4K 去水印背景图。镜像与 Chart 版本同步升级到 `0.0.3`。

## 主题系统

- **默认主题改为浅色**：`index.html` 的内联脚本与 `namespace-form-v36.js` 的默认逻辑统一为浅色；`localStorage['kubemanager.theme'] === 'dark'` 时才进入深色。
- **登录页默认浅色并作为默认主页**，右上角新增主题切换按钮（浅色显示「◐ 深色」，深色显示「☀ 明亮」），切换后同步写入 `localStorage` 并派发 `kubemanager:themechange` 事件。
- **全面浅色适配**：扫描并修正 60 余处硬编码深色样式，覆盖表单、徽章、状态菜单、删除按钮、详情标签页/指标卡、节点资源进度条、RBAC 表格、存储表、事件表、平台用户/角色表、监控与告警卡片等。终端、日志、代码编辑器、SSH 屏幕等刻意深色组件保持不变。

## 默认背景图

- 去掉原图右下角「豆包 AI 生成」水印，以原始高清细节为底、仅羽化合成去水印区域，超分到 **3840×2160（4K）** 并做带阈值锐化。
- 新增 `dist/default-bg-v79.jpg`（网页用 4K JPEG）与 `dist/default-bg-v79.css`：登录页按主题把卡片放到匹配的明暗半边（浅色靠左、深色靠右并压暗左半），窄屏自动居中并加蒙层。
- 主界面刻意沿用纯色背景，避免左右分割的插画在页面正中留下硬分界线。

## 交互与数据展示

- 「显示列」面板可关闭：新增 `×` 按钮、点击外部关闭、Escape 关闭。
- 修复弹窗内「管理」菜单点击无反应：弹窗里的 `platform-function-menu` 由 `position:fixed` 改回 `position:absolute` 锚定按钮，规避 `backdrop-filter` 造成的层叠上下文命中问题；节点「管理」菜单支持 hover 自动展开。
- Secret 数据项每行新增小眼睛（按需用 `atob` + `TextDecoder` 解码，未点击不把明文写入 DOM）与复制按钮；Secret 编辑弹窗每行支持独立显示/隐藏与复制。
- PVC 容量与申请容量改为带 K8s 二进制单位展示（`1073741824 → 1Gi`、`536870912 → 512Mi`），扩容弹窗的当前值与错误提示同步带单位。
- 修复总览 Warning Events 加载后残留的空状态留白，调整事件行间距、对齐与浅色主题对比度；节点标签和注解弹窗支持按键或值即时检索，筛选仅影响可见行、不影响保存。

## 发布流水线

- chart-syner 离线包继续按架构拆分为两个独立包：`chart-syner-v0.0.3-amd64.tar.gz` / `chart-syner-v0.0.3-arm64.tar.gz`。
- `build_chart_syner.py` 默认版本更新为 `0.0.3`；Chart 文档、离线包文档与 README 同步到 v0.0.3。

## 升级说明

- 应用镜像为 `ghcr.io/carlo-zhang/kubemananger:0.0.3`，OCI Chart 版本同为 `0.0.3`。
- 本次仅提交源码与前端静态资源，**未打 `v0.0.3` 标签、未触发云端构建**；发布时推送 `v0.0.3` tag 或在 Actions 里手动 `workflow_dispatch` 并填 `0.0.3`，流水线会校验 Chart 版本并生成双架构镜像、Chart 包与两个离线包。

---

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
