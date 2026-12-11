FROM node:24-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm test && npm run build && npm prune --omit=dev
ENV NODE_ENV=production
USER node
CMD ["node", "server/index.js"]
