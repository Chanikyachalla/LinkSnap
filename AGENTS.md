# Project: LinkSnap
Readable profile links: /username/platform redirects to the real URL.

## Stack
Backend: Node.js LTS, TypeScript (strict, ESM), Express 5, PostgreSQL with pg and
plain SQL, Redis with ioredis 5, BullMQ 6.
Frontend (in client/): React, TypeScript, Vite, React Router, Tailwind CSS.
No ORM, no Next.js, no server templates.

## Rules
- Build only the step I ask for. Do not add features.
- Check the installed version of each library and follow its current docs.
- Server relative imports end in .js (NodeNext).
- Routes handle HTTP only. Business logic lives in src/services.
- Every SQL query uses $1 parameters.
- pg returns BIGINT as a string, so ids are strings in TypeScript.
- Public routes /:username and /:username/:slug are always registered last.
- Never print, read aloud or commit secrets. Never edit .env; edit .env.example.
- After a step: run npm run typecheck and the tests, then explain in simple words
  what you built and why.

## Folders
src/{config,db,redis,queues}.ts, src/app.ts, src/server.ts, src/worker.ts,
src/routes, src/services, src/middleware, src/utils, src/scripts,
migrations, client, test
