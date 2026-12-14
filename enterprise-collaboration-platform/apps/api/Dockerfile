FROM node:22-alpine AS build
WORKDIR /app/apps/api
COPY apps/api/package.json ./
RUN npm install
COPY prisma /app/prisma
RUN npx prisma generate --schema ../../prisma/schema.prisma
COPY apps/api/tsconfig.json apps/api/nest-cli.json ./
COPY apps/api/src ./src
RUN npm run build

FROM node:22-alpine AS runtime
RUN apk add --no-cache mysql-client
WORKDIR /app/apps/api
ENV NODE_ENV=production
COPY apps/api/package.json ./
RUN npm install --omit=dev
COPY --from=build /app/apps/api/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /app/apps/api/node_modules/@prisma ./node_modules/@prisma
COPY --from=build /app/apps/api/dist ./dist
COPY --from=build /app/prisma /app/prisma
EXPOSE 4000
CMD ["sh","-c","npx prisma db push --schema ../../prisma/schema.prisma && npx prisma db seed --schema ../../prisma/schema.prisma && node dist/main.js"]