# StackLens web app and MCP server. Build from the repository root.
FROM node:22-bookworm-slim
RUN corepack enable && mkdir /app && chown node:node /app
USER node
WORKDIR /app
COPY --chown=node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=node apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile
COPY --chown=node . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm build
ENV NODE_ENV=production
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:3000/support').then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# Both database steps are safe to repeat: the schema is applied once and the catalog is upserted.
CMD ["sh", "-c", "pnpm db:push && pnpm db:seed && exec pnpm start"]
