FROM node:24-alpine
WORKDIR /app
COPY --chown=node:node package.json ./
COPY --chown=node:node docs/ docs/
COPY --chown=node:node server/ server/
USER node
EXPOSE 8080
CMD ["node", "server/mmis.mjs"]
