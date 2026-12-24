// ─────────────────────────────────────────────────────────────────────────
// GET /api/health/deep
//
// /api/health says only that the settings are present. This one asks the two
// providers whether they still accept them: Stripe for the price on sale, and
// Anthropic to count the tokens of one word. Neither call costs anything.
//
//   200 {"generate":true,"checkout":true}   both work
//   503 with one or both false              that part does not
//
// Nothing else is ever in the answer: no key, no id, no provider's own words.
//
// The answer is kept (in this isolate, and in KV for the others), so calling
// this often does not call the providers often. Stripe gives an account 10,000
// reads a month before it depends on sales (docs.stripe.com/rate-limits); one
// read every 15 minutes is about 3,000.
//
// What it cannot see: a free call does not prove that a paid one would pass.
// Anthropic does not say whether token counting stops when credit or a spend
// limit runs out, and a readable price does not prove that a card is charged.
// ─────────────────────────────────────────────────────────────────────────

import { json } from '../../_lib/http.js';
import { MODEL, anthropicPost } from '../../_lib/anthropic.js';
import { stripeGet } from '../../_lib/stripe.js';
import { configured } from '../health.js';

const TIMEOUT_MS = 4000; // per try; two tries stay under 10 seconds
const KEEP_OK_SEC = 15 * 60;
const KEEP_NOT_OK_SEC = 5 * 60; // shorter, so a repair shows sooner
const KV_KEY = 'health:deep';

// A refusal, a silence and a broken reply are all just "not ok". The second try
// is there so that one lost packet does not count as a failure.
const tryOnce = (ask) => ask(AbortSignal.timeout(TIMEOUT_MS)).catch(() => false);
const works = async (ask) => (await tryOnce(ask)) || tryOnce(ask);

const priceOnSale = (env) => async (signal) => {
  const { ok, data } = await stripeGet(env.STRIPE_SECRET_KEY, `/prices/${encodeURIComponent(env.STRIPE_PRICE_ID)}`, signal);
  return ok && data?.active === true;
};

const countsTokens = (env) => async (signal) => {
  const res = await anthropicPost(
    env.ANTHROPIC_API_KEY,
    '/messages/count_tokens',
    { model: MODEL, messages: [{ role: 'user', content: 'ping' }] },
    signal,
  );
  return res.ok && (await res.json()).input_tokens > 0;
};

async function askProviders(env) {
  const set = configured(env);
  const [generate, checkout] = await Promise.all([
    set.generate && set.turnstile && works(countsTokens(env)),
    set.checkout && works(priceOnSale(env)),
  ]);
  return { generate, checkout };
}

const fresh = (answer) => (answer?.until > Date.now() ? answer : null);

async function readKept(kv) {
  try { return JSON.parse(await kv.get(KV_KEY)); } catch { return null; }
}

async function keep(kv, answer, keepSec) {
  try { await kv.put(KV_KEY, JSON.stringify(answer), { expirationTtl: keepSec }); } catch { /* this isolate still has it */ }
}

let kept = null; // the last answer, in this isolate
let askingUntil = 0; // while another caller in this isolate is asking

async function currentAnswer(env) {
  // Wait for that caller instead of asking too. It waits on the clock and not on
  // the other request's promise, which would never settle if that request died.
  while (!fresh(kept) && askingUntil > Date.now()) await new Promise((done) => setTimeout(done, 50));
  if (fresh(kept)) return kept;

  askingUntil = Date.now() + 2 * TIMEOUT_MS + 1000;
  try {
    const elsewhere = fresh(await readKept(env.RATE));
    if (elsewhere) return (kept = elsewhere);

    const parts = await askProviders(env);
    const keepSec = parts.generate && parts.checkout ? KEEP_OK_SEC : KEEP_NOT_OK_SEC;
    kept = { ...parts, until: Date.now() + keepSec * 1000 };
    await keep(env.RATE, kept, keepSec);
    return kept;
  } finally {
    askingUntil = 0;
  }
}

export async function onRequestGet(context) {
  const work = currentAnswer(context.env);
  // Let the work finish even if the caller hangs up: otherwise calling and
  // hanging up again and again would ask the providers each time.
  context.waitUntil?.(work);
  const { generate, checkout } = await work;
  return json({ generate, checkout }, generate && checkout ? 200 : 503, { 'Cache-Control': 'no-store' });
}

// `curl -I` and some uptime tools ask with HEAD. Without this they would get the
// home page and its 200, whatever the state.
export async function onRequestHead(context) {
  const { status, headers } = await onRequestGet(context);
  return new Response(null, { status, headers });
}
