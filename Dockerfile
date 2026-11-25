FROM node:22-slim AS build
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY tsconfig.json ./
COPY src src
RUN pnpm build && cp -R src/i18n dist/i18n

FROM node:22-slim
# ffmpeg turns Telegram voice notes (Opus) into the 16 kHz WAV the API wants
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod --ignore-scripts
COPY --from=build /app/dist dist
RUN useradd -r -u 10001 niramaya && mkdir -p /data && chown niramaya /data
USER niramaya
ENV DATA_DIR=/data NODE_ENV=production
CMD ["node", "dist/index.js"]
