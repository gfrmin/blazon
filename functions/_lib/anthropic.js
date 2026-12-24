// Anthropic REST helper — zero-dep, like functions/_lib/stripe.js. Shared so
// that /api/health/deep asks with the same model and headers as /api/generate.

export const MODEL = 'claude-sonnet-4-6';

/**
 * POST JSON to the Anthropic API.
 * @param {string} key
 * @param {string} path         e.g. '/messages'
 * @param {object} body
 * @param {AbortSignal} signal  the caller's time limit
 * @returns {Promise<Response>}
 */
export const anthropicPost = (key, path, body, signal) => fetch(`https://api.anthropic.com/v1${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
  signal,
  body: JSON.stringify(body),
});
