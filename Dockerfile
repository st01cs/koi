FROM node:26.15.1-bookworm-slim AS build
WORKDIR /app
RUN npm install -g pnpm@10.22.0
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build && pnpm --prod --frozen-lockfile install --config.confirmModulesPurge=false
FROM node:26.15.1-bookworm-slim
WORKDIR /app
COPY --from=build /app/package.json /app/package.json
COPY --from=build /app/node_modules /app/node_modules
COPY --from=build /app/dist /app/dist
COPY --from=build /app/apps/web/dist /app/apps/web/dist
COPY --from=build /app/apps/api/schema.sql /app/apps/api/schema.sql
COPY --from=build /app/apps/api/documents/schema.sql /app/apps/api/documents/schema.sql
COPY --from=build /app/apps/api/bots/ /app/apps/api/bots/
RUN test -s /app/apps/api/bots/activity/rework/schema.sql && test -s /app/apps/api/bots/activity/assignment/schema.sql && test -s /app/apps/api/bots/routing/scope/schema.sql && test -s /app/apps/api/bots/routing/onboarding/schema.sql && test -s /app/apps/api/bots/chat/queue/schema.sql && test -s /app/apps/api/bots/chat/queue/diagnostics/schema.sql && test -s /app/apps/api/bots/dispatch/authorization/schema.sql
COPY --from=build /app/apps/api/bot-foundation/schema.sql /app/apps/api/bot-foundation/schema.sql
COPY --from=build /app/apps/api/preflight/*.sql /app/apps/api/preflight/
COPY --from=build /app/apps/api/identity/schema.sql /app/apps/api/identity/schema.sql
COPY --from=build /app/apps/api/hardening/schema.sql /app/apps/api/hardening/schema.sql
COPY --from=build /app/apps/api/bots/chat/visual/schema.sql /app/apps/api/bots/chat/visual/schema.sql
COPY --from=build /app/modules/content/sections/schema.sql /app/modules/content/sections/schema.sql
COPY --from=build /app/modules/content/submissions/schema.sql /app/modules/content/submissions/schema.sql
COPY --from=build /app/modules/content/schema.sql /app/modules/content/schema.sql
COPY --from=build /app/modules/content/attempts/schema.sql /app/modules/content/attempts/schema.sql
COPY --from=build /app/modules/execution/schema.sql /app/modules/execution/schema.sql
COPY --from=build /app/modules/automation/schema.sql /app/modules/automation/schema.sql
COPY --from=build /app/modules/automation/permissions/schema.sql /app/modules/automation/permissions/schema.sql
COPY --from=build /app/modules/migration/schema.sql /app/modules/migration/schema.sql
RUN mkdir -p /data && chown node:node /data
USER node
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4310 FILE_ROOT=/data
EXPOSE 4310
CMD ["node", "dist/api.js"]
