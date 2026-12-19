# health

This web dashboard shows health data from the Google Sheet named `health`.

The back end is [health-gas](https://github.com/freddiefujiwara/health-gas), a Google Apps Script project. The dashboard uses the same design and tools as the [asset dashboard](https://github.com/freddiefujiwara/asset): Vue 3, Vite, Pinia, vue-router, and D3.

## Pages

- **Overview** (`/overview`): See your latest weight, body fat, muscle mass, and visceral fat level. Check your progress toward your goal, seven-day averages for food intake, calorie balance, and steps, a weight chart, and medication details.
- **Body composition** (`/body`): See weight, body fat, and muscle mass over time, with past TANITA readings and a breakdown by body area.
- **Nutrition** (`/nutrition`): See food intake and calorie balance for the last 30 days, with a target line for intake, a summary for the period, and daily figures.
- **Steps** (`/steps`): See a 30-day step chart, the average, the total, and daily counts.
- **Lab results** (`/labs`): See blood test results and other lab results over time.
- **Activity** (`/activity`): See activity and sleep estimates, with daily totals for work hours and time at home.

You can switch between light and dark themes. Privacy mode blurs numbers, just like in `asset`.

## WebMCP tools for AI agents

The dashboard registers [WebMCP](https://developer.chrome.com/docs/ai/webmcp) tools, so an AI agent in the browser can read the data without clicking through the pages. They use the same sign-in or share link as the page and never return the sample data.

Read tools never change anything:

- `get_health_overview`: latest weight, body fat, muscle mass and visceral fat, goals, 7-day averages for intake, calorie balance and steps, current medications, and the latest CPAP report.
- `list_body_composition`: body composition measurements, newest first (`limit`, `tanita_only`).
- `list_daily_records`: daily intake, expenditure, calorie balance and steps, newest first (`days`).
- `list_lab_results`: lab results with unit, flag and reference range, newest first (`item`, `limit`).

Write tools do what the doctor-link card (医師向け一時閲覧リンク) on the overview page does. Like the card, they work only for the owner signed in with Google on this device, never for a share-link view:

- `issue_share_link`: issues a new one-month view link. The previous link stops working at once. The tool does not return the link; it appears on the overview page's card, where the owner copies it.
- `revoke_share_link`: turns the view link off at once.

Both cannot be undone, so they are marked `destructiveHint`. Right before the request, the store checks that the owner session is still the one saved on this device, the same sign-in the call started under, and not expired; after the answer it checks again before putting anything on the card. If the sign-in ended, changed or expired, the tool answers with an error and the card is not changed. When the session's expiry is not known, the API checks the session with the request itself, and a refusal ends the sign-in.

WebMCP is a Chrome origin trial. The tools work only with the Chrome flag on or with an origin-trial token. Other browsers ignore them. The code is in `src/webmcp.js`, `src/webmcpTools.js` and `src/webmcpWriteTools.js`.

While the page's hide-numbers mode is on, every tool answers with an error instead of the data. A share-link view, which shows the numbers, does not count as hidden.

The tools also answer with an error when signed out, when the owner session or share link has expired (checked before each call and again before answering, even if the token is unchanged), or when the sign-in changed during the call. Data is kept per sign-in: a load that started under one sign-in is dropped if that sign-in ended or changed, and sign-out, sign-in and expiry clear the loaded data and the cached payload.

The expiry of the owner session and of a share link is saved together with it and restored after a reload. Fetched data is only put on the page if the sign-in has not expired at that moment. A saved expiry or cached payload is only reused when it was saved for exactly the same sign-in (matched by the full SHA-256 of the token); otherwise the expiry counts as unknown. When the expiry is not known (a sign-in saved by an older version, or the API gave none), the tools never answer from data already loaded: each call asks the API again and answers only with that new result. If the API refuses, the sign-in ends and the tool answers with an error.

## Where the data comes from

- The live site uses `fetch` to read from the `health-gas` web app. It uses either an owner session from Google Sign-In or a token from a temporary access link.
- If the request fails, the dashboard shows the snapshot in `src/mocks/sampleApi.json` and tells you it is using that data.

## Develop locally

```bash
npm install
npm run dev        # Start the local server
npm test           # Run Vitest. Keep 100% coverage for domain and stores.
npm run build      # Build into dist/ with /health/ as the base path
```

## Deploy

The site uses GitHub Pages, as does `asset`. On a push to `main`, `.github/workflows/node.js.yml` runs the tests, builds the site, and deploys it to `gh-pages`.

Site: https://freddiefujiwara.com/health/

## License

MIT
