FROM node:20-alpine

WORKDIR /app/replica3

COPY replica3/package*.json ./
RUN npm install

COPY replica3 ./
COPY shared ../shared

EXPOSE 5003

CMD ["npm", "run", "dev"]
