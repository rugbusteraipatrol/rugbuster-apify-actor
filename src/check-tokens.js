import { setTimeout as sleep } from 'node:timers/promises';

const API_BASE = 'https://rugbuster-solana-api-production.up.railway.app';
const MINT_FORMAT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX_ATTEMPTS = 2;
const MAX_RETRY_WAIT_MS = 60_000;

function validateInput(input) {
  const { addresses, maxConcurrency = 2 } = input ?? {};
  if (!Array.isArray(addresses) || addresses.length < 1 || addresses.length > 50
    || !addresses.every((address) => typeof address === 'string')) {
    throw new TypeError('addresses must be an array of 1 to 50 strings.');
  }
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 5) {
    throw new TypeError('maxConcurrency must be an integer from 1 to 5.');
  }
  return { addresses: addresses.map((address) => address.trim()), maxConcurrency };
}

function retryAfterMs(header) {
  if (!header) return 0;
  if (/^\d+$/.test(header)) return Number(header) * 1000;
  return Math.max(0, Date.parse(header) - Date.now()) || 0;
}

function createRateLimiter(intervalMs) {
  let nextRequest = 0;

  return {
    async acquire() {
      while (Number.isFinite(nextRequest)) {
        const waitMs = Math.ceil(nextRequest - performance.now());
        if (waitMs <= 0) {
          nextRequest = performance.now() + intervalMs;
          return true;
        }
        await sleep(waitMs);
      }
      return false;
    },
    defer(waitMs) {
      const nextAllowed = waitMs > MAX_RETRY_WAIT_MS ? Infinity : performance.now() + waitMs;
      nextRequest = Math.max(nextRequest, nextAllowed);
    },
  };
}

function failure(address, error, httpStatus = null) {
  return {
    address,
    verdict: null,
    risk_score: null,
    reasons: [],
    summary: null,
    not_checked: [],
    error,
    http_status: httpStatus,
  };
}

function findings(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => typeof item === 'string'
    || (item && typeof item === 'object' && !Array.isArray(item)));
}

function nonemptyString(value) {
  return typeof value === 'string' && value.trim() ? value : null;
}

async function requestScore(url, timeoutMs) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'RugBuster-Apify/0.1 (+https://rugbuster.io)' },
      redirect: 'manual',
      signal,
    });
    const status = response.status;
    if (status !== 200) {
      const retryAfter = retryAfterMs(response.headers.get('retry-after'));
      await response.body?.cancel();
      return { error: status === 429 ? 'rate_limited' : 'http_error', status, retryAfter };
    }

    const data = await response.json();
    const verdict = nonemptyString(data?.label);
    const score = data?.risk_score;
    if (data?.ok === false) return { error: 'upstream_error', status };
    if (!verdict || (score != null && (!Number.isFinite(score) || score < 0 || score > 100))) {
      return { error: 'invalid_response', status };
    }
    const summary = nonemptyString(data.verdict_summary) ?? nonemptyString(data.note);
    const flags = findings(data.risk_flags);
    return {
      verdict,
      risk_score: score ?? null,
      reasons: flags.length || !summary ? flags : [summary],
      summary,
      not_checked: findings(data.not_established),
      error: null,
      http_status: status,
    };
  } catch (error) {
    if (signal.aborted) return { error: 'timeout' };
    if (error instanceof SyntaxError) return { error: 'invalid_response', status: 200 };
    return { error: 'network_error' };
  }
}

async function checkToken(address, endpoint, limiter, timeoutMs) {
  if (!MINT_FORMAT.test(address)) return failure(address, 'invalid_address');

  const url = new URL(endpoint);
  url.searchParams.set('address', address);
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    if (!(await limiter.acquire())) return failure(address, 'rate_limited', 429);
    const result = await requestScore(url, timeoutMs);
    if (!result.error) return { address, ...result };

    const retryDelay = Math.max(result.retryAfter ?? 0, result.status === 429 ? 5_000 : 1_000);
    if (result.status === 429) limiter.defer(retryDelay);
    const retryable = result.status === 429 || result.status === 408 || result.status >= 500
      || result.error === 'network_error' || result.error === 'timeout';
    if (!retryable || attempt === MAX_ATTEMPTS || retryDelay > MAX_RETRY_WAIT_MS) {
      return failure(address, result.error, result.status);
    }
    if (result.status !== 429) await sleep(retryDelay);
  }
}

export async function checkTokens(input, { baseUrl = API_BASE, intervalMs = 1_000, timeoutMs = 45_000 } = {}) {
  const { addresses, maxConcurrency } = validateInput(input);
  const unique = [...new Set(addresses)];
  const endpoint = new URL('/score', baseUrl);
  const limiter = createRateLimiter(intervalMs);
  const results = new Map();
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < unique.length) {
      const address = unique[nextIndex++];
      results.set(address, await checkToken(address, endpoint, limiter, timeoutMs));
    }
  }

  await Promise.all(Array.from({ length: Math.min(maxConcurrency, unique.length) }, worker));
  return addresses.map((address) => results.get(address));
}
