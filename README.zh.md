# dsh-update-check

> 基于 [darianzes/dsh-plugin-update-hub](https://github.com/darianzes/dsh-plugin-update-hub) 修改（MIT），感谢原作者。

给 DeepSeek Harness（DSH）已安装插件做**版本与兼容性检查**的插件：显示当前 DSH 版本和每个插件支持的 DSH 范围，并默认帮你选中兼容当前 DSH 的最新插件版本。

## 安装（命令行）

```sh
# 机器上还没有 DSH 命令行时，先装一次（需要 Node ≥ 22.13）
npm i -g @deepseek-ai/dsh

# 把插件装进你启动用的 profile（web 换成你实际用的名字）
dsh plugin --profile web add github:qingpingwan/dsh-update-check
```

装好后重启 DSH，打开网页端：侧边栏出现 **插件和更新**，进入后切到 **插件更新** 标签即可。

更新本插件自身：

```sh
dsh plugin --profile web add github:qingpingwan/dsh-update-check
```

> 桌面版的 `desktop` profile 由应用独占，命令行不能管理；请在应用内 插件 → 发现 中添加，或让 agent 代为安装。

## 它做什么（很简单）

只列出**第三方插件**（内置插件随 DSH 发行、不能单独升级，已自动排除）。打开「插件更新」标签即可看到上次检查结果，无需等待重新检查：

1. **当前版本支持的 DSH 上限** — 每行直接显示「最高支持 DSH x.y.z」，多条件 `||` 范围折叠成一句；点「详情」展开完整范围表达式与来源。
2. **每个可更新版本的 DSH 范围** — 版本下拉里同时标注「兼容当前 DSH / 不兼容当前 DSH」和具体支持范围。
3. **当前 DSH 版本** — 顶部显示当前 DSH 版本，方便对照候选版本的兼容范围。
4. **默认选兼容的最新版** — 下拉默认选中「兼容当前 DSH」的最新版本（标「推荐」），而不是盲目选最新；全部候选都不兼容时不预选，提醒你手动决定。
5. **结果缓存** — 上次检查结果保存在本地，重开面板直接显示；仅在结果缺失或超过 6 小时才自动重新检查，也可随时点「检查更新」手动刷新。
6. **批量更新** — 「批量更新 (N)」把当前筛选下所有可升级插件按默认目标排入队列，逐个安装并实时显示进度；队列只存内存，重启即清空。
7. 支持搜索、分页（10/20/50）；Git/link 安装的插件会标注且不提供升级。

更新时由 DSH 官方插件管理器先停用并卸载旧版本，再安装新版本。启用热更新时不能对同一插件直接覆盖安装，否则旧插件未卸载会导致重复注册；安装失败时管理器会尝试恢复旧版本。

本插件自身对 DSH 版本**不设上限**（`engines.dsh: "*"`）。

## 开发

```sh
npm test   # 宿主路由 / semver 范围引擎 / 客户端渲染冒烟测试，无外部依赖
```

## License

MIT（含上游 dsh-plugin-update-hub 的 MIT 许可，见 [LICENSE](LICENSE)）