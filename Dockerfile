# Only needed if you choose "Docker" instead of "Node" when creating the service on Render.
FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
COPY server.mjs ./
COPY functions ./functions
COPY lib ./lib
COPY public ./public
USER node
EXPOSE 10000
CMD ["node", "server.mjs"]
