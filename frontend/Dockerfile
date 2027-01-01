# --- Build the static site --------------------------------------------------
# Images are pinned by digest, so a build tomorrow uses what was tested today.
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
# Where the browser finds the API. In docker-compose nginx proxies /api to the
# backend container, so a relative path works from any host name.
ARG VITE_API_BASE=/api/v1
ENV VITE_API_BASE=$VITE_API_BASE
RUN npm run build

# --- Serve it ---------------------------------------------------------------
# The unprivileged image: nginx runs as an ordinary user, so on port 8080.
FROM nginxinc/nginx-unprivileged:stable-alpine@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/ || exit 1
