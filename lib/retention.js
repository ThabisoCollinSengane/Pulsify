'use strict';

// POPIA s14 / GDPR art. 5(1)(e): keep personal information only as long as it's needed.
// Run once a day from the email-queue cron. Each step is independent and logged.
//   - Sent/failed emails (payload holds names, ticket QR codes): deleted 30 days after creation.
//   - ID documents (selfie + ID): files and records deleted 90 days after the admin's latest
//     approve/reject decision, unless the person has a new request pending or uploaded since.
//   - Page-view counts (db/page_views.sql): deleted 90 days after the visit.
//   - Weather forecasts (db/weather_cache.sql): deleted after a day.
//   - Organiser posts we pulled (db/organiser_post_inbox.sql): 30 days after drafted/dismissed,
//     60 days if never used, and any the withdraw route missed (rows + stored images).
//   - Email replies from leads (lead_activities type email_reply): deleted 12 months after the reply.
//   - /leads Inbox email threads (db/email_threads.sql): messages 12 months, then empty threads.

const DAY = 86400000;
const pathIn = (u, bucket) => (u && u.includes(`/${bucket}/`)) ? decodeURIComponent(u.split(`/${bucket}/`)[1].split('?')[0]) : null;

async function runRetention(db) {
  const out = {};

  const cutoff30 = new Date(Date.now() - 30 * DAY).toISOString();
  const { data: em, error: emErr } = await db.from('pending_emails')
    .delete().in('status', ['sent', 'failed']).lt('created_at', cutoff30).select('id');
  if (emErr) console.error('[retention] emails', emErr.message);
  out.emails_purged = emErr ? null : em.length;

  const cutoff90 = new Date(Date.now() - 90 * DAY).toISOString();
  const { error: pvErr } = await db.from('page_views').delete().lt('created_at', cutoff90);
  if (pvErr) console.error('[retention] page views', pvErr.message);

  // Weather forecasts (db/weather_cache.sql) are only used for 3 hours
  const { error: wxErr } = await db.from('weather_cache').delete().lt('fetched_at', new Date(Date.now() - DAY).toISOString());
  if (wxErr) console.error('[retention] weather cache', wxErr.message);

  // Lead email replies (lib/inbox.js): kept 12 months, then deleted
  const { error: lrErr } = await db.from('lead_activities').delete().eq('type', 'email_reply')
    .lt('created_at', new Date(Date.now() - 365 * DAY).toISOString());
  if (lrErr) console.error('[retention] lead email replies', lrErr.message);

  // Email threads (db/email_threads.sql): messages kept 12 months; a thread whose latest message is
  // older than that has no messages left, so it goes too (its messages cascade).
  const cutoff365 = new Date(Date.now() - 365 * DAY).toISOString();
  const { error: etmErr } = await db.from('email_messages').delete().lt('created_at', cutoff365);
  if (etmErr) console.error('[retention] email messages', etmErr.message);
  const { error: ettErr } = await db.from('email_threads').delete().lt('last_message_at', cutoff365);
  if (ettErr) console.error('[retention] email threads', ettErr.message);

  // Organiser posts we pulled (db/organiser_post_inbox.sql): drafted/dismissed 30 days after the
  // decision, unused ones 60 days after the pull, and any left from a withdrawn consent. Files first.
  try {
    const cutoff60 = new Date(Date.now() - 60 * DAY).toISOString();
    const inbox = () => db.from('organiser_post_inbox');
    const lists = await Promise.all([
      inbox().select('id,image_path').in('status', ['drafted', 'dismissed']).lt('decided_at', cutoff30).limit(1000),
      inbox().select('id,image_path').eq('status', 'new').lt('fetched_at', cutoff60).limit(1000),
      inbox().select('id,image_path,organiser_consents!inner(status)').eq('organiser_consents.status', 'withdrawn').limit(1000),
    ]);
    const bad = lists.find(l => l.error);
    if (bad) throw bad.error;
    const due = [...new Map(lists.flatMap(l => l.data || []).map(p => [p.id, p])).values()];
    let purged = 0;
    for (let i = 0; i < due.length; i += 100) {
      const chunk = due.slice(i, i + 100), paths = chunk.map(p => p.image_path).filter(Boolean);
      if (paths.length) {
        const { error } = await db.storage.from('organiser-inbox').remove(paths);
        if (error) { console.error('[retention] organiser post files', error.message); continue; }
      }
      const { error } = await inbox().delete().in('id', chunk.map(p => p.id));
      if (error) console.error('[retention] organiser posts', error.message); else purged += chunk.length;
    }
    out.organiser_posts_purged = purged;
  } catch (e) { console.error('[retention] organiser posts', e.message); }

  // Candidates = people who still have ID files: profile URLs, or kyc_documents rows.
  // Page through everything (ordered), so people not yet due can't crowd out those who are.
  const pageAll = async (build) => {
    const rows = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await build().range(from, from + 999);
      if (error) throw error;
      rows.push(...(data || []));
      if (!data || data.length < 1000) return rows;
    }
  };
  let withUrls, oldDocs;
  try {
    [withUrls, oldDocs] = await Promise.all([
      pageAll(() => db.from('profiles').select('id').in('verif_status', ['approved', 'rejected'])
        .or('face_scan_url.not.is.null,id_doc_url.not.is.null').order('id')),
      pageAll(() => db.from('kyc_documents').select('user_id').lt('uploaded_at', cutoff90).order('id')),
    ]);
  } catch (e) { console.error('[retention] kyc candidates', e.message); return out; }
  const candidates = [...new Set([...(withUrls || []).map(r => r.id), ...(oldDocs || []).map(r => r.user_id)])];
  let cleared = 0;
  for (let i = 0; i < candidates.length; i += 50) {
    const chunk = candidates.slice(i, i + 50);
    const [{ data: profs }, { data: decisions }, { data: docs }] = await Promise.all([
      db.from('profiles').select('id,verif_status,face_scan_url,id_doc_url').in('id', chunk),
      db.from('admin_activity_log').select('target_id,created_at')
        .in('action_type', ['verif_approve', 'verif_reject']).in('target_id', chunk),
      db.from('kyc_documents').select('id,user_id,storage_path,uploaded_at').in('user_id', chunk),
    ]);
    const latest = {};
    for (const d of decisions || []) if (!latest[d.target_id] || d.created_at > latest[d.target_id]) latest[d.target_id] = d.created_at;
    // Due: decided (not pending again), latest decision > 90 days ago, and nothing uploaded since then.
    const due = (profs || []).filter(p => ['approved', 'rejected'].includes(p.verif_status)
      && latest[p.id] && latest[p.id] < cutoff90
      && !(docs || []).some(d => d.user_id === p.id && d.uploaded_at > latest[p.id]));
    if (!due.length) continue;
    const ids = new Set(due.map(p => p.id));
    const dueDocs = (docs || []).filter(d => ids.has(d.user_id));
    const paths = [...new Set([
      ...dueDocs.map(d => d.storage_path),
      ...due.flatMap(p => [pathIn(p.face_scan_url, 'verification-docs'), pathIn(p.id_doc_url, 'verification-docs')]),
    ].filter(Boolean))];
    if (paths.length) {
      const { error } = await db.storage.from('verification-docs').remove(paths);
      if (error) { console.error('[retention] kyc files', error.message); continue; }
    }
    if (dueDocs.length) {
      const { error } = await db.from('kyc_documents').delete().in('id', dueDocs.map(d => d.id));
      if (error) console.error('[retention] kyc rows', error.message);
    }
    const { error: upErr } = await db.from('profiles').update({ face_scan_url: null, id_doc_url: null }).in('id', [...ids]);
    if (upErr) console.error('[retention] kyc profile urls', upErr.message);
    cleared += ids.size;
  }
  out.kyc_cleared = cleared;
  return out;
}

module.exports = { runRetention };
