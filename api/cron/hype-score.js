const { sb, CORS, cronAuthorized } = require('../../lib/shared');

module.exports = async (req, res) => {
  Object.entries(CORS).forEach(([k, v]) => res.setHeader(k, v));
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (!cronAuthorized(req)) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const { error } = await sb().rpc('recompute_hype_scores');
    if (error) return res.status(400).json({ error: error.message });
    // The map Outdoors import runs in the database (pg_cron + pg_net, db/outdoor_pois_pgnet.sql).
    return res.status(200).json({ ok: true });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};
