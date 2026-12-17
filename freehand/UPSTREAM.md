# FreeHand（上游镜像）

这个目录不是 Telos 的代码，是 [microsoft/FreeHand](https://github.com/microsoft/FreeHand) 的快照，
放在这里作为开发基座：同一棵树里既能对照上游，又能在 `dev` 分支上直接改。

| 项 | 值 |
| --- | --- |
| 上游 | https://github.com/microsoft/FreeHand |
| 分支 | `main` |
| 提交 | `ee2e106f0b998cc4c8ed27fa0615e4aa757686af`（2026-12-09） |
| 抓取时间 | 2026-12-10 |
| 抓取方式 | `codeload.github.com` 的 tarball 解包（本机 `git clone` 到 github.com:443 时通时不通） |
| 许可 | MIT，Copyright (c) Microsoft Corporation（见 `LICENSE`、`THIRD_PARTY_NOTICES.md`） |

## 与上游的差异

- 去掉了 `.github/`：那是上游自己的 CI 与 issue 模板，workflow 里的路径都相对仓库根，
  放进子目录只会误导，也不会在这里被触发。
- 除此之外是原样快照，包括 `pyproject.toml`（发行名 `freehand-ai`）、`uv.lock`、`install.sh`、`docs/`、`tests/`。

## 怎么跑

```bash
cd freehand
uv sync                 # 或 pip install -e .
uv run freehand         # CLI；--help 看子命令
```

## 与本地扩展的边界

`freehand/` 是上游快照，只保留少量必要的兼容补丁；Telos 和 Freehand 的额外集成不得直接散落进上游文件。本地扩展由根目录 `patches/freehand/` 下的补丁序列管理，按顺序应用、逐个审阅，可对新上游版本重放并报告冲突：

| 补丁 | 内容 |
| --- | --- |
| `0001-optional-tool-plugins.patch` | 插件加载器（`runtime/plugins.py`）、模型侧接入与示例插件 |
| `0002-mobile-ui-adaptation.patch` | 手机适配：软键盘不遮挡输入框、安全区、触控热区与字号 |

上游工作流目录 `.github/` 有意排除。

当前锁定的上游提交和归档 SHA-256 见根目录 `freehand-upstream.lock.json`。

## 怎么核验与跟进上游

```bash
# 检查锁定上游、补丁能否重放，且重放结果与工作区插件代码一致
python3 scripts/freehand_sync.py --check

# 为一个明确的完整 commit SHA 下载上游并在临时目录重放补丁；不会覆盖工作区
python3 scripts/freehand_sync.py --prepare <40-character-commit-sha>

# 当有意修改本地扩展后，从锁定基线重新生成补丁序列
python3 scripts/freehand_sync.py --refresh-patch
```

`--prepare` 会保留生成的临时目录，并输出新上游提交、归档校验值和路径，便于先跑测试、比对差异后再由维护者集成；不会自动覆盖 `freehand/`、切换分支或改写历史。若补丁冲突，命令会失败并显示冲突文件，不会跳过补丁继续更新。同步后人工核对许可证、运行 Freehand 离线测试，再更新锁文件与快照；不要把浮动的 `main` tarball 直接覆盖到工作区。
