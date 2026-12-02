# Deploying SmartNet on Render as ONE service

SmartNet now runs as a single Docker service: the website, login, API, live stream, simulator and ML model all live
in one Python process (`engine/server/`). Your Neon database stays as it is.

**Why one service.** Render's free plan puts every service to sleep after 15 minutes without inbound traffic, and each
one has to be woken separately. It also gives each service 512 MB of memory, which is not enough for a Java backend and
the Python engine side by side. One Python process uses about 200 MB and wakes once (about a minute). Because the same
service serves the web page, once the page appears everything behind it is already awake.

## 1. Add the files on GitHub
Add file > Upload files, drag in the folders from the zip (they keep their paths), and Commit.

| File | What it is |
|---|---|
| `Dockerfile` | builds the website and the service together |
| `.dockerignore` | keeps the build small |
| `engine/requirements-deploy.txt` | the packages the service needs at run time |
| `engine/server/*.py`, `engine/server/schema.sql` | login, API, live stream, saving runs |
| `docs/DEPLOY_RENDER.md` | this file |
| `.github/workflows/wake.yml` | optional wake button (step 4) |

Nothing existing has to be edited. The `backend/` folder, `frontend/Dockerfile` and `docker-compose.yml` are no longer
used by Render and can stay or be deleted later.

## 2. Render
1. **Delete the three old services** (engine, backend, frontend). Free instance hours are shared by the whole workspace.
2. New > Web Service > pick the repo > **Language: Docker** > **Root Directory: leave empty** > Instance type: **Free**.
3. Advanced > **Health Check Path: `/health`**.
4. Environment variables:

| Name | Value |
|---|---|
| `DATABASE_URL` | your Neon string, exactly as Neon shows it |
| `ADMIN_USERNAME` | your admin login name (3 to 50 letters, numbers, `.` `-` `_`) |
| `ADMIN_PASSWORD` | 8 or more characters |
| `JWT_SECRET` | a long random string (32+ characters) |
| `PERSIST_LEVEL` | `metrics` (optional, this is the default) |

Do not set `PORT`. Render sets it. `BACKEND_URL`, `BACKEND_HOST` and `ENGINE_URL` are no longer used.

5. Create Web Service. The first build takes several minutes. Open the service URL: that is the link you share.

Everyone signs in again once after the switch. Existing accounts and run history are kept.

## 3. What happens when it sleeps
- First visit after sleep: Render shows its "waking up" page for about a minute, then the real site loads. Sign-in may take a few extra seconds while Neon wakes.
- The shared demo is gone after a sleep. Viewers automatically get a calm default demo. An admin can start Live or any scenario again.
- A run that was open when the service slept is closed automatically on the next start, and appears in Run history.
- While someone watches, the service pings itself every 8 minutes so a long demo is not cut off.
- With nobody watching, the simulation stops ticking, and after 5 minutes the shared demo is closed and saved.

## 4. Optional: wake it before you present
Repository Settings > Secrets and variables > Actions > Variables > add `SMARTNET_URL` = your service URL.
Then Actions > Wake SmartNet > Run workflow, a few minutes before you start. The workflow also has a commented-out
schedule if you want it kept awake on a timetable. Keeping it awake all day uses free hours: one service running
non-stop is about 730 to 744 of your 750 monthly hours, so prefer a daytime schedule.

## 5. If something is wrong
Open the service's Logs. A start-up problem names the setting at fault, for example `ADMIN_PASSWORD must be at least 8 characters`.
- Sign-in says wrong password after the switch: `ADMIN_USERNAME` and `ADMIN_PASSWORD` are applied at every start. Check them.
- Compare takes longer than on your laptop: the free plan has a fraction of a CPU.

## Run it locally
    docker build -t smartnet .
    docker run --rm -p 10000:10000 -e DATABASE_URL=... -e ADMIN_USERNAME=... -e ADMIN_PASSWORD=... -e JWT_SECRET=... smartnet
Or without Docker: build the site (`npm run build` in `frontend`), then from `engine`:
`STATIC_DIR=../frontend/dist uvicorn server.main:app --port 8000`.

## Note
`db/init.sql` is older than the schema the app needs (it lacks the run summary columns). The service applies the current schema,
`engine/server/schema.sql`, on every start, so Neon needs nothing run by hand. Only the optional local database in `docker-compose.yml` uses `db/init.sql`.
