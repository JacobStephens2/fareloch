# Threat model

This states what Fareloch protects, who can reach it, and which risks are accepted, so a security review rates findings against a stated scope instead of assuming the worst. Read it before rating a finding.

## What this protects

- **The production site at `https://fareloch.app`** (legacy alias `macros.stephens.page` 301s to it). Apache on stephens.page serves the Vite build from `dist/` and proxies `/api` to the Express server in `server/src/index.ts` on `127.0.0.1:3457`, run by the `macros-api` systemd unit (`DEPLOYMENT.md`).
- **Account data in one SQLite file**, `server/data/macros.db` (`server/src/db.ts`): email, name, bcrypt password hashes (`server/src/account-auth.ts`), profile measurements and targets, meal logs, custom foods, recipes, weight and waist readings, workout days, daily checks, email-verification and password-reset tokens, API token digests and metadata, and replayable write results. This is health data about real people and is the main asset.
- **Server secrets**, set in the systemd environment and never in the repo: `JWT_SECRET`, `SMTP_USER`, `SMTP_PASS`, `USDA_API_KEY`, `FATSECRET_CLIENT_ID`, `FATSECRET_CLIENT_SECRET`.
- **The deploy path.** `.github/workflows/deploy.yml` runs on every push to `main` and SSHes to `jacob@stephens.page` with the `DEPLOY_KEY` repository secret, pinned to the host key in the workflow, and asks the host to deploy that commit SHA.
- **The Android build** (`android/`, Capacitor app id `app.fareloch`), built and signed locally by Jacob, not in CI. It loads the bundled web build and calls `https://fareloch.app/api`.

## Who can supply input, and how far each is trusted

| Principal | Trust | Reaches the code through |
|---|---|---|
| Jacob Stephens (sole maintainer) | Full. The only account with write access, the only release approver and the only deployer. | Commits, tags, workflow dispatch, repository settings |
| thirdshift agents running as Jacob's account | Full, the same as the maintainer (unattended Harness sessions are trusted by design). | Pull requests reviewed by CI and the Security review |
| Anonymous visitors | Untrusted | `/api/auth/register`, `login`, `verify-email`, `forgot-password`, `reset-password`, `logout` (`server/src/routes/auth.ts`); `/api/foods/search` and `/api/foods/barcode/:code` (`server/src/routes/foods.ts`); `/api/health` and `/api/openapi.json` |
| Signed-in users | Untrusted toward every other account | All other `/api/*` routes in `server/src/routes/`, with a JWT cookie or `Authorization: Bearer` header |
| Agents with an API token | Delegated access to one account, including profile email, measurements and full CSV exports | Tracking operations described at `/api/openapi.json`. Only write tokens can modify tracking data. |
| Food data providers (Open Food Facts, USDA FoodData Central, FatSecret) | Untrusted data | Responses parsed in `server/src/external-food-lookup.ts` |
| OpenAI | Receives a resized photo and optional note after explicit submission. Treat returned foods and values as untrusted estimates. | `server/src/photo-provider.ts` |
| Verified photo administrator | Cross-account access to email, photo usage, costs and access controls only | Separate admin session on `admin.fareloch.app`, enforced in `server/src/routes/photo-admin.ts` |
| Upstream GitHub-owned actions (`actions/*`, `github/*`) and the npm registry | Trusted platform. A compromise of these is out of scope except as defence in depth. | CI and release workflows |
| Third-party actions and dependencies | Partly trusted. Pinning and lockfile integrity are expected. | CI, release workflows, lockfile |

## Boundaries this project enforces

- **Paid photo analysis.** The API keeps `OPENAI_API_KEY` on the server. Only verified owner logins may analyze or confirm. A short SQLite transaction reserves the daily slot and estimated cost before each provider call. No photo, optional context or provider response is stored in SQLite. A confirmation digest permits retries. Only the reviewed entries become part of the meal log.
- **Photo administration.** The verified administrator uses an independent host-only cookie and a separate build. The admin API checks the account, verification and login version on each request. The dashboard reads account emails, controls and usage metadata. The SMTP queue retains pending notice text until delivery. Email notices exclude the photo, note and foods. [Photo deployment](DEPLOYMENT.md#photo-logging-and-administration) documents the dedicated host and administrator configuration.

- **Authentication.** `server/src/middleware/auth.ts` verifies a JWT signed with `JWT_SECRET` (30-day expiry) from the `token` cookie (`httpOnly`, `SameSite=Strict`, `Secure` in production) or a Bearer header, and accepts it only while its token version matches the account (`server/src/account-auth.ts`). Password change, completed password recovery, and logout advance that version. Logout stays anonymous: it clears the cookie, and advances the version only for the account identified by a presented login token whose version is still current. Tracking endpoints verify a login or API token. An explicit authorization header takes precedence over cookies.
- **API tokens.** An owner login and current password are required to create one. Settings reveals the secret once. The server stores a SHA-256 digest of a credential with 32 random bytes. Credentials travel only as Bearer headers. Each request checks expiration and records last use. API tokens cannot manage logins, email verification, passwords or other tokens. Logout preserves API tokens. Password changes and completed recovery revoke them all. Read-only tokens can submit nutrition previews, but barcode lookups with these tokens never save a food.
- **Retries.** Keyed tracking mutations store a request fingerprint and successful JSON result in the same transaction. Results can contain health data. The same token can replay them for 24 hours. Cleanup runs on startup, hourly and during keyed writes. Revoking the token deletes its results.
- **Account isolation.** Every stored read and write binds the caller's `userId` from the verified token into the SQL (`food-storage.ts`, `meal-log.ts`, `signed-in-recipe.ts`, `weight-mutations.ts`, `profile.ts`). Ids in the URL or body never select another account's rows. On the device, the web PWA worker (`vite.config.ts`) precaches the app shell only and never stores or serves `/api/` responses; signed-in logout (`auth.logout` in `src/api.ts`) deletes the `api-cache` that earlier workers filled.
- **Credentials and tokens.** Passwords are bcrypt-hashed; verification and reset tokens are 32 random bytes from `crypto.randomBytes` (`server/src/account-auth.ts`).
- **Abuse limits.** `express-rate-limit` in `server/src/index.ts` caps login, admin login, registration, verification resends, password recovery and token creation at a combined 10 requests per minute per IP. All of `/api` shares a 120-request limit. Express trusts the local Apache proxy over loopback.
- **Cross-origin access.** `server/src/index.ts` echoes CORS credentials only for a fixed origin list (`fareloch.app`, the legacy alias, Capacitor and localhost dev origins).
- **SQL.** Queries are `better-sqlite3` prepared statements. Request values are bound parameters; interpolated fragments are column names and joins fixed in code.
- **CI.** `.github/workflows/ci.yml` and `deploy.yml` run with `contents: read` and never run on fork code with secrets: deploy triggers only on push to `main` or dispatch.

## Accepted risks (rate low or informational)

- **Single-maintainer release path.** A finding that requires a second account with write access who is not the release approver has no crossed boundary while Jacob is the only writer. Rate it low and note that it becomes relevant if a collaborator is added.
- **Upstream platform compromise.** A finding whose only path is a compromised or re-pointed GitHub-owned action tag, or a compromised npm CLI release, is defence in depth. Rate it low. Third-party actions pinned by mutable tag remain worth fixing at low.
- **Open registration.** Anyone can create an account. Account creation alone is a feature, not a finding.
- **Shared barcode cache.** A barcode lookup by an anonymous caller stores the provider's result as a `foods` row with no owner, which every caller can then read (`foodVisibleToCaller` in `server/src/food-storage.ts`). These rows hold public product nutrition data only.
- **The food pack is public.** `/foods-pack/` serves static product data to anyone, from any origin, without cookies. The client checks files against the checksums in the manifest, which guards against damage and not against someone who controls the site. A search or a barcode scan before the download fetches parts of the pack, so the site's access log can hint at what was searched or scanned, as `/api/foods/search` and `/api/foods/barcode/:code` already do.
- **Guest mode stays on the device.** Guest data lives in the browser's `localStorage` (`src/local-db.ts`) and never reaches the server. Anyone with the unlocked device can read it.
- **Anonymous food search reaches paid providers.** `/api/foods/search` and `/barcode` work without sign-in and spend the server's provider quota, bounded by the `/api` rate limit.

## Out of scope

- Vendored and third-party code.
- Denial of service by volume against shared hosting.
- Attacks that need access to Jacob's own devices or GitHub account.
- The host's Apache, TLS and systemd configuration, and the host-side deploy command, which live outside this repo.
