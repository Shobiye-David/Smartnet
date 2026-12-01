# SmartNet frontend

React + TypeScript + React Three Fiber. Talks to the Spring Boot backend through `/api` (proxied by Vite, see `vite.config.ts`).

```bash
npm install
npm run dev          # http://localhost:5173   (engine on :8000 and backend on :8080 must be running)
npm run build        # type-check + production build
```

Set the admin username and password in the project-root `.env` before starting the backend. New users can create viewer accounts on the sign-in screen. Keys: **M** switch mode, **S** surge, **F** fail link C2-D2, **C** clear, **Space** pause.
Pipes: thickness = capacity, coloured core = load, beads = traffic (fewer beads = loss).

Expressive view: built from `src/city/` (road, toll plaza, place, vehicles). 3D models are optional GLB files in `public/models/`, see the README there. `VITE_USE_GLB=false` forces the procedural look.
