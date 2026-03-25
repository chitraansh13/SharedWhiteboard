FROM node:20-alpine

WORKDIR /app/gateway

COPY gateway/package*.json ./
RUN npm install

COPY gateway ./
COPY frontend ../frontend

EXPOSE 8080

CMD ["npm", "run", "dev"]
