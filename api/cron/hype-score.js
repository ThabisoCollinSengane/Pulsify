const { sb, CORS, cronAuthorized } = require('../../lib/shared');
const { refreshOutdoorPois } = require('../../lib/outdoor');

module.exports = async (req, res) => {
  Object.entries(CORS).forEach(([k, v]) => res.setHeader(k, v));
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (!cronAuthorized(req)) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const { error } = await sb().rpc('recompute_hype_scores');
    if (error) return res.status(400).json({ error: error.message });
    // Map Outdoors layer (OpenStreetMap beaches/parks/viewpoints): weekly, one Overpass request ≤ 20 s.
    let outdoor = null;
    try { outdoor = await refreshOutdoorPois(); }
    catch (e) { console.error('[hype-score] outdoor refresh failed:', e.message); outdoor = { error: e.message }; }
    return res.status(200).json({ ok: true, outdoor });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};
