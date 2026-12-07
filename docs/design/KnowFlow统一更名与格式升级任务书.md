# 任务书：KnowFlow 统一更名（淘汰 `fs-TB`）与新格式规范工程升级

> **执行仓库**：`/Users/tangtang/Documents/01领域星/插件｜ob插件设计/sync-plugin`（GitHub：`tangzi-kk/knowflow`）  
> **规范依据**：`/Users/tangtang/Documents/04知识星/🧭导引/导引规范架构/知识库规范/知识库 · 规范/知识库命名与目录格式规范.md`  
> **目标版本**：`4.6.0`（或由 `4.5.5` 原位升级，先检查当前工作区未提交改动后再整合）

---

## 一、任务背景与目标

1. **品牌与插件 ID 全端统一为 `KnowFlow` / `knowflow`**：浏览器扩展已叫 `KnowFlow · 知流`，但 Obsidian 插件、构建脚本、测试断言、安装包、Vault 安装目录及部分文档仍残留 `fs-TB`。本次需全端收口为 `knowflow`（显示名 `KnowFlow · 知流` 或 `KnowFlow`）。
2. **格式与附件规范对齐**：将代码层重命名规则与知识库最新《知识库命名与目录格式规范》对齐（` · ` 与 `｜` 分隔符、循环剥离冗余编码、单容器顺排、`_assets` 白名单与附件隔离）。

---

## 二、硬性约束（执行前必读）

1. **保护现存运行配置（零丢 Token）**：部署/迁移 Obsidian 插件目录时，**必须完整保留**用户原 `.obsidian/plugins/fs-TB/data.json`（含 `syncToken`、端口、`spaceId` 等），迁移至 `.obsidian/plugins/knowflow/data.json`，并同步更新 `.obsidian/community-plugins.json`（将 `"fs-TB"` 替换为 `"knowflow"`）。
2. **保护已有未提交工作区**：当前 `sync-plugin` 仓库存在未提交改动（`CHANGELOG.md`、`README.md`、`SPEC.md`、`packages/ob-plugin/src/*` 等），**严禁执行 `git reset --hard` 或丢弃现有代码**。
3. **Git 推送与跨机部署边界**：本地验证通过后可做本地 `git commit`，**执行 `git push` 或修改 GitHub 远端/Release、以及通过 SSH 覆盖 Mac mini vault 前必须停下请用户确认**。
4. **敏感信息不入库**：`data.json`、`syncToken`、飞书凭据严禁提交到 Git 或写进文档。

---

## 三、任务拆解清单

### 阶段 1：Obsidian 插件代码与构建链路全量更名为 `knowflow`

1. **Manifest 与包标识**：
   - `packages/ob-plugin/manifest.json`：`"id": "knowflow"`，`"name": "KnowFlow"`（或 `"KnowFlow · 知流"`，与浏览器扩展 `extension/manifest.json` 保持统一），更新 `description`。
   - 检查 `packages/ob-plugin/package.json`、`extension/manifest.json` 及 `packages/shared/` 确保命名统一。
2. **源码日志与运行时路径**：
   - 检索并替换以下文件中的 `[fs-TB]` 日志前缀与 `.obsidian/plugins/fs-TB` 路径引用为 `[KnowFlow]` / `.obsidian/plugins/knowflow`：
     - `packages/ob-plugin/src/main.ts`
     - `packages/ob-plugin/src/dictionary.ts`
     - `packages/ob-plugin/src/encodingWorkflow.ts`
     - `packages/ob-plugin/src/tombstoneRegistry.ts`
     - `packages/ob-plugin/src/folderEncodingUi.ts`、`settingsTab.ts` 等界面文案
3. **构建与打包脚本**：
   - `scripts/package-release.mjs`：输出目录与压缩包名从 `fs-TB` / `fs-TB-Obsidian-${version}.zip` 改为 `knowflow` / `KnowFlow-Obsidian-${version}.zip`（确认是否同步更新 `scripts/generate-artifact-manifest.mjs` 与 `scripts/version-consistency-test.mjs`）。
   - `scripts/staging-vault-smoke.mjs`：冒烟校验路径改为 `.obsidian/plugins/knowflow`，`manifest.id === 'knowflow'`。
4. **测试断言对齐**：
   - 更新 `packages/ob-plugin/tests/settingsMigration.test.mjs`、`vaultStructure.test.mjs`、`bundleParity.test.mjs` 中的 `fs-TB` 断言为 `knowflow` / `[KnowFlow]`。
   - 新增「旧目录兼容迁移提示或自动迁移」测试（如有保留兼容逻辑）。
5. **文档与版本索引**：
   - 更新 `README.md`、`SPEC.md`、`VERSION_INDEX.md`、`CHANGELOG.md` 安装说明与路径为 `knowflow`（历史版本归档记录注明“旧版名 `fs-TB`”即可，不篡改历史 SHA256 记录）。

### 阶段 2：重命名与附件处理对齐《知识库命名与目录格式规范》

对照 `/Users/tangtang/Documents/04知识星/🧭导引/导引规范架构/知识库规范/知识库 · 规范/知识库命名与目录格式规范.md`，改造编码/重命名模块（涉及 `packages/ob-plugin/src/folderEncodingUi.ts`、`encodingWorkflow.ts`、`deduplication.ts`、`vaultStructure.ts`）：

1. **分隔符规范化**：
   - 输出格式统一为 `<短编码> · <领域分类>｜<核心主题>[.md]`；
   - 编号与汉字间保留 ` · `，汉字分类与汉字主题之间全部清洗为 `｜`，禁止叠加多层 ` · `。
2. **循环剥离冗余编码前缀**：
   - 修复当前仅剥离单层 `^[SXLZQJD]\d{2}\s*·\s*` 的正则，改为循环剥离所有历史残留前缀（如 `D01 · Z183 · ...`、`Z02 · J15.a1 · ...`）。
3. **单容器统一顺排与同级单篇纳管（可配置开关）**：
   - 在 `0️⃣输入` 的各 L2 容器下支持统一按 `S01, S02, S03 ...` 连续顺排（不再在输入区混排跳号，且把直接挂在 L2 下的单篇 `.md` 纳入连续号池）。
4. **`_assets` 白名单与附件扩展名还原**：
   - 任何目录编码/批量重命名流程必须硬跳过 `_assets` 及所有 `.*` 隐藏目录（严禁出现 `S01 · _assets`）；
   - 笔记重命名或迁移时，检测并联动移动/更新对应 `_assets/<笔记>/` 引用；
   - 飞书同步拉取图片附件时，按真实图片 MIME 写入 `.png` / `.jpg` / `.webp` 扩展名，避免默认落为 `.bin`。

### 阶段 3：验证与双端部署清单

1. **仓库全量测试与构建**：
   ```bash
   cd "/Users/tangtang/Documents/01领域星/插件｜ob插件设计/sync-plugin"
   npm test
   npm run build
   npm run release:verify
   ```
   必须全部退出码 `0`，无跳过、无报错。
2. **本机（MacBook）插件迁移（需保留 `data.json`）**：
   - 先备份 `/Users/tangtang/Documents/04知识星/.obsidian/plugins/fs-TB/data.json`
   - 安装新构建产物到 `/Users/tangtang/Documents/04知识星/.obsidian/plugins/knowflow/` 并还原 `data.json`
   - 更新 `/Users/tangtang/Documents/04知识星/.obsidian/community-plugins.json`（`"fs-TB"` → `"knowflow"`）
   - 移除旧 `.obsidian/plugins/fs-TB/` 目录后用 Obsidian 启动或端口健康检查验证加载正常
3. **待用户确认后执行项（阻断点）**：
   - `git commit` & `git push` 到 `github.com/tangzi-kk/knowflow`（确认是否顺带更新 GitHub 仓库描述/Release 资产）
   - 同步安装到 Mac mini 知识库插件目录与更新 `06_Mac/MEMORY（唯一）` 专题页（需 Mac mini 在线且用户确认）

---

## 四、验收标准

- [ ] `grep -rn "fs-TB" packages/ extension/ scripts/`（排除历史 `releases/` 与历史 `CHANGELOG` 快照）返回 **0** 处源码/测试/脚本残留。
- [ ] `npm test && npm run build && npm run release:verify` 全绿通过。
- [ ] 本机 Obsidian 插件目录切为 `.obsidian/plugins/knowflow`，`data.json` 保留完整，本地 HTTP 端口与浏览器扩展 `KnowFlow · 知流` 联调正常。
- [ ] `04知识星` 测试文档实测自动编码产出 `S01 · 分类｜主题` 格式，且 `_assets` 不被加前缀。
