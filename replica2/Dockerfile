FROM node:20-alpine

WORKDIR /app/replica2

COPY replica2/package*.json ./
RUN npm install

COPY replica2 ./
COPY shared ../shared

EXPOSE 5002

CMD ["npm", "run", "dev"]
