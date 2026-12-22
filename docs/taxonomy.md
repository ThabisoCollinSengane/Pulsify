# Pulsefy labels

One file holds every label: `apps/shared/taxonomy.js`. Pages load it as `window.PulsefyTaxonomy`, the API requires it.
Each label has an id, a name, what it means, examples, when not to use it, and other spellings ("Hip-Hop" → `hiphop`).

| For | Labels | Used today |
| --- | --- | --- |
| Events | 41 genres, 10 vibes, setting, dress code, age limit, price level | Yes |
| Businesses | 11 types, 9 tags (`businesses.category`, `businesses.tags`) | Owner picks in Profile; Lumi only suggests (Admin → Labels → Places) |
| Creators | niche, style, reliability | List only |
| Leads (admin only) | hot/warm/cold, how often, ticketing, next step | Rules in `lib/lead-labels.js`, worked out each time `/leads` loads |
| Posts and events | genuine, spam, unsafe, duplicate, wrong location, finished | Spam and unsafe |
| Pickup orders | prep time, risk | List only |
| Durban areas | 16 | List only |

**Trust order:** what the organiser picked, then clear words in the text, then Lumi's reading. Lumi alone can't pass 89%.

| Confidence | What happens |
| --- | --- |
| 90% and up | Goes live |
| 70 to 89% | Goes live, flagged in Admin → Labels |
| Below 70% | Held until an admin decides. If only the genre is missing, the organiser is asked to pick one |

Date, time, place and price read from a poster need 90%, or the organiser confirms them.
"Starting soon" and price level are worked out from the date and price, so they are never stored.

**Changing a label:** edit the file, run `node scripts/taxonomy-sql.js`, paste the block into `db/event_labels.sql` and apply it.
Never rename an id: add another spelling instead.
