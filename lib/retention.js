'use strict';

// POPIA s14 / GDPR art. 5(1)(e): keep personal information only as long as it's needed.
// Run once a day from the email-queue cron. Each step is independent and logged.
//   - Sent/failed emails (payload holds names, ticket QR codes): deleted 30 days after creation.
//   - ID documents (selfie + ID): files and records deleted 90 days after the admin's latest
//     approve/reject decision, unless the person has a new request pending.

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
  const { data: old, error: logErr } = await db.from('admin_activity_log')
    .select('target_id').in('action_type', ['verif_approve', 'verif_reject']).lt('created_at', cutoff90).limit(500);
  if (logErr) { console.error('[retention] kyc log', logErr.message); return out; }
  const candidates = [...new Set((old || []).map(r => r.target_id).filter(Boolean))];
  if (!candidates.length) { out.kyc_cleared = 0; return out; }

  // Only people whose latest decision is older than 90 days and who aren't waiting on a new one.
  const [{ data: recent }, { data: profs, error: pErr }] = await Promise.all([
    db.from('admin_activity_log').select('target_id').in('action_type', ['verif_approve', 'verif_reject'])
      .gte('created_at', cutoff90).in('target_id', candidates),
    db.from('profiles').select('id,face_scan_url,id_doc_url').in('id', candidates).in('verif_status', ['approved', 'rejected']),
  ]);
  if (pErr) { console.error('[retention] kyc profiles', pErr.message); return out; }
  const skip = new Set((recent || []).map(r => r.target_id));
  const due = (profs || []).filter(p => !skip.has(p.id));
  if (!due.length) { out.kyc_cleared = 0; return out; }
  const ids = due.map(p => p.id);

  const { data: docs } = await db.from('kyc_documents').select('id,storage_path').in('user_id', ids).lt('uploaded_at', cutoff90);
  const paths = [...new Set([
    ...(docs || []).map(d => d.storage_path),
    ...due.flatMap(p => [pathIn(p.face_scan_url, 'verification-docs'), pathIn(p.id_doc_url, 'verification-docs')]),
  ].filter(Boolean))];
  if (paths.length) {
    const { error } = await db.storage.from('verification-docs').remove(paths);
    if (error) { console.error('[retention] kyc files', error.message); return out; }
  }
  if (docs?.length) {
    const { error } = await db.from('kyc_documents').delete().in('id', docs.map(d => d.id));
    if (error) console.error('[retention] kyc rows', error.message);
  }
  const { error: upErr } = await db.from('profiles').update({ face_scan_url: null, id_doc_url: null }).in('id', ids);
  if (upErr) console.error('[retention] kyc profile urls', upErr.message);
  out.kyc_cleared = ids.length;
  return out;
}

module.exports = { runRetention };
