# AUREVIA — demonstration release 1.0

## Run
Node.js >=22.13. `npm test` runs a real HTTP integration scenario against an isolated temporary SQLite DB; `npm start` serves http://127.0.0.1:5181/.

## Review routes
- `/` consumer, expert, administrator and 7-part project review center
- `/engineering.html` actual schema, API, settlement journal
- `/payment-lab.html` synthetic provider attempts
- `/contract-center.html` synthetic PDF integrity checks
- `/operations.html` account type, operator metrics, listing settings, appointment list, QR profile card
- `/openapi.json` API specification

The freely switchable demo roles use signed, expiring, session-bound action tokens. They are not real identity authentication or production RBAC: all roles in a demo workspace may view that workspace's state. Separate workspaces isolate visitors. Only synthetic data should be entered. PDF hashes check stored bytes, not certified legal signatures. Ads/listings are settings only (no advertising charges or actual ranking effects). QR links point to a synthetic expert ID on the current host; another visitor starts their own demo workspace. No real PG, NICE/KCB, signature provider, SMS, or social login is connected. No claim of compliance, production security or actual staffing is made. The contract PDF is English sample text. The proposal estimate is visible to anyone who can access the review portal.

## Publish
Temporary Cloudflare preview: run `npm start`, then in a second terminal `cloudflared tunnel --url http://127.0.0.1:5181`. It requires the origin Mac and tunnel to remain running. URLs change when the tunnel restarts. For permanent hosting without the Mac, use a Node/Docker host: Dockerfile and Render Blueprint are supplied. Free Render filesystem is ephemeral and can sleep. For durable SQLite, use paid persistent storage and set AUREVIA_DB to a path on the mounted disk; backups remain required. No cloud account or repository is created automatically. Cloudflare Workers/D1 would require a backend migration; the Node SQLite server cannot be directly deployed as static Pages.

Before GitHub upload, review the staged files, image source notices, and proposal visibility. Never commit personal or live insurance data, DB files or secrets.
