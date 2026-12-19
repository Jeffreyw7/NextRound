import { useState, type FormEvent } from 'react';
import { CalendarDays, Download } from 'lucide-react';
import type { Activity, Application } from '../domain/application';
import { calendarEvents, calendarFile } from '../domain/calendar';

function eventLabel(event: Activity) {
  const date = new Date(event.date + 'T12:00:00').toLocaleDateString('en-US', { dateStyle:'medium' });
  return date + ' · ' + (event.kind === 'Interview' ? event.label : 'Follow-up (all day)');
}

export function CalendarExport({ application }: { application: Application }) {
  const events = calendarEvents(application);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const event = events.find(item => item.id === selected) ?? events[0];
  if (!event) return null;

  function download(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fields = new FormData(e.currentTarget);
    try {
      const contents = calendarFile(event, String(fields.get('time') ?? ''), Number(fields.get('minutes')));
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([contents], { type:'text/calendar;charset=utf-8' }));
      link.download = 'nextround-' + event.kind.toLowerCase() + '-' + event.date + '.ics';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 0);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not download this event.');
    }
  }

  return <form className="form-section application-form calendar-export" onSubmit={download} onChange={() => setError('')}>
    <h3><CalendarDays size={16}/> Calendar event</h3>
    {events.length > 1
      ? <label>Event<select value={event.id} onChange={e => setSelected(e.target.value)}>
          {events.map(item => <option key={item.id} value={item.id}>{eventLabel(item)}</option>)}
        </select></label>
      : <p>{eventLabel(event)}</p>}
    {event.kind === 'Interview' && <div key={event.id}>
      <div className="form-grid">
        <label>Start time<input name="time" type="time" required/></label>
        <label>Duration<select name="minutes" defaultValue="30">
          {[15, 30, 45, 60, 90, 120].map(m => <option key={m} value={m}>{m} minutes</option>)}
        </select></label>
      </div>
      <p>Times use {Intl.DateTimeFormat().resolvedOptions().timeZone} and apply only to this download.</p>
    </div>}
    {error && <div role="alert" className="error-box">{error}</div>}
    <button className="button secondary" type="submit"><Download size={16}/> Download calendar event</button>
  </form>;
}
