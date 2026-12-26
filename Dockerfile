# MeshHub: Node server + web page in one container (search needs the server, not just a static page).
FROM node:22-alpine
WORKDIR /app
COPY . .
ENV PORT=3000 DATA_DIR=/app/data
# Files unzipped on a NAS can come in readable only by their owner, so open them up for the node user.
RUN chmod -R a+rX /app && mkdir -p /app/data && chown node:node /app/data
EXPOSE 3000
USER node
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/api/health >/dev/null || exit 1
CMD ["node", "server.js"]
