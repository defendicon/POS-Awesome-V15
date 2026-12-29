# POS Awesome subscription portal

The licensing server for the standalone POS: customers, plans,
subscriptions (with per-subscription module toggles), activation keys,
and the two API calls the app makes. Node built-ins only — no
dependencies, no build step. State is one JSON file (`data.json`).

**Honest status:** this code is complete and tested, but it does
nothing until you host it. You need a small VPS (or any always-on
machine), a domain name, and HTTPS. Until then every store simply
runs in trial mode with all modules on — nothing breaks.

## How licensing works

1. The portal holds an Ed25519 **private key** and signs a small
   token: `{ customer, plan, modules, expiry }`.
2. The app embeds the matching **public key**
   (`LICENSE_PUBLIC_KEY` in
   `frontend/src/offline/terminal/license.mjs`) and verifies the
   token offline in the desktop host. A stolen portal database
   cannot forge licenses without the private key.
3. The customer enters the server URL + activation key in
   **Settings → Subscription**. The app calls `POST /api/activate`,
   verifies the signed token, and applies the plan's modules like
   the Settings → Modules toggles. Overview, Billing and Settings
   are always on; billing is never blocked and data is never locked.
4. The app re-verifies quietly after unlock when the last check is
   over a day old (`POST /api/verify`). Offline, a **14-day grace**
   from the last successful verification applies; after that (or on
   expiry/revoke) the store degrades to the core modules until it
   verifies again. Module toggles, renewals and revokes on the
   portal therefore take effect on the app's next refresh.
5. Keys bind to devices (`maxDevices` per subscription, default 1).
   Deactivating in the app returns that PC to trial; use
   **Reset devices** here when a customer changes PC without
   deactivating first.

## One-time setup

```bash
cd portal
node scripts/keygen.mjs          # writes private-key.pem, prints public key
node scripts/hash-password.mjs 'a-long-admin-password'
```

Paste the printed public key into `LICENSE_PUBLIC_KEY` in
`frontend/src/offline/terminal/license.mjs` and rebuild/redistribute
the app. **The public key shipped in the repo is a placeholder whose
private half was discarded** — activations will fail verification
until you do this step with your own keypair. Back up
`private-key.pem` somewhere safe: losing it means every customer
must re-activate under a new keypair (and a rebuilt app); leaking it
means anyone can forge licenses.

## Run it

```bash
PORT=8787 \
PORTAL_ADMIN_PASSWORD_HASH='scrypt:...:...' \
PORTAL_SECRET='a-long-random-string' \
node server.mjs
```

Environment variables:

| Variable | Meaning |
| --- | --- |
| `PORT` | Listen port (default 8787) |
| `PORTAL_DATA` | State file (default `portal/data.json`) |
| `PORTAL_PRIVATE_KEY` | PEM private key inline (`\n` escapes allowed) |
| `PORTAL_PRIVATE_KEY_FILE` | Path to the PEM file (default `portal/private-key.pem` if present) |
| `PORTAL_ADMIN_PASSWORD_HASH` | From `scripts/hash-password.mjs` (required) |
| `PORTAL_SECRET` | Session-cookie signing secret (recommended; derived from the password hash if unset) |
| `PORTAL_COOKIE_SECURE=1` | Force the `Secure` cookie flag (set behind HTTPS) |

`private-key.pem`, `data.json` and `.env` are gitignored — never
commit them. Back up `data.json` (customers/subscriptions/keys) and
the private key together.

## Deploy on a VPS (example)

Any $5 VPS with Node 20+ works. Put the portal behind a reverse
proxy that terminates HTTPS (the app requires an `https://` license
server URL, localhost excepted for testing):

```nginx
server {
    server_name license.example.com;
    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $remote_addr;
    }
    # TLS via certbot: certbot --nginx -d license.example.com
}
```

Keep it running with systemd:

```ini
[Unit]
Description=POS Awesome portal
After=network.target

[Service]
WorkingDirectory=/opt/pos-portal
Environment=PORT=8787
Environment=PORTAL_ADMIN_PASSWORD_HASH=scrypt:...
Environment=PORTAL_SECRET=...
Environment=PORTAL_COOKIE_SECURE=1
ExecStart=/usr/bin/node server.mjs
Restart=always
User=portal

[Install]
WantedBy=multi-user.target
```

Then give customers `https://license.example.com` as the license
server URL plus their activation key.

## API

```
POST /api/activate  { "key": "XXXX-XXXX-XXXX-XXXX", "deviceId": "..." }
POST /api/verify    { "key": "...", "deviceId": "..." }   (or { "token": "..." })
GET  /api/health
```

Responses: `200 { status: "active", token, plan, customer, modules,
expiry }`, `200 { status: "revoked" }`, `200 { status: "expired",
expiry }`, `404` unknown key, `409` device limit reached. CORS is
open (`*`) because the desktop app calls from a local origin and the
API is key-authenticated with no cookies; admin pages are
cookie + CSRF protected and rate-limited.

## Tests

```bash
cd portal && npm test
```

Covers admin login, customer/plan/subscription/key creation,
activate/verify (including signature verification and tamper
rejection), module toggling, device binding/reset, revoke/restore,
expiry and CSRF.
