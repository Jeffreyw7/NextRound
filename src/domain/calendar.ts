import { activities, type Activity, type Application } from './application.ts';

export function calendarEvents(application: Application) {
  return application.deleted ? [] : activities([application]).filter(event => event.kind !== 'Deadline');
}

function escapeText(value: string) {
  return value.replace(/[\\;,]/g, '\\$&').replace(/\r\n?|\n/g, '\\n');
}

// iCalendar limits lines to 75 UTF-8 bytes, including the continuation space.
function fold(line: string) {
  const encoder = new TextEncoder();
  let result = '', bytes = 0;
  for (const char of line) {
    const size = encoder.encode(char).length;
    if (bytes + size > 75) {
      result += '\r\n ';
      bytes = 1;
    }
    result += char;
    bytes += size;
  }
  return result;
}

function utc(date: Date) {
  return date.toISOString().slice(0, 19).replace(/[-:]/g, '') + 'Z';
}

function eventDates(event: Activity, time: string, minutes: number) {
  if (event.kind === 'Follow-up') {
    // DATE has no time zone, and the end of an all-day event is exclusive.
    const end = new Date(event.date + 'T00:00:00Z');
    end.setUTCDate(end.getUTCDate() + 1);
    return ['DTSTART;VALUE=DATE:' + event.date.replaceAll('-', ''),
      'DTEND;VALUE=DATE:' + utc(end).slice(0, 8)];
  }

  const start = new Date(event.date + 'T' + time);
  // The Date constructor silently advances a time skipped by daylight saving.
  if (start.toTimeString().slice(0, 5) !== time) {
    throw new Error('Choose a valid local time for this interview date.');
  }
  const end = new Date(start.getTime() + minutes * 60_000);
  return ['DTSTART:' + utc(start), 'DTEND:' + utc(end)];
}

export function calendarFile(event: Activity, time = '', minutes = 30) {
  const { company, role } = event.application;
  // An application can have successive follow-ups. Interviews already have a stable stage ID.
  const uid = event.kind === 'Follow-up' ? event.id + '-' + event.date : event.id;
  const title = event.kind === 'Interview' ? 'Interview · ' + event.label : 'Follow-up';
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//NextRound//Calendar//EN',
    'BEGIN:VEVENT', 'UID:' + escapeText(uid) + '@nextround.local', 'DTSTAMP:' + utc(new Date()),
    ...eventDates(event, time, minutes),
    'SUMMARY:' + escapeText(title + ' · ' + company + ' · ' + role),
    'END:VEVENT', 'END:VCALENDAR', '',
  ].map(fold).join('\r\n');
}
