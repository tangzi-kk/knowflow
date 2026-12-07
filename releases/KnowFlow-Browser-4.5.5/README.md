# KnowFlow 4.5.5

这个目录只保留两类文件：

- `KnowFlow-Browser-4.5.5/`：可直接在 Chrome「加载已解压的扩展」中选择的构建产物，当前已更新到最新修复版本。
- `../KnowFlow-4.5.5-source/`：带 Git 的源码工作目录，基于 GitHub `main`，是后续修改和构建的唯一入口。

源码仓库：[tangzi-kk/knowflow](https://github.com/tangzi-kk/knowflow)

构建产物由源码目录的 `extension/dist/` 生成。修改后先通过仓库测试和构建，再更新本目录的解压扩展；不要直接修改构建产物里的 JavaScript 文件。
