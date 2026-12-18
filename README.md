# RugBuster Solana Token Check

Check up to 50 Solana token mint addresses for rug-pull signals in one run. The Actor calls RugBuster's public Solana API and saves each verdict, risk score, and supporting findings to the default Apify dataset. Use the Output tab to review results or export them as JSON or CSV.

## Input

| Field | Required | Description |
| --- | --- | --- |
| `addresses` | Yes | 1–50 Solana token mint addresses as strings. Each address must be 32–44 base58 characters after trimming. |
| `maxConcurrency` | No | Maximum simultaneous lookups. Integer from 1 to 5. Default: 2. |

```json
{
  "addresses": ["So11111111111111111111111111111111111111112"],
  "maxConcurrency": 2
}
```

## Output

The dataset contains one row per input address, in input order. Repeated addresses share a lookup and each keeps its own output row. This example uses illustrative findings for a sample mint.

```json
{
  "address": "A1b2C3d4E5f6G7h8J9k1M2n3P4q5R6s7T8u9V1w2X3y4",
  "verdict": "WARN",
  "risk_score": 62,
  "reasons": ["Mint authority remains enabled"],
  "summary": "Review mint authority before relying on this token.",
  "not_checked": ["Creator's earlier tokens"],
  "error": null,
  "http_status": 200
}
```

- `verdict` is the RugBuster label, such as `GOOD`, `WARN`, `DANGER`, or `UNKNOWN`. Treat the label and score as observations about the available data.
- `risk_score` is the upstream score from 0 to 100, or `null` when unavailable.
- `reasons` contains the API's risk flags (strings or objects), with the API's summary as a fallback. `summary` and `not_checked` give additional context when supplied.
- `error` is `null` for a successful lookup. Invalid input addresses and failed lookups get an error code and `null` for both verdict and score. `http_status` shows the API status when known. Lookups skipped during a long rate-limit cooldown also show 429.

The Actor starts at most one HTTP request per second per run, including retries. Each request has a 45-second timeout. Timeouts, network errors, HTTP 408, 429, and 5xx get up to one retry. A 429 pauses new requests across the run. If that response requests a cooldown longer than 60 seconds, the Actor stops starting new requests for that run.

## Price

The Actor has no fee and uses RugBuster's free public endpoint for testing and personal use. No RugBuster account or API key is required. RugBuster advertises up to 100 checks per day on the free tier. Retries may consume that quota. Apify runs use your plan's compute and storage allowance. See [Apify pricing](https://apify.com/pricing).

## Local development

Run the tests with Node.js 20 or later. The tests use a local HTTP mock and require no npm dependencies.

```sh
node --test
```

To run the Actor locally, save the sample input to `storage/key_value_stores/default/INPUT.json` and run the following commands with the Apify CLI installed.

```sh
npm install
apify run --user-agent apify-codex-plugin/apify-actor-development
```

## RugBuster resources

- [RugBuster](https://rugbuster.io/)
- [RugBuster MCP](https://rugbuster.io/mcp/)
- [Scoring methodology and limits](https://rugbuster.io/methodology/)

Licensed under the MIT License.
