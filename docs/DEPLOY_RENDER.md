# Deploying SmartNet on Render (3 web services)

Render builds one Dockerfile per service, so each folder becomes its own service. Create them in this order,
because each one needs the address of the one before it.

## 0. Before you start
- Copy the files from this update into your repo. Delete `frontend/nginx.conf` (replaced by `nginx.conf.template`).
- Stop tracking build output:  `git rm -r --cached backend/target`  then commit and push.
- Have your Neon connection string ready. Never put it in the repo; it goes in Render's environment settings only.

## 1. Engine (Python)
New > Web Service > pick your repo > **Language: Docker** > **Root Directory: `engine`** > Instance type: Free.
Advanced > Health Check Path: `/health`. Create. Copy its URL, e.g. `https://smartnet-engine-xxxx.onrender.com`.

## 2. Backend (Spring Boot)
New > Web Service > same repo > Docker > **Root Directory: `backend`** > Free > Health Check Path: `/actuator/health`.
Environment variables:
| Name | Value |
|---|---|
| `DATABASE_URL` | your Neon string, exactly as Neon shows it |
| `ENGINE_URL` | the engine URL from step 1 (https, no trailing slash) |
| `JWT_SECRET` | a long random string (32+ characters) |
| `ADMIN_USERNAME` | your admin login name |
| `ADMIN_PASSWORD` | at least 8 characters |
| `PERSIST_LEVEL` | `metrics` |
Copy its URL, e.g. `https://smartnet-backend-xxxx.onrender.com`.

## 3. Frontend (nginx)
New > Web Service > same repo > Docker > **Root Directory: `frontend`** > Free > Health Check Path: `/health`.
| Name | Value |
|---|---|
| `BACKEND_URL` | the backend URL from step 2, e.g. `https://smartnet-backend-xxxx.onrender.com` (no trailing slash) |
| `BACKEND_HOST` | the same address without `https://`, e.g. `smartnet-backend-xxxx.onrender.com` |
Open the frontend URL. That is the link you share.

Do NOT set `PORT` on any service. Render sets it and all three services now read it.

## Free-plan behaviour (Render docs, checked today)
- Free web services have 512 MB RAM and sleep after 15 minutes without traffic. The first request after sleep waits for a cold start.
  Before presenting, open `<engine>/health`, then `<backend>/actuator/health`, then the frontend, and wait until each answers.
- Free services share a monthly allowance of free instance hours.
- Free services reach each other over the public internet (that is why the URLs above are https).

## Known risks
- If the engine sleeps and wakes while the backend stays up, the backend's session is gone and ticks fail. Restart the backend (or press Stop then start a session) to recover. A permanent fix is a small backend change (recreate the session on a 404 from the engine).
- The engine URL is public. Anyone who finds it can create simulation sessions (capped at 20). Fine for a demo, not for production.
- For the real defence, running locally is still the safest option. Use Render for sharing a link.
