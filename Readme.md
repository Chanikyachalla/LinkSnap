# LinkID

**Readable links for your online profiles.**

Instead of sharing a long or random-looking URL, you share one that says what it is:

```
https://LinkSnap/chanikya/leetcode   ->  chanikya's LeetCode profile
https://LinkSnap/chanikya/github     ->  chanikya's GitHub
https://LinkSnap/chanikya            ->  all of chanikya's public links
```

If a profile address changes, you edit it once. Every place you already shared the short link keeps working.

---

## Contents

- [Features](#features)
- [Tech stack](#tech-stack)
- [Architecture](#architecture)
- [How the main flows work](#how-the-main-flows-work)
- [Design decisions](#design-decisions)
- [Data model](#data-model)
- [API](#api)
- [Security](#security)
- [Project structure](#project-structure)
- [Running locally](#running-locally)
- [Testing](#testing)
- [Deployment](#deployment)
- [Limitations](#limitations)
- [How to scale](#how-to-scale)

---

## Features

- Sign up with a username that becomes part of your links
- Paste a URL and the platform is detected from its domain (GitHub, LeetCode, LinkedIn and more)
- Edit, hide or delete links at any time
- Public profile page at `/username` with link previews
- Click counts per link and per day, with common bots excluded
- Redis caching, rate limiting and background processing

## Tech stack

| Layer | Choice | Used for |
| --- | --- | --- |
| Language | TypeScript (strict) | Backend and frontend |
| Server | Node.js, Express 5 | API, redirects, serving the React build |
| Database | PostgreSQL with `pg`, plain SQL | Permanent data |
| Cache and queue store | Redis with `ioredis` | Cache, rate limits, job queue |
| Background jobs | BullMQ | Click counting |
| Frontend | React, Vite, React Router, Tailwind CSS | Dashboard and public pages |
| Auth | JWT in an httpOnly cookie, bcrypt | Login |
| Validation | zod | Environment settings |

---

## Architecture

LinkID is **one web service** backed by two data stores.

```mermaid
flowchart LR
    U[Browser] -->|pages, API, short links| W

    subgraph S[One Node.js service]
        W[Express app]
        K[Click worker]
    end

    W -->|read and write| P[(PostgreSQL)]
    W -->|cache, rate limits| R[(Redis)]
    W -->|add click job| R
    R -->|take click job| K
    K -->|save click| P
```

| Part | Responsibility | If it fails |
| --- | --- | --- |
| Express app | Handles every request | The whole site is down |
| PostgreSQL | Source of truth for users, links and clicks | Cached redirects still work; everything else fails |
| Redis | Speed layer and job queue | Redirects fall back to PostgreSQL; rate limits are skipped; new clicks are not counted |
| Click worker | Moves click jobs into PostgreSQL | Jobs wait in Redis until it returns |

The worker runs inside the web process when `RUN_WORKER=true`. It can also run as a separate process (`src/worker-main.ts`) without code changes.

### Layers in the backend

```
routes      read the request, send the response
middleware  login check, rate limit, errors
services    business rules and SQL
db / redis  connections
```

Routes never contain business logic, so a rule is written once and can be tested on its own.

---

## How the main flows work

### 1. Redirect: `GET /asha/leetcode`

This is the most frequent request, so it does as little work as possible.

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as Express
    participant R as Redis
    participant P as PostgreSQL

    B->>A: GET /asha/leetcode
    A->>R: get link:asha:leetcode
    alt found in cache
        R-->>A: target URL
    else not in cache
        A->>P: find public link
        P-->>A: row or nothing
        A->>R: save the result
    end
    A-->>B: 302 to the target (or 404)
    A-)R: add click job (not awaited)
```

- The username and slug are checked against a pattern first. Invalid ones get a 404 without touching a database.
- A found link is cached for 3600 seconds plus a random 0 to 300.
- A missing link is cached for 30 seconds.
- The response uses **302** with `Cache-Control: no-store`, so the browser asks again next time and edits apply at once.

### 2. Editing a link

1. Check that the link belongs to the logged-in user.
2. Write the change to PostgreSQL.
3. Delete the cached key. If the slug changed, delete both the old and new keys.

The database is written first. Deleting the cache first would let another request save the old value again before the update finished.

### 3. Counting a click

```mermaid
flowchart LR
    A[Redirect] -->|job with eventId| Q[Redis queue] --> K[Worker]
    K --> E[(click_events)]
    K --> D[(daily_link_stats)]
```

- Each click gets a unique `eventId` before it is queued.
- The worker inserts the event with `ON CONFLICT DO NOTHING` and increases the daily total **only if the insert happened**, in one SQL statement. A retried job therefore counts once.
- Failed jobs are retried up to 5 times with growing delays.
- Bot visits are stored but not added to the totals.
- Days are calculated in the `Asia/Kolkata` time zone.

### 4. Login

1. The password is checked against its bcrypt hash.
2. The server signs a JWT that lasts one day and sets it as a cookie.
3. Later requests are verified from the signature, with no session lookup.

### 5. Frontend

In development, Vite serves React on port 5173 and forwards `/api` to Express on port 3000. In production, React is built into static files that Express serves.

For `/asha`, Express inserts the page title and Open Graph tags into `index.html` before sending it, so link previews work without running JavaScript.

---

## Design decisions

| Decision | Why | What it costs |
| --- | --- | --- |
| One service, not microservices | Simple to build, deploy and debug | Web and worker share CPU and memory |
| PostgreSQL as source of truth | Relations and unique constraints | Needs caching for very high read traffic |
| Cache-aside with Redis | Only requested links use memory; Redis can be emptied safely | First visit is slower |
| Random extra cache time | Stops many keys expiring together | Lifetimes are less predictable |
| Caching missing links | Repeated bad addresses don't reach the database | A short-lived extra entry per bad address |
| 302 instead of 301 | Edits take effect and every click is seen | Every click reaches the server |
| Queue for clicks | Redirects don't wait for database writes | Counts appear slightly late |
| Daily totals table | The dashboard reads few rows | The same information is stored twice |
| Plain SQL, no ORM | Queries are visible and easy to reason about | More code and manual types |
| React with Vite, not Next.js | One deployment and a clear backend | No server-side rendering of pages |
| Usernames can't change | Shared links never break | Less flexibility for users |

---

## Data model

```mermaid
erDiagram
    users ||--o{ links : owns
    links ||--o{ click_events : receives
    links ||--o{ daily_link_stats : summarised_in

    users {
        bigint id PK
        text username UK
        text email UK
        text password_hash
    }
    links {
        bigint id PK
        bigint user_id FK
        text slug
        text url
        text title
        boolean is_public
    }
    click_events {
        uuid event_id PK
        bigint link_id FK
        timestamptz clicked_at
        text referrer
        boolean is_bot
    }
    daily_link_stats {
        bigint link_id PK
        date day PK
        int clicks
    }
```

- `UNIQUE (user_id, slug)`: each user has one link per slug, and two users can both have `github`.
- Deleting a user or link also deletes its click data.
- The schema is in `migrations/`. Applied files are recorded in `schema_migrations`.

---

## API

| Method and path | Login | Purpose |
| --- | --- | --- |
| `POST /api/auth/register` | No | Create an account |
| `POST /api/auth/login` | No | Log in |
| `POST /api/auth/logout` | No | Clear the cookie |
| `GET /api/auth/me` | Yes | Current user |
| `GET /api/links` | Yes | List your links |
| `POST /api/links` | Yes | Add a link |
| `PATCH /api/links/:id` | Yes | Edit a link |
| `DELETE /api/links/:id` | Yes | Delete a link |
| `GET /api/stats?days=7` | Yes | Click totals |
| `GET /api/users/:username` | No | Public profile data |
| `GET /health` | No | Service is running |
| `GET /health/db` | No | Database is reachable |
| `GET /:username` | No | Profile page |
| `GET /:username/:slug` | No | Redirect |

Common errors: `400` invalid input, `401` not logged in, `403` wrong origin, `404` not found, `409` already taken, `429` too many requests.

---

## Security

- Passwords are stored as bcrypt hashes (cost 12).
- The login cookie is `httpOnly`, `sameSite=lax`, and `secure` in production.
- Every query is parameterised.
- Every change filters by `user_id`, so users can't touch each other's links.
- Only `http` and `https` targets are accepted.
- Platform detection matches the exact domain or a real subdomain.
- Changing requests from another origin are rejected.
- `helmet` headers and a 10 KB request body limit.
- Rate limits per IP: login 5 per minute, register 10 per hour, new links 30 per hour.
- Usernames such as `api`, `login` and `admin` are reserved.

---

## Project structure

```
linkid-app/
├── src/
│   ├── app.ts           # builds the Express app
│   ├── server.ts        # starts it
│   ├── worker.ts        # click worker
│   ├── worker-main.ts   # runs the worker alone
│   ├── config.ts        # validated settings
│   ├── db.ts
│   ├── redis.ts
│   ├── queues.ts
│   ├── routes/
│   ├── services/
│   ├── middleware/
│   ├── utils/
│   └── scripts/         # migrations runner
├── migrations/
├── client/              # React app
└── test/
```

---

## Running locally

**You need:** Node.js 24 or newer, Docker and Git.

```bash
docker run --name linkid-db -e POSTGRES_PASSWORD=devpass -e POSTGRES_DB=linkid -p 5433:5432 -d postgres:17
docker run --name linkid-redis -p 6379:6379 -d redis:8

npm install
npm install --prefix client
cp .env.example .env      # then fill it in
npm run migrate:dev
```

Start each in its own terminal:

```bash
npm run dev                   # API on http://localhost:3000
npm run dev --prefix client   # React on http://localhost:5173
```

### Environment variables

| Name | Example | Meaning |
| --- | --- | --- |
| `NODE_ENV` | `development` | Mode |
| `PORT` | `3000` | Server port |
| `BASE_URL` | `http://localhost:3000` | Used to build short links |
| `DATABASE_URL` | `postgres://postgres:devpass@localhost:5433/linkid` | PostgreSQL |
| `TEST_DATABASE_URL` | `.../linkid_test` | Database for tests only |
| `REDIS_URL` | `redis://localhost:6379` | Redis |
| `JWT_SECRET` | 32 or more random characters | Signs login tokens |
| `RUN_WORKER` | `true` | Run the worker in the web process |

Never commit `.env`.

---

## Testing

```bash
docker exec linkid-db createdb -U postgres linkid_test   # once
npm run typecheck
npm test
```

Tests cover platform detection, accounts, ownership, redirects, cache updates, behaviour without Redis, duplicate click jobs and rate limits.

---

## Deployment

| Piece | Host |
| --- | --- |
| Web service and worker | Render |
| PostgreSQL | Neon |
| Redis (eviction off) | Upstash |

- **Build:** `npm ci --include=dev && npm ci --include=dev --prefix client && npm run build && npm run migrate`
- **Start:** `npm start`
- **Health check:** `/health`
- Set the environment variables in Render, with `NODE_ENV=production` and `BASE_URL` set to your public address.

---

## Limitations

- On a free plan the service sleeps when idle, so the first visit is slow.
- Clicks are not counted while Redis is unavailable.
- If clearing the cache fails after an edit, the old address can be served until the entry expires.
- Logout removes the cookie, but a copied token stays valid until it expires.
- The fixed-window rate limit allows short bursts at window boundaries.
- No password reset or email verification.
- Bot detection is a simple user-agent check.
- Target links are not checked for being alive or safe.

## How to scale

Make each change only when measurements show the need.

1. Run several web instances. The app keeps no login state in memory.
2. Move the worker to its own process and add more of them.
3. Use a connection pooler and add PostgreSQL read replicas.
4. Use separate Redis instances for cache and queue, since they need different eviction settings.
5. Insert clicks in batches, and partition or delete old `click_events`.
6. Serve static files and public pages through a CDN.