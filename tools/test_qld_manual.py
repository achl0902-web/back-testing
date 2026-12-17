"""Run with python3 -B -m unittest discover -s tools -p test_qld_manual.py."""
import datetime as dt
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import qld_manual as m


class Tests(unittest.TestCase):
    def setUp(self):
        self.now = dt.datetime.fromisoformat('2026-12-16T22:30:00Z')
        day = '2026-12-16'
        self.status = dict(strategy='v2', macro_ok=True, infl_ok=True, stale=False, date=day,
                           regime='out', next='out', action=None)
        self.status['fresh'] = dict(ok=True, stale=False, failure=None, missing_series=[], missing_sessions=[],
                                    qqq_proxy_dates=[], series_last=dict.fromkeys(m.collect.SERIES, day),
                                    checked='2026-12-16T22:00Z', valid_until='2026-12-17T21:30:00Z',
                                    expected_last=day, data_last=day)
        meta = dict(date=day, rev=0, issuedAt='2026-12-16T22:05Z')
        def model(name, p, ledger=False):
            row = dict(k='regime', cdf=[p] * 5)
            return dict(model=name, items={'regime': row} if ledger else [row])
        old, new = 'fsim-2.1', 'fsim-3.0-m3'
        self.status['forecast'] = dict(**meta, **model(new, .6), ck=[5, 10, 20, 40, 60],
                                       legacy=model(old, .5), display=dict(model=new),
                                       shadow=dict(**model(new, .6), operational=dict(ok=True)))
        self.log = [dict(**meta, **model(old, .5, True), displayModel=new, shadow=model(new, .6, True))]

    def test_valid_inputs(self):
        self.assertEqual(m.validate(self.status, self.log, self.now), {'fsim-2.1': .5, 'fsim-3.0-m3': .6})

    def test_stale_and_shifted_dates(self):
        with self.assertRaises(ValueError):
            m.validate(self.status, self.log, self.now + dt.timedelta(days=1))
        self.status['fresh']['series_last']['fx'] = '2026-12-15'
        with self.assertRaises(ValueError):
            m.validate(self.status, self.log, self.now)

    def test_ledger_and_display(self):
        self.status['forecast']['items'][0]['cdf'][2] = .8
        with self.assertRaises(ValueError):
            m.validate(self.status, self.log, self.now)
        self.status['forecast']['items'][0]['cdf'][2] = .6
        self.log[0]['items']['regime']['cdf'][2] = .9
        with self.assertRaises(ValueError):
            m.validate(self.status, self.log, self.now)

    def test_no_implicit_event(self):
        self.status['next'] = 'in'
        with self.assertRaises(ValueError):
            m.validate(self.status, self.log, self.now)

    def test_missing_empty_truncated_or_invalid_reply(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            old = root / 'OHLC_SPX.csv'
            new = root / 'received'
            new.mkdir()
            header = 'date,High,Low,Close\n'
            rows = '2026-12-15,3,1,2\n2026-12-16,4,2,3\n'
            old.write_text(header + rows)
            with self.assertRaises(ValueError):
                m.check_history(root, new)
            for replacement in ('', rows.splitlines()[1], rows.replace(',2,3', ',2,nan')):
                (new / old.name).write_text(header + replacement)
                with self.assertRaises(ValueError):
                    m.check_history(root, new)
            (new / old.name).write_text(header + rows.replace(',2,3', ',2,3.5'))
            m.check_history(root, new)

    def test_never_overwrite_or_target_repo(self):
        for dest in (Path(m.ROOT).parent, m.ROOT / 'qld' / 'site'):
            result = subprocess.run([sys.executable, '-B', m.__file__, '--build', '--output', str(dest)],
                                    capture_output=True, text=True, timeout=8)
            self.assertEqual(result.returncode, 2)
            self.assertIn('new directory outside', result.stderr)
