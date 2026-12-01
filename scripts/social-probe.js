#!/usr/bin/env node
// One-off check (read-only, starts no runs): input fields and current pricing of the Apify
// scrapers the lead job will use. Never prints secrets.
'use strict';
const https = require('https');
function getJson(url) {
  return new Promise((res) => {
    https.get(url, { headers: { Authorization: 'Bearer ' + process.env.APIFY_TOKEN } }, r => {
      let b = ''; r.on('data', d => b += d); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { res(null); } });
    }).on('error', () => res(null));
  });
}
(async () => {
  for (const a of ['apify~instagram-scraper', 'apify~instagram-hashtag-scraper', 'clockworks~tiktok-scraper', 'clockworks~free-tiktok-scraper']) {
    const act = await getJson('https://api.apify.com/v2/acts/' + a);
    const d = act && act.data;
    if (!d) { console.log(`== ${a} | not found`); continue; }
    const p = (d.pricingInfos || []).slice(-1)[0] || {};
    const ev = p.pricingPerEvent && p.pricingPerEvent.actorChargeEvents;
    const evs = ev ? Object.entries(ev).map(([k, v]) => `${k}=${v.eventPriceUsd ?? JSON.stringify(v.eventTieredPricingUsd || {}).slice(0, 80)}`).join(' ; ') : '';
    console.log(`== ${a} | ${d.title} | model=${p.pricingModel} ${p.pricePerUnitUsd ? 'perUnit=' + p.pricePerUnitUsd : ''} ${evs}`);
    const tag = (d.taggedBuilds && d.taggedBuilds.latest) || {};
    const b = tag.buildId && await getJson('https://api.apify.com/v2/actor-builds/' + tag.buildId);
    let schema = b && b.data && (b.data.inputSchema || (b.data.actorDefinition && b.data.actorDefinition.input));
    if (typeof schema === 'string') { try { schema = JSON.parse(schema); } catch (e) { schema = null; } }
    const props = schema && schema.properties || {};
    console.log('   input: ' + Object.entries(props).map(([k, v]) => `${k}(${v.type}${v.enum ? ':' + v.enum.join('/') : ''}${v.default !== undefined ? '=' + JSON.stringify(v.default).slice(0, 30) : ''})`).join(', ').slice(0, 1500));
  }
})();
