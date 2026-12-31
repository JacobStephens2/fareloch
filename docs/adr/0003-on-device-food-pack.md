# 0003 - Foods come first from an optional pack on the device

Status: accepted (2026-12-31)

## Decision

Fareloch has its own food database, the Food pack: a folder of static files (`manifest.json` and files named by their checksum) served at `/foods-pack/`. The client reads it through `src/food-pack/`. Food search in Log Food and the Recipe editor, signed in or as a guest, and the barcode scanner ask the pack before any online service.

The pack is optional twice over. The site may not publish one, and then every screen behaves as it did without it. The user may leave it undownloaded, and then a search fetches only the parts it needs. `src/phone-foods.ts` holds the one pack a page uses.

## Context

Each search waited 400 ms for a typing pause and then for three services on the server's side. It needed a signal. About one in five US barcodes came back empty or impossible, and an empty number was logged as 0 kcal.

## Search

- Pack rows appear with no typing pause under **Fareloch Foods**, below Entered Foods, Recipes and Saved Foods. Beside a pack, Saved Foods are matched from the copy on the device, because waiting for the server would push rows down later.
- The online services are asked when the pack is absent, when none of its first five foods has every word typed and a calorie figure, or when the user taps Search online. A pack that is present but slow holds them back for at most 1.5 seconds.
- Rows already on screen never move. Online rows go below pack rows, and a late pack goes below online rows. Entered Foods and Recipes refreshed while pack rows show wait for the next query.
- Choosing a pack food saves it as an ordinary Food through the same `saveExternal` path as an online one, with numbers for its serving. Signed-in users therefore still need a connection to log it, as before. Guests do not.

## Barcodes

The order is: a Food the user typed in with that barcode, then a pack record with calories and all three macros, then the server. A pack record with gaps is used only when the server has nothing.

## Unknown numbers

An unknown number is `null` in the pack, in `ExternalFood` and in API answers. The `foods` columns do not allow null, so `foods.not_known` lists the columns whose 0 stands for unknown. No screen shows such a number as 0, and a food without calories is not logged: Fareloch looks it up again, then offers the label form.

## Consequences

- The service worker neither precaches nor intercepts the pack, and `/foods-pack/` is outside `navigateFallback`, so a missing file stays a 404. The pack keeps its files in IndexedDB. It survives app updates, and removing it touches nothing else.
- The pack is deployed on its own schedule, apart from the app (`DEPLOYMENT.md`). It is not in git.
- The native app reads it from `https://fareloch.app/foods-pack/`, which needs CORS headers from Apache.
- The pack holds Open Food Facts and USDA data only. FatSecret does not allow its data to be kept or republished, so it stays an online service, and its shared barcode rows expire after 24 hours.
- Open Food Facts data is under the ODbL: the pack credits it, and the pack itself is offered under the same licence.
- Unit tests replace `src/phone-foods.ts` with an absent pack (`src/test/setup.ts`), so a test that wants a pack passes a fake.

## Alternatives

- **A faster search on the server** keeps the need for a signal and the round trip on every keystroke.
- **Bundling the pack in the app** makes every install and update tens of megabytes larger, and ties food corrections to app releases.
- **Precaching it in the service worker** downloads it for everyone without asking, and the native app has no service worker.
