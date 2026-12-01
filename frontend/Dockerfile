FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:alpine
# nginx fills ${PORT}, ${BACKEND_URL} and ${BACKEND_HOST} from the environment at start-up.
# Defaults keep docker compose working; on Render you set BACKEND_URL and BACKEND_HOST.
ENV PORT=80 BACKEND_URL=http://backend:8080 BACKEND_HOST=backend
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -q -O /dev/null http://localhost:${PORT}/health || exit 1
