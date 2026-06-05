# CodeSync — Collaborative IDE

Real-time collaborative editor (Google Docs–style sync) with multi-language support, chat, permissions, file/folder workspace, GitHub push, and optional WebRTC.

## Run locally

```bash
cd backend
npm install
npm start
```

Open **http://localhost:3000**

Optional server tokens (see `.env.example`):

```bash
VERCEL_TOKEN=...      # optional — users can paste in Deploy Hub
RENDER_API_KEY=...    # optional
```

## Deploy your project (GitHub → Vercel → Render)

1. Open the **Deploy** tab (rocket icon) in the left dock.
2. **GitHub** — create a repo on GitHub, paste a `ghp_` token with `repo` scope, enter `owner/repo`, push files.
3. **Vercel** — [create a token](https://vercel.com/account/tokens), connect the same GitHub repo in Vercel, then **Deploy to Vercel**.
4. **Render** — [API key](https://dashboard.render.com/u/settings#api-keys), then **Deploy to Render** (creates a web service from your repo).
5. Or use **Push & Deploy All** to run the full pipeline in one step.

CodeSync auto-generates `vercel.json` and `render.yaml` for `frontend/` + `backend/` workspaces when the checkbox is enabled.

### Host CodeSync itself

| Platform | Config |
|----------|--------|
| **Vercel** | Root `vercel.json` — API routes + static frontend |
| **Render** | Root `render.yaml` — `cd backend && npm start` |

## Features

- **Live collaboration** — incremental edits, remote selections, debounced Firestore sync
- **All languages** — Monaco with broad syntax support (JS, TS, Python, Go, Rust, PHP, Ruby, SQL, etc.)
- **Permissions** — owner / editor / viewer; owners and editors can pass edit access via Share → Permissions or chat
- **Chat** — room chat (Firebase or sandbox); access requests with Allow/Deny
- **Parallel editing** — each collaborator can open different files (e.g. `frontend/` vs `backend/`)
- **Files & folders** — create, rename, delete in the explorer
- **Deploy Hub** — GitHub push, Vercel deploy, Render deploy (one-click pipeline)
- **Layout** — hide sidebar panels (Settings, Git, Video…) and collapse sidebar/preview to widen the editor

## Firebase (optional)

Configure in **Settings → Configure API Keys**, or use **Sandbox Mode** (same machine, multiple tabs via `BroadcastChannel`).

## Hackathon tips

1. Share room URL with hash: `http://localhost:3000/#room_abc123`
2. First joiner becomes **owner**; others start as **viewer** until allowed to edit
3. Use **Settings → Show/hide sidebar panels** to hide clutter
4. Install languages under **Extensions** dock tab
