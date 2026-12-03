# Сайт ScrumDrop: сервер Node.js отдаёт API (/api) и фронтенд из frontend/.
# TypeScript запускается напрямую (Node.js 22.18+), сборка не нужна.
FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app/server

# Сначала только зависимости — этот слой кэшируется, пока не меняется package-lock.json.
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server/src ./src
COPY frontend /app/frontend
# Движки мини-игр — общие для сервера и браузера (отдаются по адресу /shared).
COPY shared /app/shared
COPY db /app/db

# Папка для тома данных (admins.txt): владелец — пользователь, от имени которого работает сервер.
RUN mkdir -p /data && chown node:node /data

USER node
EXPOSE 3000
CMD ["node", "src/main.ts"]
