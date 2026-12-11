FROM public.ecr.aws/docker/library/node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM public.ecr.aws/docker/library/node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server ./server
COPY --from=build /app/dist ./dist
USER node
# 3200: UI + API (published on 127.0.0.1)   4000: LLM gateway (internal docker network only)
EXPOSE 3200 4000
# Node 24 strips the TypeScript type annotations and runs the server directly (no build step)
CMD ["node", "server/index.ts"]
