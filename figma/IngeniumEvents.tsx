// Figma Sites code layer: live Ingenium events list.
// Paste into a code layer (Insert → Code layer → open the code editor), then
// replace EVENTS_URL with your own GitHub Pages address.

import { useEffect, useState } from "react";

const EVENTS_URL = "https://YOUR-GITHUB-USERNAME.github.io/ingenium-events/events.json";

// Match these to your Figma styles
const theme = {
  font: "inherit",
  text: "#0B1B2B",
  muted: "#5B6B7B",
  accent: "#1F5EFF",
  card: "#FFFFFF",
  border: "#E3E8EF",
  radius: 16,
};

type Event = {
  id: string;
  title: string;
  start: string;
  day: string;
  month: string;
  dateLabel: string;
  timeLabel: string;
  location: string;
  description: string;
  signupUrl: string | null;
};

export default function IngeniumEvents() {
  const [events, setEvents] = useState<Event[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    fetch(`${EVENTS_URL}?t=${Date.now()}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((data) => {
        // Hide anything that has finished since the file was last built
        const now = Date.now();
        setEvents(data.events.filter((e: any) => new Date(e.end).getTime() > now));
      })
      .catch(() => setError(true));
  }, []);

  const wrap: React.CSSProperties = {
    fontFamily: theme.font,
    color: theme.text,
    display: "flex",
    flexDirection: "column",
    gap: 16,
    width: "100%",
  };

  if (error) return <p style={{ ...wrap, color: theme.muted }}>Events couldn't load. Check our Instagram for what's on.</p>;
  if (!events) return <p style={{ ...wrap, color: theme.muted }}>Loading events…</p>;
  if (!events.length) return <p style={{ ...wrap, color: theme.muted }}>No upcoming events yet. Check back soon!</p>;

  return (
    <div style={wrap}>
      {events.map((e) => (
        <article
          key={e.id}
          style={{
            display: "flex",
            gap: 20,
            padding: 20,
            background: theme.card,
            border: `1px solid ${theme.border}`,
            borderRadius: theme.radius,
            alignItems: "flex-start",
            flexWrap: "wrap",
          }}
        >
          <div
            style={{
              minWidth: 64,
              textAlign: "center",
              padding: "8px 0",
              borderRadius: 12,
              background: theme.accent,
              color: "#fff",
            }}
          >
            <div style={{ fontSize: 28, fontWeight: 700, lineHeight: 1 }}>{e.day}</div>
            <div style={{ fontSize: 13, textTransform: "uppercase", letterSpacing: 1 }}>{e.month}</div>
          </div>

          <div style={{ flex: "1 1 240px", display: "flex", flexDirection: "column", gap: 6 }}>
            <h3 style={{ margin: 0, fontSize: 20 }}>{e.title}</h3>
            <div style={{ color: theme.muted, fontSize: 14 }}>
              {e.dateLabel} · {e.timeLabel}
              {e.location && <> · {e.location}</>}
            </div>
            {e.description && (
              <p style={{ margin: "4px 0 0", fontSize: 15, lineHeight: 1.5, whiteSpace: "pre-line" }}>
                {e.description.length > 220 ? e.description.slice(0, 220).trimEnd() + "…" : e.description}
              </p>
            )}
          </div>

          {e.signupUrl && (
            <a
              href={e.signupUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                alignSelf: "center",
                padding: "10px 18px",
                borderRadius: 999,
                background: theme.accent,
                color: "#fff",
                fontWeight: 600,
                textDecoration: "none",
                whiteSpace: "nowrap",
              }}
            >
              Sign up
            </a>
          )}
        </article>
      ))}
    </div>
  );
}
