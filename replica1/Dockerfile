FROM node:20-alpine

WORKDIR /app/replica1

COPY replica1/package*.json ./
RUN npm install

COPY replica1 ./
COPY shared ../shared

EXPOSE 5001

CMD ["npm", "run", "dev"]
