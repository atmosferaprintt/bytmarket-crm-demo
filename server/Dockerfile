# Build from repository root: docker build -f server/Dockerfile -t bytmarket-crm .
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY web/package*.json ./web/
RUN npm ci --prefix web
COPY web ./web
COPY server ./server
RUN VITE_API_MODE=server npm run build --prefix web && npm run build --prefix server

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-openpyxl python3-xlrd python3-defusedxml poppler-utils \
    tesseract-ocr tesseract-ocr-rus tesseract-ocr-eng \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production CRM_HOST=0.0.0.0 PORT=3001 CRM_DATABASE=/app/server/data/bytmarket.sqlite
WORKDIR /app
COPY --from=build --chown=node:node /app/server ./server
COPY --from=build --chown=node:node /app/web/dist ./web/dist
RUN mkdir -p server/data && chown node:node server/data
USER node
VOLUME ["/app/server/data"]
EXPOSE 3001
CMD ["node", "server/index.mjs"]
