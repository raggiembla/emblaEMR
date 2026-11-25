# One image for every service. docker-compose.yml picks a command per service; on Render the default command
# (deploy/render/start-all.mjs) runs the whole system in one container. Node 22.5+ is needed for node:sqlite.
FROM node:24-slim AS build
WORKDIR /app
COPY . .
RUN npm --prefix web ci && npm --prefix web run build
RUN for d in server control gateway bc; do npm --prefix "$d" ci --omit=dev; done

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/shared shared
COPY --from=build /app/server server
COPY --from=build /app/control control
COPY --from=build /app/gateway gateway
COPY --from=build /app/bc bc
COPY --from=build /app/web/dist web/dist
COPY --from=build /app/deploy/render deploy/render
RUN mkdir -p /data && chown node:node /data
USER node
ENV DATA_DIR=/data
CMD ["node", "deploy/render/start-all.mjs"]
