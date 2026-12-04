# syntax=docker/dockerfile:1

# ---- 构建阶段：安装依赖、跑自测、产出静态文件 ----
FROM node:22-alpine AS build
WORKDIR /app

# 先拷贝依赖清单，充分利用层缓存
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# 拷贝源码并执行类型检查 / 单元自测 / 生产构建
COPY . .
RUN npm run test
RUN npm run build

# ---- 运行阶段：nginx 托管校样页静态资源 ----
FROM nginx:1.27-alpine AS runtime
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80
HEALTHCHECK --interval=10s --timeout=3s --retries=5 \
  CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
