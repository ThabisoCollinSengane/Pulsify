-- Social leads (1 Dec 2026): the weekly Durban TikTok/Instagram finder (scripts/scrape-durban-social.js)
-- stores the post it found and, for upcoming events, the event date.
-- Categories it writes: event_organizer | food | event (someone who posted an upcoming event) | creator (food bloggers/reviewers).
alter table public.scraped_leads add column if not exists post_url   text;
alter table public.scraped_leads add column if not exists event_date date;
-- One lead per Instagram account (TikTok already has scraped_leads_tiktok_unique).
create unique index if not exists scraped_leads_instagram_unique
  on public.scraped_leads (lower(instagram)) where instagram is not null;
