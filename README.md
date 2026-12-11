# DRIVE LIKE G

Driving game in the browser (Three.js, no install). Pick a car, pick a paint, drive the circuit or roam around it.
Built to run at 60 fps in Chrome on a base MacBook Air M3.

**Play:** https://martinekzeo.github.io/drivelikeg/

## Controls

| | Keyboard | Gamepad |
|---|---|---|
| Throttle / brake | W / S, ↑ / ↓ | RT / LT |
| Steer | A / D, ← / → | left stick |
| Handbrake | Space | A / ✕ |
| Shift up / down (manual) | E / Q | RB / LB |
| Camera | C | Y / △ |
| Look back | B | — |
| Reset to track | R | Back / Select |
| Pause | Esc / P | Start |

## Dev

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # → dist/
npm run simtest  # headless physics sanity test
```

Architecture and module contracts: [CONTRACTS.md](CONTRACTS.md). Asset credits: [CREDITS.md](CREDITS.md).
