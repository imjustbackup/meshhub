# MeshHub: Node server + web page in one container (search needs the server, not just a static page).
FROM node:22-alpine
WORKDIR /app
COPY . .
ENV PORT=3000
EXPOSE 3000
USER node
CMD ["node", "server.js"]
