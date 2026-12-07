FROM node:20-slim

ENV NODE_ENV=production \
    PORT=3000

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev || npm install

COPY . .

EXPOSE 3000
CMD node server.mjs
