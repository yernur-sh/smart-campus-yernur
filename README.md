# Smart Campus Room Availability Checker

Watson 101 (Watson Hall) demo with five fictional rooms, fictional bookings, an adjustable clock in minutes, no login and no database.
`src/lib/booking.ts` gives the verdict. The **Explain availability** card (Practice 11) only rewords that verdict, using an offline mock model by default.

In Practice 13 this code is the starting point for a team workflow: issues, a feature branch, a pull request, review and a protected merge into `main`.

## Getting started

You need Node.js 24+ (the test loader uses `module.registerHooks`) and npm.

```bash
git clone <repository-url>
cd smart-campus-yernur
npm ci
npm run dev
```

## Verification commands

| Command | What it checks |
| --- | --- |
| `npm test` | booking rules, assistant tests and the over-limit regression tests |
| `npm run lint` | ESLint |
| `npm run typecheck` | TypeScript for `src/` and `server/` |
| `npm run build` | Vite production build |

The workflow `.github/workflows/ci.yml` runs the same commands on pull requests to `main`.

## Rules the checker must keep

1. Start strictly after the current time.
2. Length greater than 0 and not more than 120 minutes.
3. No overlap with an existing booking (back-to-back is fine).
4. A blocked room is never available.
5. The verdict is clear and the booking list is not modified.
6. Wrong input gets a message a student can act on.

## Contributing

Create an issue first, then a branch such as `fix/<short-name>`, and open a pull request. A teammate reviews it; nobody approves their own pull request. Secrets, `.env` files, `node_modules/` and `dist/` stay out of Git.
