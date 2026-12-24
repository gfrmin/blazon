import { test } from 'node:test';
import assert from 'node:assert/strict';

const originalFetch = globalThis.fetch;
const originalTimeout = AbortSignal.timeout;
test.afterEach(() => {
  globalThis.fetch = originalFetch;
  AbortSignal.timeout = originalTimeout;
});

// The handler keeps its last answer in module memory, as a Worker isolate does.
// Importing it under a new query string gives a fresh isolate.
let isolates = 0;
const isolate = async (method = 'onRequestGet') => (await import(`../deep.js?isolate=${isolates++}`))[method];

const ENV = {
  ANTHROPIC_API_KEY: 'sk-secret-anthropic',
  TURNSTILE_SECRET_KEY: 'secret-turnstile',
  STRIPE_SECRET_KEY: 'sk-secret-stripe',
  STRIPE_PRICE_ID: 'price_secret_123',
  UNLOCK_SIGNING_SECRET: 'unlock-secret-x',
};

// Minimal in-memory KV stand-in, recording the options each write was given.
function fakeKV() {
  const m = new Map();
  return {
    puts: [],
    async get(k) { return m.has(k) ? m.get(k) : null; },
    async put(k, v, opts) { m.set(k, v); this.puts.push(opts); },
  };
}

const reply = (status, body) => async () => ({ ok: status < 400, status, json: async () => body });
// Never answers; only the caller's own time limit ends it.
const silence = (_url, init) => new Promise((_, reject) => {
  init.signal.addEventListener('abort', () => reject(init.signal.reason));
});
const PRICE = reply(200, { id: 'price_secret_123', object: 'price', active: true, product: 'prod_secret' });
const TOKENS = reply(200, { input_tokens: 8 });
const REFUSED = reply(401, { error: { type: 'authentication_error', message: 'raw provider words, acct_secret' } });

/** Fake both providers; returns the list of calls made. */
function providers({ stripe = PRICE, anthropic = TOKENS } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    const who = u.startsWith('https://api.stripe.com/') ? 'stripe'
      : u.startsWith('https://api.anthropic.com/') ? 'anthropic' : null;
    if (!who) throw new Error(`unexpected fetch() call in test: ${u}`);
    calls.push({ who, url: u, init });
    // Thrown inside the handler this reads as "not ok", so the tests that expect 200 go red.
    assert.ok(init.signal instanceof AbortSignal, `${who} is asked with a time limit`);
    return (who === 'stripe' ? stripe : anthropic)(u, init);
  };
  return calls;
}

const get = async (handler, env) => {
  const res = await handler({ env });
  return { status: res.status, headers: res.headers, raw: await res.clone().text(), body: await res.json() };
};

test('both providers fine → 200, both true', async () => {
  providers();
  const { status, headers, body } = await get(await isolate(), { ...ENV, RATE: fakeKV() });
  assert.equal(status, 200);
  assert.equal(headers.get('cache-control'), 'no-store');
  assert.deepEqual(body, { generate: true, checkout: true });
});

test('asks Stripe for the price on sale, and Anthropic only to count tokens (which is free)', async () => {
  const calls = providers();
  await get(await isolate(), { ...ENV, RATE: fakeKV() });
  const stripe = calls.filter((c) => c.who === 'stripe');
  const anthropic = calls.filter((c) => c.who === 'anthropic');
  assert.deepEqual(stripe.map((c) => c.url), ['https://api.stripe.com/v1/prices/price_secret_123']);
  assert.equal(stripe[0].init.method, undefined, 'a read, never a write');
  assert.deepEqual(anthropic.map((c) => c.url), ['https://api.anthropic.com/v1/messages/count_tokens']);
  assert.equal(anthropic[0].init.headers['x-api-key'], ENV.ANTHROPIC_API_KEY);
});

test('HEAD tells the same status as GET, and never the home page', async () => {
  providers();
  const good = await (await isolate('onRequestHead'))({ env: { ...ENV, RATE: fakeKV() } });
  assert.equal(good.status, 200);
  assert.equal(await good.text(), '');
  providers({ stripe: REFUSED });
  const bad = await (await isolate('onRequestHead'))({ env: { ...ENV, RATE: fakeKV() } });
  assert.equal(bad.status, 503);
});

test('Stripe refuses → 503, checkout false, generate still true', async () => {
  providers({ stripe: REFUSED });
  const { status, body } = await get(await isolate(), { ...ENV, RATE: fakeKV() });
  assert.equal(status, 503);
  assert.deepEqual(body, { generate: true, checkout: false });
});

test('the price was taken off sale → checkout false', async () => {
  providers({ stripe: reply(200, { id: 'price_secret_123', object: 'price', active: false }) });
  const { status, body } = await get(await isolate(), { ...ENV, RATE: fakeKV() });
  assert.equal(status, 503);
  assert.deepEqual(body, { generate: true, checkout: false });
});

test('Anthropic refuses → 503, generate false, checkout still true', async () => {
  providers({ anthropic: REFUSED });
  const { status, body } = await get(await isolate(), { ...ENV, RATE: fakeKV() });
  assert.equal(status, 503);
  assert.deepEqual(body, { generate: false, checkout: true });
});

for (const [who, expected] of [
  ['stripe', { generate: true, checkout: false }],
  ['anthropic', { generate: false, checkout: true }],
]) {
  test(`${who} does not answer in time → 503, only that part false`, async () => {
    const limits = [];
    AbortSignal.timeout = (ms) => { limits.push(ms); return originalTimeout.call(AbortSignal, 10); };
    providers({ [who]: silence });
    const { status, body } = await get(await isolate(), { ...ENV, RATE: fakeKV() });
    assert.equal(status, 503);
    assert.deepEqual(body, expected);
    assert.ok(limits.length > 0 && limits.every((ms) => ms <= 5000), 'each call has a short time limit');
  });
}

test('one failed try is not a failure: the provider is asked a second time', async () => {
  let n = 0;
  providers({ anthropic: (...a) => (n++ === 0 ? reply(529, { error: {} }) : TOKENS)(...a) });
  const { status, body } = await get(await isolate(), { ...ENV, RATE: fakeKV() });
  assert.equal(status, 200);
  assert.deepEqual(body, { generate: true, checkout: true });
});

test('a second call is served from what was kept, in this isolate and in another', async () => {
  const calls = providers();
  const env = { ...ENV, RATE: fakeKV() };
  const here = await isolate();
  const first = await get(here, env);
  const asked = calls.length;
  assert.equal(asked, 2);
  assert.deepEqual((await get(here, env)).body, first.body);
  assert.deepEqual((await get(await isolate(), env)).body, first.body);
  assert.equal(calls.length, asked, 'no provider was asked again');
});

test('a "not ok" is kept too, so a broken provider is not asked on every call', async () => {
  const calls = providers({ stripe: REFUSED });
  const env = { ...ENV, RATE: fakeKV() };
  const here = await isolate();
  await get(here, env);
  const asked = calls.length;
  const again = await get(here, env);
  assert.equal(again.status, 503);
  assert.deepEqual(again.body, { generate: true, checkout: false });
  assert.equal(calls.length, asked);
});

test('many calls at the same moment ask each provider once', async () => {
  const calls = providers();
  const env = { ...ENV, RATE: fakeKV() };
  const here = await isolate();
  const answers = await Promise.all(Array.from({ length: 25 }, () => get(here, env)));
  assert.ok(answers.every((a) => a.status === 200));
  assert.equal(calls.length, 2);
});

test('what was kept runs out: a fine answer after 15 minutes, a bad one after 5', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const minutes = (n) => t.mock.timers.setTime(1_000_000 + n * 60_000);
  const env = { ...ENV, RATE: fakeKV() };
  const here = await isolate();

  providers();
  assert.equal((await get(here, env)).status, 200);
  providers({ stripe: REFUSED });
  minutes(14.9);
  assert.equal((await get(here, env)).status, 200);
  minutes(15.1);
  assert.equal((await get(here, env)).status, 503);
  providers();
  minutes(15.1 + 4.9);
  assert.equal((await get(here, env)).status, 503);
  minutes(15.1 + 5.1);
  assert.equal((await get(here, env)).status, 200);
  assert.deepEqual(env.RATE.puts.map((o) => o.expirationTtl), [900, 300, 900]);
});

test('a missing setting is not ok, and its provider is not asked', async () => {
  for (const [name, expected, asked] of [
    ['ANTHROPIC_API_KEY', { generate: false, checkout: true }, ['stripe']],
    // Without the Turnstile secret /api/generate refuses every request.
    ['TURNSTILE_SECRET_KEY', { generate: false, checkout: true }, ['stripe']],
    ['STRIPE_SECRET_KEY', { generate: true, checkout: false }, ['anthropic']],
    ['STRIPE_PRICE_ID', { generate: true, checkout: false }, ['anthropic']],
    ['UNLOCK_SIGNING_SECRET', { generate: true, checkout: false }, ['anthropic']],
  ]) {
    const calls = providers();
    const { status, body } = await get(await isolate(), { ...ENV, RATE: fakeKV(), [name]: undefined });
    assert.equal(status, 503, name);
    assert.deepEqual(body, expected, name);
    assert.deepEqual(calls.map((c) => c.who), asked, name);
  }
});

test('KV failing or missing does not break the answer', async () => {
  providers();
  const down = async () => { throw new Error('KV down'); };
  assert.equal((await get(await isolate(), { ...ENV, RATE: { get: down, put: down } })).status, 200);
  assert.equal((await get(await isolate(), ENV)).status, 200);
});

test('no key, id or provider words in the answer or in what is kept', async () => {
  for (const fakes of [{}, { stripe: REFUSED, anthropic: REFUSED }]) {
    providers(fakes);
    const kept = [];
    const RATE = { get: async () => null, put: async (_k, v) => { kept.push(v); } };
    const { raw, headers } = await get(await isolate(), { ...ENV, RATE });
    const seen = [raw, ...kept, JSON.stringify([...headers])].join('\n');
    for (const word of [...Object.values(ENV), 'prod_secret', 'acct_secret', 'raw provider words', 'authentication_error']) {
      assert.equal(seen.includes(word), false, `must not show ${word}`);
    }
    assert.deepEqual(Object.keys(JSON.parse(raw)).sort(), ['checkout', 'generate']);
  }
});

test('the work goes on when the caller hangs up, so its answer is still kept', async () => {
  providers();
  const kept = [];
  const env = { ...ENV, RATE: fakeKV() };
  const res = await (await isolate())({ env, waitUntil: (p) => kept.push(p) });
  assert.equal(res.status, 200);
  assert.equal(kept.length, 1);
  await kept[0];
});
