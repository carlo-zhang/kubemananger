# v0.0.7 Release Notes

## 升级提示

升级前请确认本地管理员可以登录，并备份平台数据库。已有插件开关记录会保留。**没有开关记录的 Helm、集群控制台、多集群管理和身份提供商默认关闭**。升级后如缺少入口，请到「平台管理 → 插件中心」重新启用。停用多集群管理会切回本地集群，停用身份提供商会撤销外部登录会话。

## 本次更新

- 新增插件中心，统一管理四个内置扩展的菜单与服务端访问。
- 支持 OIDC 授权码登录、PKCE 和外部组到平台用户组的映射。保留本地账号登录。配置步骤见 [插件中心文档](https://github.com/carlo-zhang/kubemananger/blob/v0.0.7/docs/plugin-center.md)。
- 缓存集群节点健康摘要，合并并发探测，减少远程集群的重复请求。
- 工作负载和节点支持同时按运行状态与关键词过滤。操作审计与归档改用单框检索。统一列表分页，每页条数放在右下角。
- 合并首页静态资源并按内容生成缓存地址，首页脚本和样式请求从 168 个降至 17 个。

## 安装与下载

- 镜像 `ghcr.io/carlo-zhang/kubemananger:0.0.7` 支持 Linux AMD64 和 ARM64。
- Helm Chart 为 `kubemanager-0.0.7.tgz`。
- 离线安装请按节点架构选择 `chart-syner-v0.0.7-amd64.tar.gz` 或 `chart-syner-v0.0.7-arm64.tar.gz`，使用 `SHA256SUMS` 校验。

# v0.0.6 Release Notes

本版本把 v0.0.5 发布后累积的多轮优化统一打包发布：Helm 应用信息展示增强、安装失败 Release 可见与可卸载、多集群 Helm 读取可靠性修复，以及界面一致性优化。Chart / 镜像 / 文档 / 构建脚本版本同步升级到 `0.0.6`。v0.0.5 及更早的 Release 与资产保持原样，未删除、未覆盖。

## Helm 应用：更多信息、全状态可见与失败可卸载

- **全状态可见**：`helm list -A -o json` 增加 `--all`。此前 Helm 默认只返回 `deployed` 与 `failed`，`pending-install` / `pending-upgrade` / `pending-rollback` / `uninstalling` 等安装失败或卡住的 Release 被静默过滤。状态筛选下拉同步补齐 11 种状态。
- **失败状态可卸载**：`DELETE /api/helm` 支持 `force=1`（`helm uninstall --no-hooks`）。失败 / pending 的 Release 从未跑完生命周期 Hooks，普通卸载容易挂起；列表与详情弹窗对这类 Release 显示「强制卸载」，并改用 `helmLoad()` 刷新列表。
- **列表信息**：新增「Chart 版本」列（9 列），Release 副标题显示 Chart 名，更新时间增加相对时间，失败行醒目标记。
- **详情弹窗**：页签从 5 个扩到 8 个（概览 / 资源 / Chart 信息 / Values / 计算值 / Manifest / 历史与回滚 / Notes），把后端 `helm status --show-resources -o json` 已返回但此前未展示的数据全部展开：
  - 概览 14 项（状态、Revision、命名空间、Chart 名/版本、应用版本、Chart API、KubeVersion、首次/最后部署、资源数、Hooks 数、Revision 历史）；
  - 失败横幅与「状态说明 / 失败原因」；
  - 资源清单表格 + 原始 `--show-resources` 输出；
  - Chart 元数据（摘要、主页、关键字、源码、维护者、依赖、已弃用、Release Labels）与 Hooks 列表；
  - 「计算值」页签展示 `status.config`（Chart 默认值与用户 Values 合并后的实际生效配置）。

## 多集群 Helm 读取可靠性

- 根因：`runForRequestTimeout()` 用 `CombinedOutput()` 合并 stdout/stderr，而 Helm 的 JSON 只在 stdout、权限与连接警告全在 stderr。kubeconfig 权限不同（挂载 Secret 0644 vs 切换后落盘 0600）会让部分集群返回被警告污染的「JSON」，前端静默失败、列表永远停在「正在读取」。
- 新增 `runForRequestSeparated()` / `runHelmForRequest()`：所有按请求执行的 Helm 命令统一分离 stdout 与 stderr，失败时把 Helm 原始错误返回前端；前者支持 stdin，供安装/升级传递 Values。
- `/api/helm` GET 增加 `helmListPayload()` 校验输出必须是 JSON 数组；`/api/helm`、`/api/helm-release`、`/api/helm/catalog/*` 全部改为干净的 Helm 执行路径。
- 前端 `helmLoad()` 校验返回必须是数组；失败时列表区显示当前集群 ID、Helm 原始错误与排查建议；0 个 Release 时显示「当前集群未发现 Helm 3 Release」，不再静默空白。

## 界面一致性

- 用户组从卡片网格改为与其他模块一致的 `resource-table` 表格（用户组/说明、绑定角色、成员、授权范围、操作），组权限 decorate 兼容表格行。
- Helm 商店筛选栏补齐浅色配色，搜索框改为主列放大（`minmax(320px,1fr)`），空状态补充「先添加同步仓库 / 已安装 Release 在 Helm 应用查看」引导。
- 新增诊断块与详情扩展信息的浅色/深色适配。

## 验证

- `go test ./server/...` 通过（含 `TestRunForRequestSeparated`、`TestRunForRequestSeparatedStdin`、`TestHelmListPayload`）。
- 8 个改动 JS `node --check` 通过；CSS 括号配对通过；`index.html` 167 个资源引用零缺失（74 CSS / 92 JS）。
- 无头 Chrome 加载全部 74 个真实 CSS 生成浅色/深色截图，确认 9 列列表、失败状态行、8 页签详情弹窗、资源表与元数据网格无重叠错位。
- Helm lint 与 postgres / mysql / sqlite 三种数据库模式渲染通过。

---

# v0.0.5 Release Notes

本版本把 v0.0.4 发布后累积在 `main` 上的改动统一打包发布：Chart / 镜像 / 文档 / 构建脚本版本同步升级到 `0.0.5`，源码与前端资源提交并推送到 `main` 后打 `v0.0.5` tag，由 GitHub Actions 完成云端构建与发布。v0.0.4 Release 及其资产保持原样，未删除、未覆盖。

## 性能：登录页刷新 / 首屏加载

- 重写 `server/main.go` 的 `static()`：为静态资源生成内容 SHA1 `ETag`，命中 `If-None-Match` 直接返回 `304 Not Modified`；对文本类且不小于 1KB 的资源按 `Accept-Encoding` 提供 gzip（尊重 `q=0`、带 `Vary: Accept-Encoding`、压缩结果缓存），并支持 `HEAD`。
- 分级缓存：`index.html` 使用 `no-cache` 保证更新可见；`-vNN.js/css/jpg` 这类内容变即改名的版本化资源使用 `max-age=31536000, immutable`；其余未版本化资源 600 秒。SPA fallback 的 `Content-Type` 同步修正。
- **刻意没有**给 `index.html` 里的 92 个脚本批量加 `defer` / `async`：大量增量脚本依赖按顺序覆盖全局变量（`module`、`renderConfigRows` 等），改加载方式会破坏覆盖链。收益改由后端缓存与压缩获得。

## 审计

- 补齐用户组操作的审计映射：`/api/platform-groups` 的 POST / PUT / PATCH / DELETE 分别记录为 `platform-group.create` / `update` / `delete`，其余为 `manage`；审计详情资源类型固定为 `PlatformUserGroup`，更新/删除时优先取 query 中的 `id` 作为资源名。
- 前端补上对应的中文操作标签与 `platformusergroup → 用户组` 资源类型标签，解决「绑定用户组 / 权限 / 更新用户组 没有被审计」及详情显示英文的问题。
- 审计页「筛选条件」由折叠浮层改为**平铺工具栏**，与其他模块一致：新增 `audit-filter-inline-v84.css/js`，用纯 CSS 把 `<details>` 转成 inline flex-wrap 布局，配套脚本用 busy guard 保持展开状态，不引入新的 MutationObserver 死循环。

## 界面一致性

- **事件中心类型重复**：把独立的「类型」下拉合并进检索控件，删掉后面的第二个类型下拉；检索框改用 `workload-combined-search` 类名，阻止全局组合检索再注入一份「类型」。选择类型后仍可继续输入关键字做模糊检索，两者按 AND 生效。
- **工具栏统一**：新增 `ui-consistency-v85.css`，计数信息留在左侧，「刷新 / 清空 / 新建」按固定顺序一起靠右；用户组、身份提供商、事件中心等页面统一。
- **配置映射行操作**：「管理」文字按钮改为 30×28 的三点 ⋮ 触发器，保留原有下拉交互，与命名空间等模块一致。
- **Secret 详情数据项**：由同一行网格改为上下逻辑（键在上、值在下），眼睛与复制按钮固定在行最右侧并垂直居中，补齐深色主题下的按钮配色。

## 数据与登录

- **创建时间列显示 `—`**：`compactConfigInventory()` 现在把 kubectl 默认 Table 输出的 AGE 列反推为 `metadata.creationTimestamp`（RFC3339），同时保留 `metadata.age`。仍使用原来的 Table 查询，不会把 ConfigMap / Secret 的值读进服务端进程。
- **首次打开登录页误报红框**：`platform-users-v58.js` 增加「会话曾建立」标志。从未登录成功时的首屏 401 / 网络错误不再显示「登录已失效，请重新登录」；真实会话过期仍正常提示，主动退出或已弹出失效提示后标志复位，避免并发 401 重复弹框。

## 校验状态

- `go test ./server/...` 通过，新增 `TestStaticAssetCachingAndCompression`、`TestKubectlAgeToTimestamp` 及用户组审计映射用例。
- 改动的 6 个 JS 全部通过 `node --check`；新增 CSS 括号配对通过；`index.html` 共 165 个资源引用零缺失（72 CSS / 92 JS）。
- 用无头 Chrome 生成浅色 / 深色最小测试页截图，确认工具栏靠右、三点菜单、Secret 上下布局、事件组合检索均无重叠错位。

## 改动文件清单（9 修改 + 3 新增）

修改：`server/main.go`、`server/main_test.go`、`server/audit.go`、`server/audit_test.go`、`dist/index.html`、`dist/audit-persistence-v60.js`、`dist/events-v32.js`、`dist/resource-consistency-v56.js`、`dist/platform-users-v58.js`

新增：`dist/audit-filter-inline-v84.css`、`dist/audit-filter-inline-v84.js`、`dist/ui-consistency-v85.css`

版本同步：`charts/kubemanager/Chart.yaml`、`charts/kubemanager/values.yaml`、`charts/kubemanager/README.md`、`charts/kubemanager/templates/_helpers.tpl`、`docs/chart-syner.md`、`scripts/build_chart_syner.py`、`README.md`、`RELEASE_NOTES.md`

## 已知取舍

创建时间由 kubectl 的 AGE 列反推，旧对象只有**天级精度**（例如 `20d` 显示为 20 天前的当前时刻）。若要精确到秒，需改用 `custom-columns` / `go-template` 查询，这会把 Secret 值传进 kubectl 客户端进程，改变原代码刻意设置的安全边界；本次未擅自调整，待确认后再决定。

## 升级说明

- 应用镜像为 `ghcr.io/carlo-zhang/kubemananger:0.0.5`，OCI Chart 版本同为 `0.0.5`。
- 离线包为 `chart-syner-v0.0.5-amd64.tar.gz` 与 `chart-syner-v0.0.5-arm64.tar.gz`，按节点架构分别导入。
- 本版本无数据库结构变更，也无破坏性配置变更。

---

# v0.0.4 Release Notes

本版本源码与前端资源已提交并推送到 `main`。Chart / 文档 / 构建脚本版本已同步升级到 `0.0.4`。
`v0.0.4` tag 已打并由 GitHub Actions 完成云端构建与发布。此处后续追加的页面卡死热修复仅提交到 `main`，**未打新 tag、未重新构建发布**，待验证后再决定。

本版本在 v0.0.3 基础上继续完善权限体系、界面一致性与兼容性，并修复若干功能问题。

## 用户组权限

- 用户组支持配置**集群 / 命名空间授权范围**（只读 / 可写）与 **RBAC 角色模板**，随组一起保存，用户组卡片显示授权数量。
- 组成员登录时继承授权范围：与个人授权取并集，同一范围取较高权限（可写 > 只读）。
- 后端新增 `group_permissions.go` 与两张表，`platform_groups.go` 负责读写与级联清理。
- **注意**：RBAC 模板仅保存配置并回显，未展开为成员在 K8s 集群的真实 RoleBinding，界面已明确提示。

## 功能修复

- 修复编辑当前登录用户后被迫退出登录：更新用户时保留发起请求的会话，其他会话仍立即失效。
- 版本号不再写死：构建时通过 `VERSION` 参数以 `-ldflags -X main.buildVersion` 注入，`/api/system` 返回真实版本，界面两处卡片随镜像 tag 变化。
- 命名空间详情弹窗标签与注解拆分为独立编辑器，支持增删并一键保存；修复「正在读取命名空间策略…」常驻问题。
- 命名空间列表「管理」按钮改为三点菜单（详情 / YAML / 删除）。
- 审计详情新增「操作上下文」区块（源 IP、命名空间、目标集群、具体资源、详细操作、HTTP 请求）；修复浅色下「执行结果」变成绿色块的问题；应用筛选后面板保持展开。

## 界面与兼容性

- 登录页固定浅色画面，移除右上角主题切换按钮（应用内顶栏切换保留）。
- 修复侧边栏浅色主题导航文字与图标过淡、展开分组背景不协调的问题。
- 浏览器兼容：新增条件式回退样式，覆盖不支持 `dvh` / `color-mix()` / `:has()` 的浏览器（Chrome/Edge/Firefox 近 3 年、Safari 16+），现代浏览器不受影响。
- **紧急修复：页面卡死**。根因是多个 `MutationObserver` 互相触发死循环：`login-light-v80.js` 删除登录主题按钮，而 `workload-column-v78.js` 的 observer 又立即重新注入，来回震荡占满主线程；另有 `namespace-menu-v81.js` / `group-permissions-v83.js` 的 observer 修改 DOM 时触发自身。修复：登录按钮改为纯 CSS 隐藏（不再用 JS 删除），另外两处加 busy 重入保护。

## 发布前需确认

1. **RBAC 组绑定范围**：当前仅存配置、未真正下发到 K8s；如需组级自动下发 RoleBinding，需追加展开逻辑（涉及成员增删双向同步）。
2. **数据库迁移**：新增两张表，升级时由启动迁移自动创建；无可回滚的降级脚本。
3. **无头浏览器验证**：本轮受环境限制未能截图，改动通过语法检查、`go test` 与资源引用校验。
4. **构建与发布**：确认后推送 `v0.0.4` tag，GitHub Actions 会校验 Chart 版本并生成双架构镜像、Chart 包与两个离线包。

### 待合并文件清单（9 修改 + 14 新增）

修改：`.github/workflows/release.yml`、`Dockerfile`、`RELEASE_NOTES.md`、`dist/index.html`、`dist/platform-polish-v65.js`、`server/auth.go`、`server/main.go`、`server/platform_groups.go`、`server/platform_roles.go`

新增：
- 后端：`server/group_permissions.go`
- 登录页：`dist/login-light-v80.css`、`dist/login-light-v80.js`
- 命名空间：`dist/namespace-detail-v81.css/js`、`dist/namespace-menu-v81.css/js`
- 审计：`dist/audit-detail-v81.css/js`、`dist/audit-filter-v81.js`
- 兼容与主题：`dist/browser-compat-v82.css`、`dist/sidebar-light-v83.css`
- 用户组权限：`dist/group-permissions-v83.css/js`

校验状态：全部 JS 通过 `node --check`；`go test ./server` 通过；`index.html` 共 161 个 css/js 引用无缺失；CSS 括号平衡。

---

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
- v0.0.3 已打 tag 并由 GitHub Actions 完成云端构建，Release 包含双架构镜像、Chart 包与两个离线包。
- 本版本发布后新增的改动见上方 v0.0.4（待合并）。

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
