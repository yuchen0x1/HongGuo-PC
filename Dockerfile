# syntax=docker/dockerfile:1
# HongGuo 无头服务端镜像（P9 Docker/NAS 基础）。
# - web-build 阶段：安装依赖并执行 `npm run build:web` 生成 `dist-web`（依赖主仓库 package.json 的 build:web 脚本与 web/ 目录）。
# - runtime 阶段：仅保留纯 Node 运行时（server/、src/core/、src/native/、dist-web/ 与生产依赖），非 root 运行。
# 注意：本机无 Docker 环境，本文件仅静态编写、未实际构建/运行；需在 CI 或具备 Docker 的主机上验证。
# 说明文档见 docs/docker-nas-deployment.md。

FROM node:22-alpine AS web-build
WORKDIR /app
# 构建 Web 前端不需要下载 Electron 二进制。
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1 \
    npm_config_fund=false \
    npm_config_audit=false
COPY package.json package-lock.json ./
# 现有 package-lock 在 Windows 生成，缺少 Linux 平台的部分可选依赖条目；alpine 的 npm ci 会以此报 EUSAGE。
# 构建阶段改用 npm install --no-package-lock 解析当前平台依赖树，不写回锁文件，也不影响 CI 锁文件门禁。
RUN npm install --no-audit --no-fund --no-package-lock
COPY . .
RUN npm run build:web

FROM node:22-alpine AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    HONGGUO_DATA_DIR=/data \
    HONGGUO_WEB_DIR=/app/dist-web \
    ELECTRON_SKIP_BINARY_DOWNLOAD=1 \
    npm_config_fund=false \
    npm_config_audit=false
WORKDIR /app
# 只安装生产依赖（axios、@xmldom/xmldom 等）；Electron/Electron Builder 属于 devDependencies，不进入运行镜像。
COPY package.json package-lock.json ./
RUN npm install --omit=dev --no-audit --no-fund --no-package-lock && npm cache clean --force
COPY server ./server
COPY src/core ./src/core
COPY src/native ./src/native
COPY --from=web-build /app/dist-web ./dist-web
COPY LICENSE NOTICE THIRD-PARTY-NOTICES.md ./
# 数据卷目录归属非 root 用户 node（uid/gid 1000）。
RUN mkdir -p /data && chown -R node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health').then(r=>{if(!r.ok)process.exit(1);return r.json();}).then(j=>process.exit(j&&j.ok===true?0:1)).catch(()=>process.exit(1));"]
CMD ["node", "server/index.mjs"]
