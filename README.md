# Fareloch

A self-hosted PWA for tracking daily macronutrients and calories. Meal logging, food search on the phone or online, barcode scanning, recipe management, weight tracking, and CSV export.

Your food. Your targets. Your data.

Live at **https://fareloch.app** (legacy alias: https://macros.stephens.page)

See [FARELOCH-NAME.md](./FARELOCH-NAME.md) for the rename decision record.

## Features

- **Daily macro dashboard** — calorie ring, carbs/protein/fat progress bars with remaining totals, per-meal targets with color coding
- **Meal logging** — breakfast, lunch, dinner, snacks with per-meal subtotals
- **Food search** — answers as you type from Fareloch's own food pack, then online from Open Food Facts, USDA FoodData Central and FatSecret when needed
- **Foods on this phone** — download the food pack in Settings to search and scan without a signal
- **Barcode scanner** — scan packaged foods using device camera
- **Honest gaps** — a number nobody knows is shown as not known, never as 0
- **Custom foods** — create your own foods with manual macro entry, auto-calculated calories
- **Recipes** — build from ingredients or enter macros manually, custom serving units
- **Weight tracking** - log weight and optional navel waist circumference, with a trend chart and a personal Waist-Thermostat ceiling
- **Copy previous day** — one-tap meal duplication for repetitive diets
- **Tap to edit, swipe to delete** — touch-friendly meal management
- **CSV export** — download meal logs and weight data
- **Dark mode** — automatic via `prefers-color-scheme`
- **Email/password auth** — with email verification and password reset
- **PWA** — installable, service worker for fast loading, TWA-ready for Google Play

## Tech Stack

- **Frontend:** TypeScript, Vite, Chart.js, html5-qrcode, vite-plugin-pwa
- **Backend:** Node.js, Express, better-sqlite3, JWT (httpOnly cookies), bcrypt, nodemailer
- **Hosting:** Apache (reverse proxy), Let's Encrypt SSL, systemd

## Development

Use Node.js 22 or 26. CI installs, typechecks, tests and builds both packages on
both versions, then starts the compiled API and checks `/api/health`.

```bash
# Frontend
npm install
npm run dev          # Vite dev server on :5173, proxies /api to :3457

# Server
cd server
npm install
npx tsc              # Compile TypeScript
node dist/index.js   # Runs on :3457
```

From the repository root, run `npm --prefix server run build` followed by
`npm run test:server-start` to check startup with a temporary database and a
test JWT secret. The check fails on startup deprecation warnings and removes
its temporary data when it finishes.

### Launcher icons

`public/logo.svg` is the artwork source for `scripts/generate-icons.mjs`.
The mark is a bold Fareloch **F** inside an enclosed basin, with the three macro
colors beneath it. The monogram replaces the abstract water shape so the icon
has a clear identity at Android launcher sizes, while retaining the enclosed
loch motif and teal palette from [the naming record](./FARELOCH-NAME.md#8-visual-direction).
After `npm ci`, run `npm run generate:icons` to regenerate the checked-in web,
legacy Android, and adaptive Android icons with the locked Sharp dependency.
Keep the SVG's `background` ID on the background rectangle: the generator hides
it for the transparent adaptive foreground while retaining the existing Android
background layer (`android/app/src/main/res/drawable/ic_launcher_bg.xml`).

The adaptive foreground layers are 108dp (108/162/216/324/432px across the five
densities). The Fareloch monogram, enclosure and macro dots fit inside the
central 66dp safe circle. Run `npx vitest run src/launcher-icons.test.ts` to check transparent
padding, circle and squircle masks, and reproducible generation.

Environment variables for the server (set in systemd service or `.env`):

| Variable | Description |
|---|---|
| `JWT_SECRET` | Secret for signing JWTs |
| `PORT` | Server port (default: 3457) |
| `SMTP_HOST` | SMTP server hostname |
| `SMTP_PORT` | SMTP server port |
| `SMTP_USER` | SMTP username |
| `SMTP_PASS` | SMTP password |
| `SMTP_FROM` | From email address |
| `APP_URL` | Public URL (for email links) |
| `USDA_API_KEY` | USDA FoodData Central API key |
| `FATSECRET_CLIENT_ID` | FatSecret Platform API client ID |
| `FATSECRET_CLIENT_SECRET` | FatSecret Platform API client secret |

## Deploy

```bash
# Frontend (DocumentRoot is this repo's dist/)
npm run build

# Server
cd server
npx tsc
sudo systemctl restart macros-api
```

## Food data

| Source | Used for | Terms |
|---|---|---|
| [Open Food Facts](https://world.openfoodfacts.org) | Packaged foods, in the food pack and online | [Open Database Licence](https://opendatacommons.org/licenses/odbl/1-0/): credit it, and share databases made from it on the same terms |
| [USDA FoodData Central](https://fdc.nal.usda.gov) | Ordinary and branded foods, in the food pack and online | Public domain (CC0); USDA asks to be cited |
| [FatSecret Platform](https://platform.fatsecret.com) | Online search and barcodes only | Its data may not be kept beyond 24 hours by default, so it is never in the food pack |

The food pack (`/foods-pack/`) is a database derived from Open Food Facts and is
offered under the Open Database Licence. It is not in this repository. See
[ADR 0003](./docs/adr/0003-on-device-food-pack.md) for how the app uses it and
[DEPLOYMENT.md](./DEPLOYMENT.md#food-pack) for how it is published.

## License

Personal project. The code is not licensed for redistribution. The food pack has
its own licence, above.
