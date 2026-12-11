# 故障档案（INCIDENTS）

规则：每出现一次「线上/安装包级」问题，就在这里补一条。固定五段：**现象 → 根因 → 修复 → 验证 → 回滚点**。
以后排查先搜这里的关键词（报错原文、文件名、端口），别从零猜。

---

## INC-2026-12-11-01 · Mac 构建上传失败：release not found（tag 输入默认值过期）

- **现象**：v0.3.21 的 build-mac 构建成功但「Upload to release」步失败，日志显示 `uploading mac artifacts to v0.2.6` → `release not found`；rerun-failed-jobs 重试也必然失败。
- **根因**：[build-mac.yml](../.github/workflows/build-mac.yml) 的 `workflow_dispatch` 输入 `tag` 的默认值写死为 `'v0.2.6'`（老版本遗留）。重新触发时未显式传 inputs，GitHub 落到过期默认值，去找 v0.2.6 的 Release（已删）。且 rerun 复用原始 run 的输入，重试无意义。
- **修复**：重新 dispatch 时显式传 `{"ref":"v0.3.21","inputs":{"tag":"v0.3.21"}}`，构建+上传全流程成功，8 件资产齐全。
- **验证**：run 48705929180 成功；Release v0.3.21 资产 API 核对 8 件（Windows 3 + mac 5）。
- **回滚点**：无（仅发布流程操作）。遗留：workflow 默认值仍是 v0.2.6，发版触发时必须显式传 tag。

## INC-2026-12-07-04 · 客户端市场地址默认空，别的用户看不到市场

- **现象**：老板说"只有我自己能用，别的用户怎么办"。
- **根因**：`pluginMarketUrl` 默认值是空字符串，市场 tab 直接报没配置；插件只能靠打进安装包分发。
- **修复**：新增 `OFFICIAL_MARKET_URL` 常量，`baseUrl` 在设置为空时兜底到官方市场；市场包改成扁平文件名（`<id>-<ver>.bundle.json`），同一份产物既能被自建静态服务读取，也能作为 Release 资产。
- **验证**：公网 `http://43.139.206.9:8787/health` → ok；`/api/plugins` 15 个；下载包 sha256 与 index 一致；客户端 `verify-market` 安装成功。
- **回滚点**：`v0.2.20`（市场地址仍需手填）。

---

## INC-2026-12-07-03 · 市场 zip 在 Linux 解压后目录结构损坏

- **现象**：`unzip` 报警告 "appears to use backslashes as path separators"，服务器上出现 `public\xxx.bundle.json` 这种单文件。
- **根因**：Windows 的 `Compress-Archive` 生成的 zip 条目用反斜杠，Linux `unzip` 不认。
- **修复**：交付物新增 tar.gz（`tar -czf`，路径一律正斜杠），Linux 部署统一用 tar.gz；zip 仅留给 Windows 本地。
- **验证**：`tar -xzf` 后 `ls` 为 `install.sh / nginx.conf.example / public / server.mjs`，服务正常启动。
- **回滚点**：无（仅交付物格式变化）。

---

## INC-2026-12-07-02 · 安装位置违反「不动其他服务」

- **现象**：老板指出市场被装到 `/opt/botstudio-market`，要求放 home 下、不能碰其他服务。
- **根因**：`install.sh` 默认 `APP_DIR=/opt/...` 且创建了 `botmarket` 系统用户；服务器上已有 nginx 与其他站点。
- **修复**：默认改为 `<当前用户 home>/botstudio-market`；服务以当前用户运行；只监听 8787；**不写任何 nginx 配置**；重装不覆盖已发布插件；迁移脚本把 `/opt` 数据搬到 `/root` 后删除旧目录。
- **验证**：`/root/botstudio-market` 下 15 个插件、`systemctl is-active` = active、`/health` = ok；`/opt/botstudio-market` 已不存在；nginx 进程与配置未被改动。
- **回滚点**：`v0.2.20` 的 `server/plugin-market`（旧默认 `/opt`）。

---

## INC-2026-12-07-01 · Windows 更新包 404（latest.yml 文件名不匹配）

- **现象**：自动更新下载失败，`latest.yml` 指向的文件在 Release 里不存在。
- **根因**：electron-builder 产出 `Bot Studio-0.2.x-x64.exe`（带空格），GitHub 上传后变成 `Bot.Studio-0.2.x-x64.exe`（点号），而 `latest.yml` 里仍是空格。
- **修复**：上传前把 `latest.yml` / `latest-mac.yml` 里的 `Bot Studio-` 替换为 `Bot.Studio-` 再上传。
- **验证**：`releases/latest/download/latest.yml` 内容中的文件名与资产列表一致。
- **回滚点**：无（只影响发布流程）。
