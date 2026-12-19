import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarEvents, calendarFile } from '../src/domain/calendar.ts';

process.env.TZ = 'America/New_York';
const application = {
  id:'app-1', company:'Harbor Labs', role:'Design Intern', status:'Saved', notes:'Private notes',
  followUpDate:'2028-02-29', deadline:'2028-03-01',
  stages:[
    {id:'screen', name:'Phone screen', date:'2028-02-01', state:'Completed'},
    {id:'panel', name:'Portfolio panel', date:'2028-07-01', state:'Scheduled'},
    {id:'final', name:'Final', date:'2028-08-01', state:'Planned'},
  ],
};

test('offers only dated follow-ups and scheduled interviews on active applications', () => {
  assert.deepEqual(calendarEvents(application).map(event => event.id), ['app-1-follow', 'panel']);
  for (const status of ['Rejected', 'Withdrawn']) {
    assert.deepEqual(calendarEvents({...application, status}), []);
  }
  assert.deepEqual(calendarEvents({...application, followUpDate:'', stages:[]}), []);
});

test('follow-up IDs distinguish dates, while a rescheduled interview keeps its stage ID', () => {
  function uid(event, time) {
    const file = calendarFile(event, time).replaceAll('\r\n ', '');
    return file.match(/^UID:(.+)$/m)[1];
  }
  const followUp = followUpDate => calendarEvents({...application, followUpDate, stages:[]})[0];
  const first = uid(followUp('2028-05-01'));
  assert.equal(uid(followUp('2028-05-01')), first);
  assert.equal(followUp(''), undefined);
  assert.notEqual(uid(followUp('2028-05-15')), first);

  const [,panel] = calendarEvents(application);
  assert.equal(uid(panel, '10:15'), uid({...panel, date:'2028-07-03'}, '14:00'));
});

test('an all-day follow-up keeps the saved leap day and excludes notes and other activities', () => {
  const [followUp] = calendarEvents(application);
  const file = calendarFile(followUp);
  assert.match(file, /DTSTART;VALUE=DATE:20280229\r\nDTEND;VALUE=DATE:20280301\r\n/);
  assert.match(file, /SUMMARY:Follow-up.*Harbor Labs.*Design Intern/);
  assert.doesNotMatch(file, /Private notes|Portfolio panel/);
  assert.equal(file.match(/BEGIN:VEVENT/g).length, 1);
  assert.ok(file.endsWith('END:VEVENT\r\nEND:VCALENDAR\r\n'));
});

test('a local interview uses the offset on its saved date and may end the next day', () => {
  const [,interview] = calendarEvents(application);
  const file = calendarFile(interview, '23:45', 45);
  assert.match(file, /DTSTART:20280702T034500Z\r\nDTEND:20280702T043000Z\r\n/);
  assert.match(file, /SUMMARY:Interview.*Portfolio panel.*Harbor Labs.*Design Intern/);
  assert.match(file, /DTSTAMP:\d{8}T\d{6}Z\r\n/);
  assert.throws(() => calendarFile({...interview, date:'2028-03-12'}, '02:30', 30), /time/i);
});

test('calendar text cannot add properties or split multibyte characters across folded lines', () => {
  const [followUp] = calendarEvents({...application, company:'A, B; C\\D\r\nATTENDEE:test', role:'設計🎓'.repeat(24)});
  const file = calendarFile(followUp);
  assert.doesNotMatch(file, /\r\nATTENDEE:/);
  for (const line of file.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75);
  const unfolded = file.replaceAll('\r\n ', '');
  assert.ok(unfolded.includes('A\\, B\\; C\\\\D\\nATTENDEE:test'));
  assert.ok(unfolded.includes('設計🎓'.repeat(24)));
});
