# DeployDesk local project inspector

This dependency-free Node/Python app accepts a project ZIP and performs bounded static checks without running its code. Locally, run `npm start`, then open `http://127.0.0.1:3000`. In production, Railway provides `PORT` automatically and the server listens on `0.0.0.0`.

## Railway deployment

1. Deploy this repository in Railway.
2. Railway will build the included Dockerfile.
3. Add no secrets to source; the panel does not need a Telegram or WhatsApp token.
4. The public health endpoint is `/api/health`.
5. Use the generated Railway URL for preview. Add authentication before accepting untrusted public ZIP uploads.

## Checks performed

- ZIP structure, path traversal, symlink, entry count, file size, and compression-ratio checks.
- `package.json` JSON parsing and a warning when a root `start` script is missing.
- JavaScript syntax parsing with `node --check` and Python syntax parsing with `ast`.
- Heuristic scans for common Telegram/WhatsApp-style tokens; findings reveal file and line only, never the token value.
- The uploaded ZIP is held in a temporary directory and removed after inspection.

## Not a deployment service

This app does **not** execute uploaded files, retrieve a GitHub repository, create WhatsApp pairing/session codes, extract or use credentials, or deploy to Railway. A clean static check is not proof that a project builds or is safe. For a real deployment, connect an approved source through Railway and review build/runtime logs there. Use only authorized projects, official WhatsApp Business Cloud API/Telegram Bot API, and provider-side secret variables. Revoke any token found in source and replace it in the provider settings.

The server binds to `127.0.0.1` by default and is intended for local use. Do not expose it publicly without adding authentication and deployment-specific hardening.
