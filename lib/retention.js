'use strict';

// POPIA s14 / GDPR art. 5(1)(e): keep personal information only as long as it's needed.
// Run once a day from the email-queue cron. Each step is independent and logged.
//   - Sent/failed emails (payload holds names, ticket QR codes): deleted 30 days after creation.
//   - ID documents (selfie + ID): files and records deleted 90 days after the admin's latest
//     approve/reject decision, unless the person has a new request pending or uploaded since.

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
  // Candidates = people who still have ID files: profile URLs, or kyc_documents rows.
  const [{ data: withUrls, error: uErr }, { data: oldDocs, error: dErr }] = await Promise.all([
    db.from('profiles').select('id').in('verif_status', ['approved', 'rejected'])
      .or('face_scan_url.not.is.null,id_doc_url.not.is.null').limit(1000),
    db.from('kyc_documents').select('user_id').lt('uploaded_at', cutoff90).limit(1000),
  ]);
  if (uErr || dErr) { console.error('[retention] kyc candidates', (uErr || dErr).message); return out; }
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
