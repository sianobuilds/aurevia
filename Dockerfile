FROM node:22-bookworm-slim
WORKDIR /app
COPY --chown=node:node . .
ENV NODE_ENV=production HOST=0.0.0.0 PORT=10000 AUREVIA_PUBLIC=1 AUREVIA_DB=/tmp/aurevia.sqlite
USER node
EXPOSE 10000
CMD ["node", "server.mjs"]
