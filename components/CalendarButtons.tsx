import { calendarLinks } from "@/lib/ics";

/** Google / Apple / download buttons for a calendar feed. */
export default function CalendarButtons({ url, label = "Add your drives to your calendar" }: { url: string; label?: string }) {
  const l = calendarLinks(url);
  return (
    <div className="box">
      <h3>{label}</h3>
      <p className="small">Subscribing keeps your calendar up to date if a drive changes. Each event has the location and who to call.</p>
      <div className="bar" style={{ margin: "8px 0 0" }}>
        <a className="btn go" href={l.google} target="_blank" rel="noopener noreferrer">Google Calendar</a>
        <a className="btn" href={l.apple}>iPhone / Apple Calendar</a>
        <a className="btn" href={l.download}>Download .ics file</a>
      </div>
    </div>
  );
}
