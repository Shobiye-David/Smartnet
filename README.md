# SmartNet — ML-driven traffic routing and resource sharing (simulated network)

SmartNet includes a React + TypeScript + 3D frontend, a Spring Boot backend, a Python simulation/ML engine, and PostgreSQL persistence.

```
 [ React 3D frontend / Nginx ] <-- REST + live stream (SSE) --> [ Spring Boot backend ] <--REST--> [ Python engine ]
         http://localhost:3000                                   login (JWT), saves runs              network simulator
                                                                    |                                  + trained ML model
                                                               [ PostgreSQL ]
```

## Run it (without Docker, how it was tested)
You need: Python 3.12, Java 21, Maven, and a PostgreSQL database (a free Neon project works; see docs/DATABASE.md).
Open two terminals.

**Terminal 1: engine**
```bash
cd engine
pip install -r requirements.txt
python -m pytest -q tests                  # 10 tests
uvicorn service.app:app --port 8000        # docs at http://localhost:8000/docs
```

**Terminal 2: backend** (PowerShell shown; the backend does NOT read `.env` when run this way)
```powershell
$env:JAVA_HOME = "C:\path\to\jdk-21"       # make sure `mvn -v` reports Java 21
$env:Path = "$env:JAVA_HOME\bin;$env:Path"
$env:DATABASE_URL = "postgresql://USER:PASSWORD@HOST/DBNAME?sslmode=require"
$env:ENGINE_URL = "http://localhost:8000"
cd backend
mvn spring-boot:run                        # http://localhost:8080
```
Tables are created automatically on first start. Copy `.env.example` to `.env`, then set `ADMIN_USERNAME` and `ADMIN_PASSWORD`; the backend applies them to the primary admin account whenever it starts. New users can create viewer accounts from the sign-in screen.

## Run the full application with Docker Compose
```bash
cp .env.example .env
docker compose up --build
```
Set `DATABASE_URL`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, and `JWT_SECRET` in `.env` first. The frontend is served at http://localhost:3000; Nginx forwards `/api` requests, including the live event stream, to the backend. The backend is also exposed at http://localhost:8080 and the engine API docs at http://localhost:8000/docs.

To use the optional local PostgreSQL container, set `DATABASE_URL=postgresql://smartnet:smartnet@db:5432/smartnet` in `.env`, then run `docker compose --profile local-db up --build`.

## Python tools
```bash
cd engine
python -m simulator.compare --all --model models/smartnet_model.joblib    # Normal vs SmartNet, every scenario
python -m simulator.generate_dataset --seeds 8 --synthetic-only           # rebuild training data
python -m ml.train                                                        # retrain + compare the 6 models in the paper
```

## What is where
| Folder | What |
|---|---|
| `engine/simulator` | topology, scenarios, simulation engine, demand sources (synthetic / live / optional trace), predictor, dataset generator |
| `engine/ml` | trains and compares exactly the paper's six: Decision Tree, Random Forest, SVM, Gradient Boosting, XGBoost, ANN |
| `engine/service` | FastAPI wrapper: sessions, live controls (surge, fail link, mode toggle), compare, predict |
| `engine/models` | trained model + `metrics.json` + `model_comparison.csv` (paper tables) |
| `backend` | Spring Boot 3 / Java 21: JWT login (admin + viewer), REST API, live stream, saves runs to PostgreSQL |
| `db/init.sql` | PostgreSQL schema (master copy). `backend/src/main/resources/schema.sql` is a copy the backend runs on startup; edit both together |
| `docs/DATABASE.md` | choosing Neon vs Supabase, using the connection string |
| `docs/DATASETS.md` | optional trace replay and why public intrusion datasets (KDD, NSL-KDD) cannot train this model (not used) |
| `docs/API.md` | exact API the frontend will use |
| `docs/PAPER_UPDATES.md` | what in the paper must change to match what was built |

## Hybrid simulation (state this in the paper)
The network, routing and bandwidth sharing are **simulated**. The traffic demand has three possible sources:
`synthetic` (the default; the ML model is trained on this ONLY), `live` (one flow follows the presenter laptop's real network usage, for the demo),
and `trace` (optional replay of a per-second Mbps file; unused unless you add one). The bundled `sample_selfsimilar.csv` is a generated stand-in, not real data, and is NOT used for training.
Normal vs SmartNet comparisons are fair because the same seed produces identical traffic in both modes (`POST /api/compare`).

## Status
**Verified**
- Engine: 10 tests pass. Its SQL was checked against PostgreSQL 16.
- Backend: compiles on Java 21. Smoke-tested end to end: demo login, session start, live tick stream, surge / mode toggle / fail-link, pause / resume / stop, restart after stop, `/api/compare`, saving runs and metrics, live-source payload. Viewers get 403 on control calls, requests without a token get 401. Engine errors return readable 502 messages.
- Fix made during testing: the backend's engine client was switched to plain HTTP/1.1, because POST requests to the Python engine were failing.
- Result on the surge scenario (300 s, same traffic): Normal routing 16.1% packet loss and 54 ms delay; SmartNet 0.55% and 11 ms, with priority traffic 100% delivered.

**Not yet verified**
- Docker Compose build and startup, including the Nginx frontend service.
- Live mode reacting to real downloads, checked by hand (the payload appears; responsiveness not confirmed).
- Supabase (only Neon/PostgreSQL paths were exercised).

**Known simplifications (put in the paper's limitations)**
- Links are undirected (capacity shared both ways); path loss uses the worst link, not compounded across hops.
- The live flow's Mbps is scaled x4 to be visible in the simulation.
- The model's edge over a trivial "congestion stays the same" rule is modest (F1 0.860 vs 0.843); the routing results are the stronger evidence.
- Single 10-node synthetic topology; SmartNet does not control real routers.
