FROM node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e
WORKDIR /app
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
ENV DO_NOT_TRACK=1
ENV TURBO_TELEMETRY_DISABLED=1
RUN npm install --global pnpm@11.22.0
COPY --chown=node:node . .
RUN pnpm install --frozen-lockfile && pnpm build
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 3001
CMD ["pnpm", "--filter", "@coform/api", "start"]
