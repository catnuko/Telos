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

## 怎么同步上游

本机 `git` 直连 github.com 不稳定，推荐按 tarball 覆盖：

```bash
curl -L https://codeload.github.com/microsoft/FreeHand/tar.gz/refs/heads/main -o freehand.tar.gz
tar -xzf freehand.tar.gz
# 用 FreeHand-main/ 覆盖 freehand/，再删掉 .github/
```

改动尽量写在 `freehand/` 之内并单独提交，这样以后再覆盖上游时冲突面最小。
