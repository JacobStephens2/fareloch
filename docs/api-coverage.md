# Fareloch app and API coverage

Use this map to check the outcome of an app action against its HTTP equivalent. Paths are relative to `/api`. Dates are local calendar dates chosen by the caller. Fareloch does not store an account time zone.

[The delegation decision](adr/0003-delegated-account-access.md) covers signed-in tracking, including the calculations the app currently performs on the device. The [agent guide](../public/agents.md) gives examples. The server publishes the [OpenAPI contract](../server/src/openapi.ts) at `/api/openapi.json`. Each read is available to either token type. Mutations require write access.

## Signed-in workflows

| App action | HTTP operations | What to check |
| --- | --- | --- |
| View a day | `GET /dashboard/{date}`, `GET /meals/{date}`, `GET /workout-days/{date}`, `GET /daily-checks/{date}`, `GET /auth/me` | The dashboard selects rest or workout targets, sums entries, calculates remaining amounts and grades each meal against one quarter of the daily target. |
| Review a range | `GET /meals/totals/{startDate}/{endDate}` | The range includes both endpoints. Dates without entries have no row. |
| Mark a workout or a daily check | `PUT /workout-days/{date}`, `PUT /daily-checks/{date}` | Set an explicit boolean. Creatine and Carotenoids are independent of the workout flag. |
| Find foods and recipes | `GET /foods/entered`, `GET /foods/search`, `GET /recipes` | Set `includeLogFood=true` to combine entered foods, matching recipe names, saved foods and external candidates. |
| Browse Recent and My Foods | `GET /foods/recent`, `GET /foods/custom` | Recent shows up to 20 foods. My Foods lists manual foods. |
| Select an external result or scan a barcode | `POST /foods/save-external`, `GET /foods/barcode/{code}` | The app sends the decoded number. A write token saves a new result. A read-only token can preview it without saving. Use the returned food ID for subsequent entries. |
| Create or maintain a food | `POST /foods`, `PUT /foods/{id}`, `DELETE /foods/{id}` | A saved food has one default serving. The app can calculate calories from grams or accept a calorie override. |
| Add one serving or choose a quantity | `POST /nutrition/preview`, `POST /meals` | Food and recipe IDs belong to separate collections. For household measures the app converts quantity to default servings and sends a unit label and scale. |
| Quick Add | `POST /meals/quick` | A manual entry has no food or recipe link. |
| Edit or remove a meal entry | `PUT /meals/{id}`, `DELETE /meals/{id}` | The editor rescales a linked entry from its saved nutrition, even if the underlying recipe has changed. |
| Copy Previous Day | `POST /meals/copy` | The app selects the previous calendar date. Copy appends entries and leaves existing entries, workout status and checks alone. |
| Inspect or edit a recipe | `GET /recipes`, `GET /recipes/{id}`, `POST /recipes`, `PUT /recipes/{id}` | Each ingredient occurrence has its own quantity. An ingredient array replaces the full list. Manual nutrition covers the whole recipe and overrides the ingredient sum. |
| Duplicate or delete a recipe | `POST /recipes/{id}/copy`, `DELETE /recipes/{id}` | Duplication uses the saved recipe. |
| View weight and waist | `GET /weight?limit=90`, `GET /auth/me` | Set `includeSummary=true` to calculate the seven-day trend and compare the latest waist against the ceiling. |
| Log, correct or remove a reading | `POST /weight`, `PUT /weight/{id}`, `DELETE /weight/{id}` | A new log can replace a reading at the same day and time. An edit by ID preserves omitted fields. Logging weight also changes the profile weight. |
| Change profile or targets | `GET /auth/me`, `PUT /auth/me`, `GET /phase-presets`, `PUT /phase-presets/{phase}` | Includes first name, height, waist ceiling, daily targets and workout targets. A phase preset sets both target groups together. |
| Export records | `GET /meals/export/csv`, `GET /weight/export/csv` | Each returns the account's full CSV history for that collection. |

## Account and device actions

The account owner controls authentication and API tokens. Registration, login and logout use `POST /auth/register`, `POST /auth/login` and `POST /auth/logout`. Verification uses `POST /auth/verify-email` and `POST /auth/resend-verification`. Password changes and recovery use `POST /auth/change-password`, `POST /auth/forgot-password` and `POST /auth/reset-password`.

Token management requires an owner login via the existing session cookie or login Bearer token.

| Owner action | HTTP operation | Input and result |
| --- | --- | --- |
| List tokens | `GET /tokens` | Returns `tokens` with IDs, names, access, creation, expiration and last use. |
| Create a token | `POST /tokens` | Send `name` (1–80 characters), `currentPassword`, optional `access` (`read` or `write`) and `expiresInDays` (30, 90 or 365). A 201 response contains metadata in `token` and the one-time `secret`. |
| Revoke a token | `DELETE /tokens/{id}` | Removes the owner's token and its saved retry results immediately. |

The device owns camera access, theme selection, app navigation, offline search snapshots and guest data, including sample data. Guest search and barcode lookup still contact the server.

## Photo logging

The [paid analysis decision](adr/0005-paid-photo-analysis-access.md) reserves the following routes for first-party sign-in. Neither delegated token scope grants access. Confirmed entries appear in the normal meal log and remain editable through the tracking API.

| Operation | Behavior |
| --- | --- |
| `GET /photos/access` | Check verification, remaining daily analyses, reset time and any reason analysis is blocked. |
| `POST /photos/analyze` | Submit a fresh request ID, a resized JPEG data URL and optional context. Returns draft foods only. Duplicate IDs cannot trigger a second provider call. |
| `POST /photos/confirm` | Submit that account's analysis ID, selected date, meal type and reviewed items. The same confirmation can be safely retried. |
| `POST /photo-admin/login`, `POST /photo-admin/logout` | Open or close an independent administrator session. |
| `GET /photo-admin/report` | Return account access, limits and usage metadata for reports and CSV. |
| `PUT /photo-admin/limits`, `PUT /photo-admin/access` | Change site limits or suspend and restore a specific account's analysis access. |
