# Cloudflare deployment

Cloudflare Workers Static Assets + per-session SQLite-backed Durable Objects. No D1, local server, Tunnel, or real PG keys required. The existing Node.js server remains available locally. `prepare.py` generates a Worker-compatible route layer from `server.mjs` and copies only the explicit browser asset list. `deploy.sh` deploys and runs a fresh synthetic-session integration test. The `cloudflare/public` folder and generated routes are rebuildable and ignored in Git. Use `bash cloudflare/deploy.sh` for subsequent releases.

Demo only: all roles freely switchable, no real identity/PG/e-signature; never submit real sensitive data. Cloudflare starts with separate empty demo workspaces; existing local SQLite data is not uploaded. Public project review includes the estimate. Free tier quotas apply; no paid upgrade is requested. The public test covers API workflows, not full browser rendering.
