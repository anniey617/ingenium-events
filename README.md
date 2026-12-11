# Ingenium live events feed

Keeps the Events page on the Ingenium Figma site up to date automatically.

```
Google Calendar (committee adds events)  ─┐
                                          ├─► GitHub Action every 3 h ─► events.json (GitHub Pages) ─► Figma Sites code layer
Linktree (sign-up / ticket links)       ──┘
```

- **Event details** come from the two public Google Calendars already shown on ucl-ingenium-events.netlify.app.
- **Sign-up buttons** come from, in order: the calendar event's own description (any ticket/form link pasted there), then the Linktree button whose title best matches the event title (e.g. "Advanced CAD Workshop Tickets" → "Advanced CAD Workshop").

## One-time setup (about 10 minutes)

1. Create a **public** GitHub repo called `ingenium-events` and upload everything in this folder (keep the `.github`, `scripts` and `docs` folders).
2. **Settings → Pages**: Source = *Deploy from a branch*, Branch = `main`, folder = `/docs`. Save.
3. **Actions** tab → *Update events* → **Run workflow**. After a minute, `docs/events.json` appears and is live at
   `https://<your-username>.github.io/ingenium-events/events.json`.
4. In Figma Sites, on the Events page: **Insert → Code layer**, open its code, paste in `figma/IngeniumEvents.tsx`, and set `EVENTS_URL` to the address from step 3. Adjust the `theme` colours to match your design.
5. Publish the site.

## Day-to-day for the committee

- Add the event to the Google Calendar as usual (title, time, location, description).
- For a sign-up button, either **paste the ticket/form link in the event description**, or **add a Linktree button whose title starts with the event name**.
- The site updates within 3 hours. To update immediately: GitHub → Actions → *Update events* → Run workflow.

## Notes

- GitHub pauses scheduled jobs in repos with no activity for 60 days. If the events page goes stale over a long break, re-enable the workflow in the Actions tab (or just click Run workflow).
- Sign-up link domains recognised are listed in `SIGNUP_DOMAINS` at the top of `scripts/build-events.mjs`; add more there if you start using another ticketing site.
- If a calendar can't be read, the job fails and the old `events.json` stays in place, so the site never goes blank.
- Run locally: `node scripts/build-events.mjs` (Node 18+, no installs needed).
