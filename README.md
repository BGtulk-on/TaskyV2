# Tasky

Tasky is a task management application built for hierarchical organization and team collaboration using a recursive task tree.

## Core Features

- Hierarchical task management with unlimited nested subtasks
- Task sharing and contributor management
- User profiles with compressed avatar uploads and account settings
- Configurable sorting, auto-assign, and interaction preferences
- Dual runtime support: standalone Express server and Vercel serverless API sharing a single handler (`server/src/handler.js`)

## Live Demo

[tasky.bgtulk.dev](https://tasky.bgtulk.dev)

## Screenshots

![Tasky Interface](./client/public/screenshots/image.png)

![Tasky Features](./client/public/screenshots/image2.png)

## Tech Stack

- Frontend: React 19, Vite, Axios, Context API
- Backend: Node.js (`>=20.19.0`), Express 5, shared handler for Vercel serverless (`api/index.js`)
- Database: PostgreSQL (`pg` for standard/local PostgreSQL, `@neondatabase/serverless` automatically when the hostname ends in `.neon.tech`)
- Authentication: JWT with `jti` revocation stored in PostgreSQL, bcryptjs password hashing, Google & GitHub OAuth
- Security: Helmet headers, strict CORS, input validation, and PostgreSQL-backed rate limiting

## Prerequisites

- Node.js `>= 20.19.0`
- PostgreSQL database (local PostgreSQL or Neon)

## Getting Started

### Installation

1. Clone the repository.
2. Run `npm install` in the root directory. This installs root, `server/`, and `client/` dependencies.

### Environment Variables

#### Server / Vercel (`server/.env` or hosting environment)

| Variable | Required | Description |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection string (uses Neon driver automatically for `*.neon.tech` hosts, `pg` otherwise). |
| `JWT_SECRET` | Yes | Non-empty secret used to sign and verify JWTs. Server refuses to start (or returns 500 in serverless mode) when unset. |
| `GOOGLE_CLIENT_ID` | Optional | Google OAuth client ID for `/login_google`. |
| `GITHUB_CLIENT_ID` | Optional | GitHub OAuth app client ID for `/login_github`. |
| `GITHUB_CLIENT_SECRET` | Optional | GitHub OAuth app client secret for `/login_github`. |
| `CORS_ORIGIN` | Optional | Allowed origin(s). Comma-separated list for Express (defaults to `http://localhost:5173`); single header value for Vercel (defaults to `*`). |
| `PORT` | Optional | Express server port (defaults to `3001`). |

#### Client (`client/.env`)

| Variable | Required | Description |
| --- | --- | --- |
| `VITE_GOOGLE_CLIENT_ID` | Optional | Google OAuth client ID exposed to the browser. |
| `VITE_GITHUB_CLIENT_ID` | Optional | GitHub OAuth client ID used to initiate the OAuth redirect. |

### Automatic Database Initialization

No manual migrations are required. On Express startup (and lazily once per cold start in Vercel serverless mode), `initDb()` in `server/src/schema.js` idempotently creates the `users`, `tsk_list`, `task_shares`, `revoked_tokens`, and `rate_limits` tables, adds foreign keys and unique constraints safely on existing databases (after cleaning orphaned or duplicate `task_shares` rows), and creates the required indexes.

### Running the Application

1. Start the backend server:
   ```bash
   npm run dev
   ```
2. In another terminal, start the Vite dev server:
   ```bash
   cd client && npm run dev
   ```

## Testing & Linting

- Run the backend integration test suite (uses `TEST_DATABASE_URL` if set, otherwise starts and tears down a temporary local PostgreSQL 16 cluster via `/usr/lib/postgresql/16/bin/initdb` & `pg_ctl`):
  ```bash
  npm test
  # or directly:
  cd server && npm test
  ```
- Lint the frontend:
  ```bash
  cd client && npm run lint
  ```
- Build the frontend for production:
  ```bash
  npm run build
  ```

## Security Notes

- Password hashing uses `bcryptjs` (salt rounds: 10) with complexity validation on both registration and profile password updates.
- JWTs include a unique `jti` and are revoked persistently in PostgreSQL on `POST /logout`; all auth failures return `401`, while `403` is reserved for permission denials.
- Rate limiting is persisted atomically in PostgreSQL (`10 req / 60s` on auth endpoints, `300 req / 15m` on general endpoints) with `Retry-After` headers.
- GitHub OAuth exchanges codes via POST body and accepts only verified email addresses; Google OAuth rejects unverified emails.
