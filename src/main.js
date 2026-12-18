import { Actor, log } from 'apify';
import { checkTokens } from './check-tokens.js';

await Actor.main(async () => {
  const results = await checkTokens(await Actor.getInput());
  await Actor.pushData(results);

  const failed = results.filter(({ error }) => error !== null).length;
  log.info(`Saved ${results.length} results, including ${failed} failed lookups.`);
});
