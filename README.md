# AUREVIA — Corporate Functional Prototype

New standalone project. Start: `python3 -m http.server 5174 --bind 127.0.0.1`. Open http://127.0.0.1:5174/.

Consumer → diagnosis → expert selection → mock identity → match request. Switch to Expert and select the matching expert → accept. Consumer → cases → book → mock payment → demo signature → download HTML record. Expert → complete. Consumer → review. Admin → settlement, rule and fee policy management, verification, review moderation, audit. Project Review Center covers seven bid criteria, including WBS and cost simulation.

This is a functional client-side prototype, not a production system. No actual customer data, real identity verification, real PG, legally binding signing, server authentication, database, or multi-device synchronization. Role switching is a demonstration, not an access-control security boundary. Only use synthetic information. The review center contains illustrative estimates and unconfirmed staffing plans. Hosting is not included. The original architectural SVG works offline; optional illustrative photographs may download during installation.

## Local backend (Step 02)
Run `npm start` and open http://127.0.0.1:5181/ (Node.js 22.13+).
SQLite: ~/.aurevia-corporate/aurevia.sqlite (outside static web root).
API: GET /api/health, GET /api/state, POST /api/action.
Each browser cookie opens an isolated synthetic workspace. Role switches are intentionally available; this is not production authentication or RBAC. State projections contain JSON payloads; separate booking/payment/document tables are a future refinement. Real personal information must not be entered. Legacy localStorage state is not migrated.
