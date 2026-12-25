#!/usr/bin/env python3
"""Regression/failure tests for collect.py: collection success = required sessions present."""
import datetime as dt, os, sys, unittest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import collect
from collect import assess, collect as run_collect, expected_session, sessions_between

D = dt.date
# Base last 2026-12-11 (Fri); expected 2026-12-14 (Mon). Required: ndx [12-14], qqq [12-11, 12-14].
BASE, EXP = D(2026, 12, 11), D(2026, 12, 14)
REQ = {'ndx': sessions_between(BASE, EXP), 'qqq': [BASE] + sessions_between(BASE, EXP)}
FULL = {'ndx': {'2026-12-11': 100.0, '2026-12-14': 101.0},
        'qqq': {'2026-12-11': 50.0, '2026-12-14': 50.5},
        'fx': {'2026-12-14': 1400.0}, 'tb': {'2026-12-14': 0.04}, 'vix': {'2026-12-14': 20.0}}

def providers(table):
    """table: {provider_name: {series: (data, kind)}} -> provider list recording calls."""
    calls = []
    def make(name):
        def fetch(series, start):
            calls.append((name, series))
            return table.get(name, {}).get(series, ({}, 'adj' if series == 'qqq' else 'close'))
        return fetch
    return [(name, make(name)) for name in table], calls

def yahoo_only(series_data):
    return providers({'yahoo': {nm: (dict(d), 'adj' if nm == 'qqq' else 'close')
                                 for nm, d in series_data.items()}})

class CollectTest(unittest.TestCase):
    def test_all_normal(self):
        prov, calls = yahoo_only(FULL)
        series, sources, _ = run_collect(REQ, '2026-11-21', prov)
        v = assess(BASE, EXP, series, EXP)
        self.assertFalse(v['stale']); self.assertIsNone(v['failure'])
        self.assertEqual(sources['qqq'], 'yahoo')
        self.assertAlmostEqual(series['qqq']['2026-12-14'] / series['qqq']['2026-12-11'] - 1, 0.01)

    def test_qqq_latest_missing_triggers_fallback_for_qqq_only(self):
        # The 2026-12-15 incident: Yahoo returns QQQ through 12-11 only, everything else fresh.
        stale_qqq = dict(FULL, qqq={'2026-12-09': 49.0, '2026-12-10': 49.5, '2026-12-11': 50.0})
        plain = {'2026-12-09': 98.0, '2026-12-10': 99.0, '2026-12-11': 100.0, '2026-12-14': 101.0}
        prov, calls = providers({
            'yahoo': {nm: (dict(d), 'adj' if nm == 'qqq' else 'close') for nm, d in stale_qqq.items()},
            'stooq': {'qqq': (plain, 'close')}})
        series, sources, attempts = run_collect(REQ, '2026-11-21', prov)
        self.assertIn(('stooq', 'qqq'), calls)
        self.assertNotIn(('stooq', 'ndx'), calls)  # only the missing series is re-fetched
        # Chained by returns onto the adjusted level: 50 * 101/100, not the plain level 101.
        self.assertAlmostEqual(series['qqq']['2026-12-14'], 50.5)
        self.assertEqual(sources['qqq'], 'stooq')
        self.assertFalse(assess(BASE, EXP, series, EXP)['stale'])

    def test_yahoo_past_data_only_is_not_success(self):
        old = {nm: {'2026-12-11': list(d.values())[0]} for nm, d in FULL.items()}
        prov, _ = yahoo_only(old)
        series, _, _ = run_collect(REQ, '2026-11-21', prov)
        v = assess(BASE, EXP, series, BASE)
        self.assertTrue(v['stale']); self.assertEqual(v['failure']['kind'], 'data')
        self.assertEqual(v['missing'], ['2026-12-14'])
        self.assertIn('qqq', v['missing_series'])

    def test_middle_session_missing(self):
        base, exp = D(2026, 12, 9), D(2026, 12, 14)  # sessions 12-10, 12-11, 12-14
        req = {'ndx': sessions_between(base, exp), 'qqq': [base] + sessions_between(base, exp)}
        gap = dict(FULL, qqq={'2026-12-09': 49.0, '2026-12-14': 50.5})  # 12-10/12-11 missing
        prov, _ = yahoo_only(gap)
        series, _, _ = run_collect(req, '2026-11-19', prov)
        # Appending stops at the first incomplete session (12-10), so last appended = base.
        v = assess(base, exp, series, base)
        self.assertTrue(v['stale'])
        self.assertEqual(v['missing'], ['2026-12-10', '2026-12-11', '2026-12-14'])

    def test_adjustment_basis_mismatch_rejected(self):
        # Plain-close overlap contains a dividend drop: returns disagree -> reject, stay stale.
        stale_qqq = dict(FULL, qqq={'2026-12-09': 49.0, '2026-12-10': 49.5, '2026-12-11': 50.0})
        plain = {'2026-12-09': 98.0, '2026-12-10': 98.7, '2026-12-11': 100.0, '2026-12-14': 101.0}
        prov, _ = providers({
            'yahoo': {nm: (dict(d), 'adj' if nm == 'qqq' else 'close') for nm, d in stale_qqq.items()},
            'nasdaq': {'qqq': (plain, 'close')}})
        series, _, attempts = run_collect(REQ, '2026-11-21', prov)
        self.assertNotIn('2026-12-14', series['qqq'])
        self.assertEqual(attempts['qqq'][-1][1], 'rejected:return-basis-mismatch')
        self.assertTrue(assess(BASE, EXP, series, BASE)['stale'])

    def test_all_providers_fail(self):
        prov, _ = providers({'yahoo': {}, 'stooq': {}, 'nasdaq': {}})
        series, _, _ = run_collect(REQ, '2026-11-21', prov)
        v = assess(BASE, EXP, series, BASE)
        self.assertTrue(v['stale']); self.assertEqual(v['missing_series'], ['ndx', 'qqq'])

    def test_previous_stale_then_recovery_and_repeat_same_day(self):
        # Same required set collected twice (repeat run same trading day) is idempotent.
        prov, _ = yahoo_only(FULL)
        s1, _, _ = run_collect(REQ, '2026-11-21', prov)
        s2, _, _ = run_collect(REQ, '2026-11-21', prov)
        self.assertEqual(s1, s2)
        self.assertFalse(assess(BASE, EXP, s2, EXP)['stale'])

    def test_yahoo_retry_recovers_transient(self):
        table = {'yahoo': {}, 'yahoo-retry': {nm: (dict(d), 'adj' if nm == 'qqq' else 'close')
                                              for nm, d in FULL.items()}}
        prov, calls = providers(table)
        series, sources, _ = run_collect(REQ, '2026-11-21', prov)
        self.assertFalse(assess(BASE, EXP, series, EXP)['stale'])
        self.assertEqual(sources['ndx'], 'yahoo-retry')

class SavedTest(unittest.TestCase):
    """2026-12-24: Yahoo dropped 12-22, published the day before, while returning 12-21 and 12-23."""
    DAYS = ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23']
    NDX = dict(zip(DAYS, [26252.68, 27406.29, 27826.76, 27897.92, 27528.26, 27700.0]))
    RET = dict(zip(DAYS, [0.02, 0.0445269, 0.01574793, 0.001878084, -0.01297952, 0.006]))
    SAVED = {'ndx': dict(list(NDX.items())[:5]), 'qqq': dict(list(RET.items())[:5])}

    def run_gap(self, saved, drop='2026-12-22', scale=1.0):
        qqq, level = {}, 640.0
        for d in self.DAYS:
            level *= 1 + self.RET[d]; qqq[d] = level
        self.full = dict(qqq)
        got = {'ndx': {d: v * scale for d, v in self.NDX.items() if d != drop}, 'qqq': {d: v for d, v in qqq.items() if d != drop},
               'fx': {'2026-12-23': 1340.0}, 'tb': {'2026-12-23': 0.04}, 'vix': {'2026-12-23': 17.0}}
        table = {nm: (d, 'adj' if nm == 'qqq' else 'close') for nm, d in got.items()}
        prov, self.calls = providers({'yahoo': table, 'yahoo-retry': table, 'stooq': {}, 'nasdaq': {}})
        base, exp = D(2026, 12, 18), D(2026, 12, 23)
        req = {'ndx': sessions_between(base, exp), 'qqq': [base] + sessions_between(base, exp)}
        return run_collect(req, '2026-12-01', prov, saved=saved)

    def test_dropped_session_comes_from_published_history(self):
        series, sources, attempts = self.run_gap(self.SAVED)
        self.assertEqual(series['ndx']['2026-12-22'], 27528.26)
        self.assertAlmostEqual(series['qqq']['2026-12-22'], self.full['2026-12-22'], places=6)
        self.assertEqual((sources['ndx'], sources['qqq']), ('yahoo', 'yahoo'))
        self.assertIn(('saved', '2026-12-22'), attempts['ndx'])
        self.assertNotIn(('stooq', 'ndx'), self.calls)  # no slow fallback needed

    def test_never_published_session_stays_missing(self):
        series, _, _ = self.run_gap(self.SAVED, drop='2026-12-23')
        self.assertNotIn('2026-12-23', series['ndx']); self.assertNotIn('2026-12-23', series['qqq'])

    def test_disagreeing_history_or_no_history_is_not_used(self):
        self.assertNotIn('2026-12-22', self.run_gap(self.SAVED, scale=1.01)[0]['ndx'])
        bad = {'qqq': dict(self.SAVED['qqq'], **{'2026-12-21': 0.02})}
        self.assertNotIn('2026-12-22', self.run_gap(bad)[0]['qqq'])
        self.assertNotIn('2026-12-22', self.run_gap({})[0]['ndx'])

    def test_real_published_file_is_readable(self):
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        saved = collect.saved_history(os.path.join(root, 'research', 'data', 'ndx_ms.json'))
        self.assertEqual(set(saved['ndx']), set(saved['qqq'])); self.assertGreater(len(saved['ndx']), 10000)
        self.assertEqual(collect.saved_history('/nonexistent.json'), {})

class CalendarTest(unittest.TestCase):
    def test_holiday_and_weekend(self):
        # 2026-12-25 Fri is Christmas; Sat 12-26 12:00 UTC -> expected Thu 12-24 (early close done).
        self.assertEqual(expected_session(dt.datetime(2026, 12, 26, 12, tzinfo=dt.timezone.utc)), D(2026, 12, 24))
        # Thanksgiving 2026-11-26 Thu; Fri 11-27 early close 13:00 ET = 18:00 UTC, final 18:30 UTC.
        self.assertEqual(expected_session(dt.datetime(2026, 11, 27, 18, 0, tzinfo=dt.timezone.utc)), D(2026, 11, 25))
        self.assertEqual(expected_session(dt.datetime(2026, 11, 27, 18, 31, tzinfo=dt.timezone.utc)), D(2026, 11, 27))

    def test_dst_transitions(self):
        # DST ends 2026-11-01; Mon 11-02 close 16:00 EST = 21:00 UTC, final 21:30 UTC.
        self.assertEqual(expected_session(dt.datetime(2026, 11, 2, 21, 0, tzinfo=dt.timezone.utc)), D(2026, 10, 30))
        self.assertEqual(expected_session(dt.datetime(2026, 11, 2, 21, 31, tzinfo=dt.timezone.utc)), D(2026, 11, 2))
        # DST starts 2027-03-14; Mon 03-15 close 16:00 EDT = 20:00 UTC, final 20:30 UTC.
        self.assertEqual(expected_session(dt.datetime(2027, 3, 15, 20, 0, tzinfo=dt.timezone.utc)), D(2027, 3, 12))
        self.assertEqual(expected_session(dt.datetime(2027, 3, 15, 20, 31, tzinfo=dt.timezone.utc)), D(2027, 3, 15))

    def test_intraday_not_expected(self):
        # During US trading hours the expected session is still the previous close.
        self.assertEqual(expected_session(dt.datetime(2026, 12, 15, 17, 0, tzinfo=dt.timezone.utc)), D(2026, 12, 14))

class KeepDroppedTest(unittest.TestCase):
    def test_day_missing_from_new_response_keeps_saved_value_at_new_level(self):
        import pandas as pd, tempfile
        old = pd.DataFrame({'value': [100.0, 102.0, 104.0, 106.0]}, index=['2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23'])
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, 'Y.csv'); old.to_csv(path, index_label='date')
            # The new response halves the past (dividend/split re-adjustment) and drops 12-22.
            new = pd.DataFrame({'value': [50.0, 51.0, 53.0, 54.0]}, index=['2026-12-18', '2026-12-21', '2026-12-23', '2026-12-24'])
            out = collect.keep_dropped(new, path)
            self.assertEqual(list(out.index), ['2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24'])
            self.assertAlmostEqual(out.loc['2026-12-22', 'value'], 52.0)
            self.assertIs(collect.keep_dropped(new, os.path.join(d, 'none.csv')), new)

class VintageTest(unittest.TestCase):
    def test_new_releases_are_added_and_first_values_kept(self):
        import fetch_vintage as v
        stored = {'2026-10-03': ('219', '2026-10-08')}
        obs = [{'date': '2026-10-03', 'value': '221', 'realtime_start': '2026-10-15'},
               {'date': '2026-10-10', 'value': '230', 'realtime_start': '2026-10-15'}]
        self.assertEqual(v.merge_first(stored, obs), {'2026-10-03': ('219', '2026-10-08'), '2026-10-10': ('230', '2026-10-15')})

    def test_yearly_windows_reach_today_and_never_the_future(self):
        import fetch_vintage as v
        self.assertEqual(v.year_windows({'2025-12-19': ('-0.5', '2025-12-24')}, D(2026, 12, 24)),
                         [('2025-01-01', '2025-12-31'), ('2026-01-01', '2026-12-24')])

if __name__ == '__main__':
    unittest.main()
