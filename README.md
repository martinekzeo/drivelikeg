# DRIVE LIKE G

Free-roam highway driving through traffic with friends – in the browser (Three.js, no install).
Low-poly flat-shaded style, garage with tuning, two original highway maps, online rooms per map.
Built to run at 60 fps in Chrome on a base MacBook Air M3.

- **Play (online + solo):** https://drive.kuzel.dev
- **Play (solo mirror):** https://martinekzeo.github.io/drivelikeg/

## Controls

| | Keyboard | Gamepad |
|---|---|---|
| Throttle / brake | W / S, ↑ / ↓ | RT / LT |
| Steer | A / D, ← / → | left stick |
| Handbrake | Space | A / ✕ |
| Shift up / down (manual) | E / Q | RB / LB |
| Camera (chase / far / cockpit / hood / bumper) | C | Y / △ |
| Look back | B | — |
| Respawn on road | R | Back |
| Horn / lights | H / L | — |
| Chat / player list | T or Enter / Tab | — |
| Pause | Esc / P | Start |

## Dev

```bash
npm install
npm run dev                      # client on http://localhost:5173
cd server && npm install && node index.js   # game server on :8787 (dev client connects to it)
npm run build                    # → dist/  (server serves dist/ in production)
npm run simtest                  # headless physics tests
node server/test/server.test.mjs # server tests
```

Deploy: `Dockerfile` (client build + Node server on port 8787, health `/healthz`).
Architecture and module contracts: [CONTRACTS.md](CONTRACTS.md) · art direction: [STYLE.md](STYLE.md) · credits: [CREDITS.md](CREDITS.md).
