# Data breach runbook (POPIA s22 / GDPR art. 33–34)

Use this when personal information may have been seen, copied, changed or lost by someone who
shouldn't have it: a leaked key, a database or storage bucket opened up, a stolen admin login,
an email sent to the wrong people, a bug that showed one user another user's data.

## 1. Contain (first hour)
- Rotate whatever leaked: Supabase service key, admin passwords, `HUBSPOT_TOKEN`, Paystack keys,
  SMTP password, `CRON_SECRET` (Vercel → Settings → Environment Variables, then redeploy).
- Suspend affected admin accounts (Admin → Users → Suspend).
- Close the hole: revert the deploy (push a revert to `main`) or tighten the RLS policy or storage bucket.

## 2. Find out what happened (same day)
- Supabase logs (API, Postgres, Auth, Storage) and Vercel runtime logs for the time window.
- `admin_activity_log` for staff actions (`kyc_viewed`, `kyc_list_viewed`, role changes, blasts).
- Write down: what data, how many people, when it started and stopped, who had access, and whether it's fixed.

## 3. Notify
- **Information Regulator (South Africa):** as soon as reasonably possible after you learn of it.
  Use the breach notification form on inforegulator.org.za (eService portal).
  Include what happened, what data, the likely impact, what you've done, and a contact.
- **Affected people:** as soon as reasonably possible, by email (and in-app if useful). Tell them
  what happened, what data was involved, what we've done and what they can do (for example change
  their password or watch for phishing). Don't delay this for the investigation unless the police ask you to.
- **EU/UK users (GDPR):** the supervisory authority within 72 hours when there's a risk to people.
- **Paystack / HubSpot / Supabase:** tell them if their systems or keys were involved.

## 4. Afterwards
- Keep a record of every incident (what, when, who was told, what changed), including ones that
  didn't need notifying. Store it in the owner's records, not in this repo.
- Fix the root cause and add a note to CLAUDE.md so it doesn't come back.

Contact for privacy matters: privacy@pulsefy.co.za (Information Officer).
