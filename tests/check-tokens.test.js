import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { checkTokens } from '../src/check-tokens.js';

const firstMint = 'So11111111111111111111111111111111111111112';
const secondMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const thirdMint = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';

function json(response, status, body, headers = {}) {
  response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  response.end(JSON.stringify(body));
}

async function mockApi(t, handler) {
  const requests = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    requests.push({ method: request.method, headers: request.headers, url, at: performance.now() });
    handler(response, url.searchParams.get('address'), requests.length);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return { requests, options: { baseUrl: `http://127.0.0.1:${server.address().port}`, intervalMs: 0 } };
}

test('maps RugBuster findings and keeps input order, duplicate rows, and invalid addresses', async (t) => {
  const flag = { code: 'creator_sell', message: 'Creator sold part of the supply' };
  const { requests, options } = await mockApi(t, (response, mint) => {
    if (mint === firstMint) {
      setTimeout(() => json(response, 200, {
        ok: true,
        label: 'WARN',
        risk_score: 60,
        verdict_summary: 'Review creator transactions.',
        risk_flags: [flag, 'Mint authority enabled'],
        not_established: ['Earlier launches'],
      }), 60);
    } else {
      json(response, 200, { label: 'GOOD', risk_score: 0, note: 'No material flags observed' });
    }
  });

  const results = await checkTokens({ addresses: [` ${firstMint} `, secondMint, firstMint, 'not-a-mint'] }, options);
  assert.deepEqual(requests.map(({ method, url }) => [method, url.pathname, url.searchParams.get('address')]), [
    ['GET', '/score', firstMint], ['GET', '/score', secondMint],
  ]);
  assert.ok(requests.every(({ headers }) => !headers.authorization && !headers['x-api-key']));
  assert.deepEqual(results[0], {
    address: firstMint, verdict: 'WARN', risk_score: 60, reasons: [flag, 'Mint authority enabled'],
    summary: 'Review creator transactions.', not_checked: ['Earlier launches'], error: null, http_status: 200,
  });
  assert.equal(results[1].address, secondMint);
  assert.equal(results[1].risk_score, 0);
  assert.deepEqual(results[1].reasons, ['No material flags observed']);
  assert.deepEqual(results[2], results[0]);
  assert.deepEqual(results[3], {
    address: 'not-a-mint', verdict: null, risk_score: null, reasons: [], summary: null, not_checked: [],
    error: 'invalid_address', http_status: null,
  });
});

test('retries HTTP 503 once and passes through UNKNOWN with a missing score', async (t) => {
  const { requests, options } = await mockApi(t, (response, _mint, count) => {
    if (count === 1) json(response, 503, {});
    else json(response, 200, { label: 'UNKNOWN' });
  });
  const [result] = await checkTokens({ addresses: [firstMint] }, options);
  assert.equal(requests.length, 2);
  assert.equal(result.verdict, 'UNKNOWN');
  assert.equal(result.risk_score, null);
  assert.equal(result.error, null);
});

test('honors Retry-After on a 429 and retries', async (t) => {
  const { requests, options } = await mockApi(t, (response, _mint, count) => {
    if (count === 1) json(response, 429, {}, { 'Retry-After': '6' });
    else json(response, 200, { label: 'GOOD', risk_score: 0 });
  });
  const [result] = await checkTokens({ addresses: [firstMint] }, options);
  assert.equal(requests.length, 2);
  assert.ok(requests[1].at - requests[0].at >= 5_990);
  assert.equal(result.verdict, 'GOOD');
});

test('stops queued requests after a long 429 cooldown even with concurrent workers', async (t) => {
  const { requests, options } = await mockApi(t, (response) => {
    json(response, 429, {}, { 'Retry-After': '3600' });
  });
  const results = await checkTokens({ addresses: [firstMint, secondMint, thirdMint], maxConcurrency: 3 }, {
    ...options, intervalMs: 250,
  });
  assert.equal(requests.length, 1);
  assert.deepEqual(results.map(({ error, http_status }) => [error, http_status]), Array(3).fill(['rate_limited', 429]));
});

test('limits concurrent lookups and spaces request starts even if several workers are available', async (t) => {
  let inFlight = 0;
  let peak = 0;
  const { requests, options } = await mockApi(t, async (response) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await sleep(200);
    inFlight -= 1;
    json(response, 200, { label: 'GOOD', risk_score: 0 });
  });
  await checkTokens({ addresses: [firstMint, secondMint, thirdMint], maxConcurrency: 2 }, {
    ...options, intervalMs: 75,
  });
  assert.equal(peak, 2);
  assert.equal(requests.length, 3);
  for (let i = 1; i < requests.length; i += 1) {
    assert.ok(requests[i].at - requests[i - 1].at >= 50);
  }
});

test('reports permanent HTTP, malformed JSON and upstream errors without retrying them', async (t) => {
  const { requests, options } = await mockApi(t, (response, mint) => {
    if (mint === firstMint) json(response, 404, {});
    else if (mint === secondMint) response.end('not JSON');
    else json(response, 200, { ok: false, label: 'GOOD', risk_score: 0 });
  });
  const results = await checkTokens({ addresses: [firstMint, secondMint, thirdMint] }, options);
  assert.equal(requests.length, 3);
  assert.deepEqual(results.map(({ error, verdict, http_status }) => [error, verdict, http_status]), [
    ['http_error', null, 404], ['invalid_response', null, 200], ['upstream_error', null, 200],
  ]);
});

test('returns a timeout error after two attempts', async (t) => {
  const { requests, options } = await mockApi(t, () => {});
  const [result] = await checkTokens({ addresses: [firstMint] }, { ...options, timeoutMs: 150 });
  assert.equal(requests.length, 2);
  assert.equal(result.error, 'timeout');
  assert.equal(result.verdict, null);
});

test('rejects invalid batch limits and non-integer concurrency', async () => {
  for (const input of [null, { addresses: [] }, { addresses: Array(51).fill(firstMint) }, { addresses: [42] }]) {
    await assert.rejects(checkTokens(input), /addresses must be an array of 1 to 50 strings/);
  }
  for (const maxConcurrency of [0, 2.5, 6, null]) {
    await assert.rejects(checkTokens({ addresses: [firstMint], maxConcurrency }), /maxConcurrency must be an integer/);
  }
});
