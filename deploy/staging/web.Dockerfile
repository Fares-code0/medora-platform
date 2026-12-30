# The staging web app and the proxy that serves it. Build context: frontend/
# A normal build with no mock data; frontend/vercel.json (the demo) is untouched.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ARG VITE_API_BASE_URL
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL VITE_APP_ENV=staging VITE_ENABLE_MOCKS=false
RUN npm run build

FROM caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
COPY --from=build /app/dist /srv
