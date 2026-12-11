"""Read only the explicitly synthetic LOCAL calendar created by the UI."""
import argparse
import datetime as dt
import json
from pathlib import Path
import re
import shlex
import subprocess

PACKAGE = 'jp.shijimiworks.schoolflow.preview'
def query(table, projection, selection):
    output = subprocess.check_output(['adb', 'shell', 'content', 'query', '--uri', 'content://com.android.calendar/' + table,
                                      '--projection', projection, '--where', shlex.quote(selection)], text=True)
    if 'Error' in output or 'Exception' in output:
        raise AssertionError('Synthetic CalendarProvider query failed')
    return [dict(part.split('=', 1) for part in re.sub(r'^Row: \d+ ', '', line).split(', ') if '=' in part)
            for line in output.splitlines() if line.startswith('Row:')]

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('phase', choices=['created', 'updated', 'deleted'])
    args = parser.parse_args()
    calendars = query('calendars', '_id:account_name:account_type',
                      "account_name='SchoolFlow Synthetic (device only)' AND account_type='LOCAL'")
    assert len(calendars) == 1, 'Exactly one synthetic LOCAL calendar expected'
    calendar_id = calendars[0]['_id']
    assert calendar_id.isdecimal()
    rows = query('events', '_id:calendar_id:title:dtstart:dtend:allDay:customAppPackage:deleted',
                 f"calendar_id={calendar_id} AND customAppPackage='{PACKAGE}' AND deleted=0")
    if args.phase == 'deleted':
        assert not rows, 'Synthetic app event must be absent after explicit deletion'
    else:
        assert len(rows) == 1, 'Registration/update must leave exactly one mapped event'
        row = rows[0]
        assert row['title'] == 'Parent native calendar'
        expected = (dt.datetime(2027, 1, 22, 5, tzinfo=dt.timezone.utc), dt.datetime(2027, 1, 22, 6, tzinfo=dt.timezone.utc), '0') if args.phase == 'created' else (
            dt.datetime(2027, 1, 24, tzinfo=dt.timezone.utc), dt.datetime(2027, 1, 25, tzinfo=dt.timezone.utc), '1')
        assert int(row['dtstart']) == int(expected[0].timestamp() * 1000)
        assert int(row['dtend']) == int(expected[1].timestamp() * 1000)
        assert row['allDay'] == expected[2]
        assert row['customAppPackage'] == PACKAGE
    out = Path('.local/parent-ui')
    out.mkdir(parents=True, exist_ok=True)
    # Do not emit event titles, account names, or real calendar contents in diagnostics.
    (out / f'calendar-{args.phase}.json').write_text(json.dumps({'status': 'PASS', 'phase': args.phase,
        'scope': 'synthetic LOCAL calendar only', 'eventCount': len(rows), 'googleSyncTested': False}, indent=2) + '\n')
    print(f'Synthetic calendar {args.phase}: PASS')

if __name__ == '__main__':
    main()
