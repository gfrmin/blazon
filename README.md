# Blazon (React)

Design heraldically authentic coats of arms through natural language. This is a
plain **React + Vite** codebase recreated from the design prototype — no custom
runtime, no build magic. Built to be extended in a real codebase.

```bash
npm install
npm run dev      # http://localhost:5173
npm run build
npm run preview
```

Requires Node 18+.

## What's here

Four surfaces, all implemented and interactive:

- **Landing** (`src/Landing.jsx`) — marketing page with an **interactive hero coat
  of arms**. Tap the shield's field / structure / symbol (or the three control
  buttons, or "Surprise me") to change it live; every result stays
  tincture-rule valid. A mini blazon bar toggles formal blazon ↔ plain English.
- **Design Studio** (`src/Studio.jsx`) — describe a person → generate
  a design → swap each element via cards, with live tincture-rule validation.
  The always-visible **Blazon Bar** (bottom) is the product thesis: it keeps the
  link between language and image legible at all times. Save/autosave to the
  local **Library**, share links, and the $19 clean-file unlock live here.
- **Library** (`src/Library.jsx`) — saved designs (localStorage, `src/library.js`)
  with open / share / download / delete.
- **Share view** (`src/ShareView.jsx`) — the `/a/<payload>` recipient page: the
  design is encoded in the URL (`src/share/codec.js`), server functions rewrite
  OG meta and rasterise a real og:image (`functions/a/`, `functions/api/og/`).

Routing is `src/router.js` (`/`, `/studio`, `/library`, `/a/<payload>`), wired in
`src/App.jsx` inside `src/ErrorBoundary.jsx`.

## Architecture

| File | Responsibility |
|---|---|
| `src/model/` | **The model + grammar engine** (a complete blazon AST). `tinctures.js` (metals/colours/**furs**/proper/stains + the tincture rule), `field.js` (divisions + lines of partition), `ordinaries.js` (ordinaries + diminutives + subordinaries), `charges.js` (charge library + **attitudes**), `achievement.js` (full achievement + `normalize()`), `blazon.js` (recursive formal+plain serializer), `validate.js` (`computeWarn`), `drawshield.js` (render bridge). **Pure, framework-free — start here.** |
| `src/heraldry.js` | Public **barrel** re-exporting `model/*` under the names the app uses, plus the app-specific helpers (`contrastPool`/`pickContrast`, hero cycling sets, Gifter `PRESETS`). |
| `src/Shield.jsx` | The shield as an SVG React component (geometric ordinaries + charges, interactive zones, breathing-hint + change animations, `aria-label` = the formal blazon). |
| `src/ui.jsx` | Small shared controls: `HoverBtn`, `Swatch`, `Pill`, `LangToggle`. |
| `src/Landing.jsx` / `src/Studio.jsx` | The two surfaces. |
| `src/index.css` | Resets, font imports, and the handful of `@keyframes` that can't be inline. |

## Two deliberate conventions

1. **The tinctures ARE the UI palette.** No neutral greys, no white backgrounds —
   the interface chrome is derived from the heraldic tinctures (Or, Argent,
   Gules, Azure, Sable, Vert, Purpure). This is the core art direction; keep it.
   All colour literals live in `heraldry.js` (`TINCTURES`) and the component
   style objects.
2. **Inline styles, on purpose.** Styling is done with inline `style={{…}}`
   objects rather than CSS modules / a framework, mirroring the prototype and
   keeping each component self-contained. If your codebase has a styling system
   (Tailwind, CSS-in-JS, design tokens), this is the layer to translate — the
   values are all documented in `design-reference/README.md`.

## The data model (source of truth)

The canonical AST is a **`Coat`** — a single shield, or a `marshalling` of several:

```js
{
  field: {
    tincture: 'Azure',                          // OR a division:
    division: { type: 'per fess', line: 'wavy', tinctures: ['Azure', 'Or'], count },
  },
  charges: [                                    // ordered by precedence (= blazon order)
    { role: 'primary',   number: 1, tincture: 'Or',
      object: { kind: 'ordinary', key: 'chevron', line, cotised } },
    { role: 'secondary', number: 3, tincture: 'Argent',
      object: { kind: 'charge', key: 'mullet', attitude }, arrangement, on },
  ],
  marshalling: { type: 'quarterly' | 'impaled', parts: [ /* Coat[] */ ] },
  motto, rationale,
}
```

`blazon(design, 'formal' | 'plain')` derives the text and `computeWarn(design)`
validates the tincture rule — both **accept the legacy flat object too** (via
`normalize()`), so older code keeps working. The shield renders purely from the
object; everything is stateless — store the `Coat`, derive the rest. The three
personas are different progressive-disclosure *views* over this one AST.

## Production notes

- **Gifter generation** is now wired to a real **Claude API** call (spec §6.1):
  the server function `functions/api/generate.js` takes the free-text
  description and returns a validated Coat (claude-sonnet-4-6, server-side key).
  `Studio.jsx` `generate()` POSTs `/api/generate` and **falls back to the canned
  `PRESETS`** when the API isn't configured/reachable (offline, local dev, no key).
  The tool schema is enum-locked to the model's own vocabulary, so Claude can only
  return keys the app can render/blazon. **Setup:** set the key on the Worker —
  `npx wrangler secret put ANTHROPIC_API_KEY` (until then
  the function returns 503 and the preset fallback runs). Local function dev:
  `npx wrangler dev` (after `npm run build`).
- **Abuse protection** on `/api/generate` (it costs real money per call): the endpoint is
  gated by **Cloudflare Turnstile** + a **KV rate-limit** (per-IP burst/day + a global daily
  ceiling), via `functions/_lib/{turnstile,ratelimit}.js`. It **fails safe** — with no
  `TURNSTILE_SECRET_KEY` set it returns 403 and the client falls back to presets (Claude is
  never called unprotected). Setup: create a Turnstile widget →
  `npx wrangler secret put TURNSTILE_SECRET_KEY` and set the
  public site key as the repo **variable** `VITE_TURNSTILE_SITE_KEY`; create the rate-limit
  KV (`npx wrangler kv namespace create RATE`) and put its id in `wrangler.jsonc`
  (the live site's is there already).
  Accounts / payments / per-user quotas are deferred until the paid products are ready.
- Tincture-rule validation (`computeWarn`) is a deterministic rules engine and stays
  client-side (cheaper/faster than an AI call); it re-checks whatever Claude returns.
- **Exports & the $19 unlock**: free exports are watermarked ("made with
  blazon.fyi", `src/watermark.js`); the paid tier unlocks clean SVG / 300dpi PNG /
  PDF (`src/export.js`, code-split; reuses the Shield renderer). Payment is
  **Stripe Checkout** without webhooks: `functions/api/checkout.js` mints the
  session, `functions/api/verify-payment.js` verifies `paid` on return and mints
  an HMAC unlock token bound to the design hash (`functions/_lib/unlock.js`).
  Needs `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `UNLOCK_SIGNING_SECRET` as Worker
  secrets (`wrangler secret put`) — `/api/health` reports which of generate/turnstile/checkout are
  set, and the UI hides the paid button until checkout is.
- **Is it working?** `/api/health` says only that the settings are present, and always
  answers 200. `/api/health/deep` asks the providers: Stripe for the price on sale, and
  Anthropic to count the tokens of one word (both free). It answers 200 when both work and
  503 when one does not, with only `true` or `false` for each part. The answer is kept for
  15 minutes (5 when something is wrong), so point a monitor at it as often as you like. It
  cannot see a used-up Anthropic credit or spend limit for sure: a free call may go on
  answering when a paid one is refused.
- **Analytics**: `src/analytics.js` instruments the full funnel (31 events,
  hardened property allowlist). It no-ops unless the build-time repo variable
  `VITE_POSTHOG_KEY` is set — and it *was* unset from launch until 2026-09-06,
  so every event was silently dropped in production. CI now refuses to build
  without it (`require-vars`) and refuses to deploy a bundle that does not
  contain it (`build-must-match`), because the no-op is invisible from outside:
  a green suite and a 200 from the deployed site look identical either way.
- The **heraldic model is now complete** (a full-achievement blazon AST — divisions,
  furs, lines of partition, ordinaries/diminutives/subordinaries, charge attitudes,
  marshalling). The **SVG renderer grows incrementally**: `Shield.jsx` draws the
  simple tiers (and divided fields) today and defers the rest to DrawShield
  (`drawShieldURL()`) until a custom renderer catches up.
- Mode UI: the persona names (Gifter / Enthusiast / Serious) are an **internal
  UX-design instrument**, never an in-product toggle. Depth is reached through
  **progressive disclosure** over the one AST, not a self-classification switch.
- Not built yet: the blazon text editor (Serious mode, needs a parser),
  print fulfilment (the "print" pricing tier is `comingSoon`; demand is measured
  via `print_interest_clicked`), server-side export gating (unlock verification
  exists server-side but exports are gated client-side for the MVP).
  See `design-reference/blazon-app-spec.md` for the complete spec.

## Deploy

Hosted on **Cloudflare Workers**, as the `blazon` Worker set up in `wrangler.jsonc`.
`npm run build` makes the site in `dist/` with Vite and compiles `functions/` into
`.worker-build/`; `wrangler deploy` publishes both.

```bash
npm run deploy      # npm run build && npx wrangler deploy
```

CI: `.github/workflows/deploy.yml` calls the shared recipe in
[gfrmin/site-kit](https://github.com/gfrmin/site-kit) on every push to `master` (and via
manual `workflow_dispatch`): build, tests, `wrangler deploy`, then a look at
`/api/health`. A pull request runs the build and the tests only. It needs two repo
secrets, `CLOUDFLARE_API_TOKEN` (allowed to deploy Workers) and `CLOUDFLARE_ACCOUNT_ID`,
and the repo variables `VITE_POSTHOG_KEY` and `VITE_TURNSTILE_SITE_KEY`.

## Reference

- `design-reference/blazon-app-spec.md` — the full product specification.
- `design-reference/README.md` — exhaustive design tokens, per-component
  measurements, copy, and interaction notes (the original design handoff).
- `design-reference/Blazon.dc.html` — the source-of-truth prototype (markup + logic class).
- `design-reference/Blazon.html` — self-contained offline build of the prototype (open in a browser).
