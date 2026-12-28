# Docker 与 NAS 私有部署（P9 基础）

本文档说明 HongGuo 无头服务端（`server/`）的容器化部署方式。**当前状态：Dockerfile、Compose 与说明为静态交付；本机没有 Docker 环境，未实际构建或运行镜像，也没有在 Synology/QNAP 等 NAS 上验证。** 需由 CI（`.github/workflows/platform-artifacts.yml` 的 `web-and-docker` job）或具备 Docker 的主机完成首次构建与运行验证。

## 1. 已实现与未验证

已实现（有本机可复现证据，见 `node scripts/check-platform-server.cjs`）：

- 纯 Node 22 ESM 无头服务：`server/app.mjs`（HTTP 应用）、`server/index.mjs`（CLI，读取 env 并优雅退出）。
- 路由：`/api/health`、`/api/catalog/home`、`/api/search`、`/api/series/:id`、`/api/series/:id/play`、`/api/sync*`（挂载 `server/sync` 的 `createSyncService`）。
- 静态托管：从 `HONGGUO_WEB_DIR` 提供 `dist-web`，SPA 回退到 `index.html`，阻止路径穿越/编码穿越/NUL/点文件/符号链接逃逸，带 CSP 等安全响应头与缓存策略。
- 结构化 JSON 请求日志（method、pathname、status、durationMs、requestId），不记录查询串、请求头、Authorization/Cookie；错误信封不泄露堆栈与带签名 URL。
- 上游内容 provider 懒加载 `src/native/hongguo-search.js`、`src/native/hongguo.js`；上游不可用时优雅返回 `UPSTREAM_ERROR`/`TIMEOUT` 等失败信封，不崩溃。
- 镜像定义：`Dockerfile`（多阶段 `node:22-alpine`，非 root `USER node`，`VOLUME /data`，`EXPOSE 8787`，内置 `HEALTHCHECK`）、`docker-compose.yml`、`.dockerignore`。
- 仅依赖 Node 内置模块与生产依赖（`axios`、`@xmldom/xmldom` 等），不依赖 Electron；`server/app.mjs` 不直接导入 `src/native`。

尚未验证或未实现（不要把本部署当作完整 NAS 产品）：

- **镜像未在本机构建、未实际运行**；`docker compose up`、`docker build`、健康检查、卷权限均待 CI/目标主机首次验证。
- **多架构（amd64/arm64）未验证**；`node:22-alpine` 在 arm64 NAS 上理论上可拉取，但未做任何构建/运行验证。Alpine 使用 musl，若 `npm ci` 因 lockfile 缺少 Linux 可选依赖（Rollup/esbuild 原生包）失败，需在 CI 中处理（例如改用 `node:22-bookworm-slim` 或在 Linux 环境重新生成 lockfile），不要在本机盲改 `package-lock.json`。
- **真实上游当前不可用**：本机探测官方搜索返回 HTTP 444；搜索/分集/取源仅通过注入 fake provider/模块验证了映射与错误处理，未端到端播放真实内容。浏览器可播放性受编码（ByteVC2/加密片源）与 CORS 限制，服务端不转码、不代理媒体流。
- **同步服务**：当前仓库已包含 W5 同步实现（`server/sync/`，状态落盘 `<HONGGUO_DATA_DIR>/sync/state.json`），`/api/health` 的 `capabilities.sync` 通过对 `/api/sync/health` 的探测如实返回（本机为 `true`，若同步路由异常则降级为 `false`）。同步协议端到端多设备流程与容器内状态持久化未在本机验证。
- **服务端下载/转码/合并未实现**（`capabilities.serverDownloads: false`）；没有内置用户认证、限流或 TLS，需由反向代理承担。
- NAS 套件（Synology/QNAP 套件或容器模板）未提供；桌面版“下载到已挂载 NAS 文件夹”是文件夹导出功能，不等于本服务端产品。

## 2. 快速开始

前置条件：仓库已包含 `web/` 与 `package.json` 的 `build:web` 脚本（产物 `dist-web`，构建命令 `vite build --config web/vite.config.mjs`）。

```bash
# 在仓库根目录
docker compose up -d --build
# 或直接构建/运行
docker build -t hongguo-server:local .
docker run -d --name hongguo-server -p 127.0.0.1:8787:8787 \
  -e HONGGUO_SETUP_KEY='请替换为随机长字符串' \
  -v hongguo-data:/data hongguo-server:local
```

验证：

```bash
curl -s http://127.0.0.1:8787/api/health
# 期望 HTTP 200 与 {"ok":true,"data":{"status":"ok","name":"hongguo-server",...}}
docker inspect --format '{{.State.Health.Status}}' hongguo-server   # 应为 healthy
```

浏览器打开 `http://127.0.0.1:8787/` 访问 Web 界面。若 `/` 返回 `503` 且提示 `请先运行 npm run build:web`，说明镜像内 `dist-web` 缺失（构建阶段未生成 Web 产物），`/api/health` 仍会返回 200。

## 3. 环境变量

| 变量 | 默认值（镜像内） | 说明 |
| --- | --- | --- |
| `HOST` | `0.0.0.0`（CLI 默认 `127.0.0.1`） | 监听地址；容器内需 `0.0.0.0` 才能被端口映射访问。 |
| `PORT` | `8787` | 监听端口；必须是 0–65535 整数，非法时进程以非零码退出并输出 JSON 错误。 |
| `HONGGUO_DATA_DIR` | `/data`（CLI 默认 `<仓库>/data`） | 持久化数据根目录；同步服务状态写在 `<HONGGUO_DATA_DIR>/sync`。 |
| `HONGGUO_WEB_DIR` | `/app/dist-web`（CLI 默认 `<仓库>/dist-web`） | Web 静态资源目录。 |
| `HONGGUO_SETUP_KEY` | 空 | 传给同步服务的初始化密钥；非空时 `/register`、`/devices/revoke` 需校验。**不会出现在启动日志中**；请通过 `.env`/Docker secret 注入，不要写进镜像。 |
| `HONGGUO_LOG_LEVEL` | `info` | `silent` / `error` / `warn` / `info` / `debug`；日志为 stdout/stderr 上的 JSON 行。 |
| `HONGGUO_PORT` | `8787`（compose） | 宿主机映射端口，仅 compose 使用。 |
| `HONGGUO_UID` / `HONGGUO_GID` | `1000` / `1000`（compose） | 容器运行 UID/GID，与镜像内 `node` 用户一致；修改时需保证 `/data` 对该 UID/GID 可写。 |

## 4. 数据卷、备份与恢复

- 镜像声明 `VOLUME ["/data"]`，compose 使用命名卷 `hongguo-data:/data`；`/data` 已 `chown` 给 `node`（1000:1000）。
- 持久化内容：当前主要为同步服务状态（`/data/sync/state.json`）；后续服务端下载任务元数据也应放在 `/data` 下。容器本身无状态，重建镜像不会丢 `/data`。
- 备份（先停写，保证原子写文件一致）：

```bash
docker compose stop hongguo-server
docker run --rm -v hongguo-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/hongguo-data-$(date +%F).tar.gz -C /data .
docker compose start hongguo-server
```

- 恢复：停止容器 → 用同样方式把归档解包到 `/data` → 启动；或把归档解到宿主机绑定目录后挂载。
- 绑定挂载（NAS 常用）：`-v /volume1/docker/hongguo/data:/data`，先在宿主机执行 `chown -R 1000:1000 /volume1/docker/hongguo/data`（或调整 `HONGGUO_UID/GID`）。若目录属主不可写，同步写状态会失败（返回失败信封并记录错误日志）。
- 不建议把 `/data` 放在 SMB/NFS 等网络文件系统上：原子写（临时文件 + rename）与文件锁在网络盘上的语义不稳定。

## 5. 反向代理与 TLS

服务本身只提供 HTTP，**没有内置账号认证、限流或 TLS**。对非本机访问，请置于反向代理之后并只监听回环或内网地址：

```bash
# compose 端口建议仅绑定回环，由同机反向代理对外提供 HTTPS
HONGGUO_PORT=8787   # 并将 ports 改为 "127.0.0.1:${HONGGUO_PORT:-8787}:8787"
```

Nginx 示例（同源，无需 CORS）：

```nginx
server {
  listen 443 ssl http2;
  server_name hongguo.example.internal;
  ssl_certificate     /etc/nginx/certs/fullchain.pem;
  ssl_certificate_key /etc/nginx/certs/privkey.pem;
  client_max_body_size 1m;            # 与服务端 JSON 请求体 1 MiB 上限一致
  add_header Strict-Transport-Security "max-age=31536000" always;
  location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 60s;
  }
}
```

Caddy 示例：`hongguo.example.internal { reverse_proxy 127.0.0.1:8787 }`（自动签发/续期证书）。

注意：

- 应用**不发送 CORS 头**，Web 与 API 必须同源（由反向代理统一暴露）；不要把 API 单独暴露到其他源。
- 应用下发的 CSP 为 `default-src 'self'; img-src 'self' data: https: http:; media-src 'self' blob: https: http:; connect-src 'self' https: http:; style-src 'self' 'unsafe-inline'; script-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'`；若反向代理改写认证页，请确认不违反 `frame-ancestors 'none'`。
- 需要访问控制时在反向代理层增加认证（Basic Auth / OIDC / VPN / 内网白名单）与限流；`HONGGUO_SETUP_KEY` 只保护同步服务的注册/撤销端点，不是用户登录体系。
- 应用信任 `Host` 之外不解析 `X-Forwarded-*` 用于路由或重定向；反向代理应透传 `Host`。

## 6. 升级与回滚

```bash
git pull
docker compose build --no-cache
docker compose up -d
docker compose logs -f --tail=100
```

- 发布镜像时建议使用不可变标签（`image: hongguo-server:${HONGGUO_TAG}` 或镜像 digest）；回滚即切回旧标签并重新 `up -d`。
- `/data` 数据卷跨版本保留；升级前按第 4 节备份。协议版本以 `/api/health` 的 `protocol: { core, sync }` 与同步服务 `/api/sync/health` 为准。
- 回滚镜像不会回滚 `/data` 内的状态文件；若新旧同步协议不兼容，需同时恢复升级前备份。

## 7. NAS 使用说明（Synology / QNAP / 其他）

- 推荐方式：在支持 Docker/Container Manager 的 NAS 上使用 SSH 进入共享文件夹中的本仓库目录执行 `docker compose up -d --build`，或把 CI 构建好的镜像导入后使用 compose（去掉 `build`，只保留 `image`）。
- 权限：容器以 `node`（1000:1000）运行；命名卷首次创建时会继承镜像中 `/data` 的属主。绑定挂载到 NAS 共享文件夹前，请在 File Station/SSH 确认该目录对 1000:1000 可写（`chown -R 1000:1000`，或设置 `HONGGUO_UID/GID` 与目录属主一致）。
- 端口：将容器 `8787` 映射到 NAS 的某个未占用端口；如需外网访问，仅通过 NAS 反向代理（群晖 Application Portal / 威联通反向代理）加 HTTPS，不直接做路由器端口转发。
- 休眠/性能：镜像基于 Alpine、常驻进程很小，但 NAS 硬盘休眠可能因日志与卷写入被唤醒；可将 `HONGGUO_LOG_LEVEL` 设为 `warn` 减少日志量，或按需启停容器。
- 多架构：未验证 arm64 构建/运行；在 ARM NAS 上请先确认能成功构建并经 `/api/health` 验证后再投入使用。
- 不支持在 NAS 上直接运行 Electron 桌面应用作为服务端；服务端是无界面进程，播放由浏览器完成，不进行服务端转码。

## 8. 健康检查与日志

- `GET /api/health`：始终返回 200 与 `AppResult` 信封。`capabilities` 中：`search`/`catalog`/`playback` 反映上游原生模块是否成功加载（当前本机可加载为 `true`，但真实上游搜索返回 HTTP 444，调用会得到 `502 UPSTREAM_ERROR`）；`sync` 反映同步服务 `/health` 是否可用；`serverDownloads` 当前恒为 `false`。
- 镜像内置 `HEALTHCHECK`（每 30s 用 Node 内置 `fetch` 请求 `/api/health`，超时 5s，启动宽限 20s，连续 3 次失败标记 unhealthy）；compose 中也声明了同样的检查。
- 日志：结构化 JSON 行，每请求一条 `{ time, level, msg:'request', requestId, method, pathname, status, durationMs, code? }`；响应头 `X-Request-Id` 可与日志关联。不记录查询串、请求头、Authorization/Cookie、请求体或带签名播放地址。同步服务内部异常只记录脱敏后的错误码与消息。
- 日志轮转由 Docker 日志驱动负责，建议在 compose 中配置：

```yaml
logging:
  driver: json-file
  options: { max-size: "10m", max-file: "3" }
```

## 9. 安全注意事项

- 镜像默认非 root（`USER node`）；compose 额外启用 `no-new-privileges` 与 `cap_drop: [ALL]`、`init: true`。
- 静态资源防穿越/点文件/符号链接逃逸；API 请求体上限 1 MiB（超限 `413 VALIDATION_ERROR`），非法 JSON 返回 `400 VALIDATION_ERROR`，请求默认 30s 超时（`504 TIMEOUT`）。
- 所有响应带 `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Frame-Options: DENY`、CSP、`Permissions-Policy`；API 响应 `Cache-Control: no-store`，静态 `assets/` 长缓存 `immutable`，`index.html` 为 `no-cache`。
- 不要在镜像层或 compose 文件中硬编码 `HONGGUO_SETUP_KEY`；使用 `.env`（不提交）或 Docker secret，并定期轮换。
- 镜像构建依赖 npm registry；生产部署建议在 CI 中构建并固定镜像 digest，部署端不直接构建。
- 本服务不存储官方账号密码；`src/native` 的账号会话能力未在服务端暴露为 HTTP 接口。
