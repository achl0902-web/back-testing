"""No network, orders or real issues: drive the same issue function the workflow runs."""
import datetime as dt
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

import collect
import transition_review as tr

NOW = dt.datetime.fromisoformat('2026-12-15T22:10:00+00:00')


def status(kind='exit'):
    day = '2026-12-15'
    return dict(strategy='v2', date=day, regime='in' if kind == 'exit' else 'out',
                next='out' if kind == 'exit' else 'in', action=dict(type=kind, msg='가상 금액 mock999'),
                reentryOK=kind == 'reentry', inflBlock=False, inflNow={'on': False},
                infl_ok=True, macro_ok=True, stale=False, fresh=dict(
                    stale=False, ok=True, data_last=day, expected_last=day,
                    valid_until='2026-12-16T16:30:00-05:00', checked='2026-12-15T22:02Z',
                    series_last=dict.fromkeys(collect.SERIES, day)))


class Review(unittest.TestCase):
    def test_both_directions_and_no_trade_instructions(self):
        for kind in ('exit', 'reentry'):
            s = status(kind)
            title, text = tr.review(s, NOW)
            self.assertIn(kind.upper(), title)
            self.assertIn('종합 재검토', title)
            self.assertIn('전량 보유·일부 매도·전량 매도' if kind == 'exit' else '위험 노출을 늘릴지', text)
            self.assertIn('정기 적립과 단계별 추가매수', text)
            self.assertNotIn('mock999', text)
            self.assertNotIn('SGOV', title)
            self.assertEqual(tr.review(dict(s, forecast={'p': 1}), NOW), (title, text))

    def test_state_is_not_event_and_technical_is_not_reentry(self):
        for state in ('in', 'out'):
            self.assertIsNone(tr.review(dict(status(), regime=state, next=state, action=None), NOW))
            self.assertIsNone(tr.review(dict(status(), regime=state, next=state), NOW))
        for change in (dict(reentryOK=False), dict(inflBlock=True, inflNow={'on': True}),
                       dict(inflNow={'on': True}), dict(action=None), dict(action={'type': 'exit'}),
                       dict(infl_ok=False), dict(macro_ok=False), dict(strategy='v1')):
            self.assertIsNone(tr.review(dict(status('reentry'), **change), NOW))

    def test_good_friday_does_not_drop_or_invent_a_signal_bar(self):
        # https://www.nyse.com/markets/hours-calendars : no bar on Good Friday.
        for day in (dt.date(2026, 4, 3), dt.date(2027, 3, 26), dt.date(2028, 4, 14)):
            with self.subTest(day=day):
                before, after = day - dt.timedelta(days=1), day + dt.timedelta(days=3)
                self.assertEqual(collect.expected_session(collect.close_final(day)), before)
                self.assertEqual(collect.sessions_between(before, after), [after])
        self.assertTrue(collect.is_session(dt.date(2026, 3, 27)))
        self.assertTrue(collect.is_session(dt.date(2027, 4, 16)))

    def test_final_close_expiry_and_bad_data(self):
        s = status()
        for change in (dict(stale=True), dict(ok=False), dict(ok=None), dict(failure={'kind': 'model'}),
                       dict(expected_last='2026-12-14'), dict(data_last='2026-12-14'), dict(series_last={}),
                       dict(checked='2026-12-15T21:29Z'), dict(checked='2026-12-15T22:30Z'), dict(checked=None),
                       dict(missing_sessions=['2026-12-08']), dict(qqq_proxy_dates=['2026-12-15']),
                       dict(valid_until='2026-12-15T20:00Z'), dict(valid_until='2026-12-16')):
            with self.subTest(change=change):
                self.assertIsNone(tr.review(dict(s, fresh=dict(s['fresh'], **change)), NOW))
        for hour in ('21:00', '21:29', '21:30', '22:15'):
            self.assertIsNone(tr.review(s, dt.datetime.fromisoformat(f'2026-12-16T{hour}:00+00:00')))

    def test_status_first_and_retry_uses_latest_main(self):
        wf = (Path(__file__).resolve().parents[2] / '.github/workflows/qld-update.yml').read_text()
        self.assertLess(wf.index('ref: main'), wf.index('git push'))
        self.assertLess(wf.index('git push'), wf.index('scripts/transition_review.py'))
        self.assertIn('cmp qld/data/status.json qld/site/status.json', wf)
        self.assertIn('cancel-in-progress: false', wf)

    @patch.object(subprocess, 'run')
    @patch.object(subprocess, 'check_output')
    def test_saved_status_is_not_a_receipt(self, issues, create):
        s = status()
        s['title'], body = tr.review(s, NOW)
        args = s, body, 'owner/back-testing', 'abc1234', NOW
        issues.side_effect = subprocess.CalledProcessError(1, 'gh api')
        with self.assertRaises(subprocess.CalledProcessError):
            tr.publish(*args)
        create.assert_not_called()
        issues.side_effect, issues.return_value = None, ''
        create.side_effect = [subprocess.CalledProcessError(1, 'gh issue'), None]
        with self.assertRaises(subprocess.CalledProcessError):
            tr.publish(*args)
        tr.publish(*args)
        self.assertIn('--paginate', issues.call_args.args[0])
        self.assertIn('state=all', ' '.join(issues.call_args.args[0]))
        self.assertIn('/blob/abc1234/qld/data/status.json', create.call_args.kwargs['input'])
        for saved in (s['title'], 'renamed\n' + tr.marker(s, 'exit'),
                      '[QLD] 2026-12-15 다음 거래일 이탈: QLD 전량 매도 → SGOV'):
            issues.return_value = saved
            tr.publish(*args)
        self.assertEqual(create.call_count, 2)

    @patch.object(subprocess, 'run')
    @patch.object(subprocess, 'check_output')
    def test_stale_recheck_and_legacy_reentry(self, issues, create):
        s = status('reentry')
        s['title'], body = tr.review(s, NOW)
        args = s, body, 'owner/back-testing', 'abcd'
        with self.assertRaises(ValueError):
            tr.publish(*args, NOW + dt.timedelta(days=1))
        issues.assert_not_called()
        issues.return_value = '[QLD] 2026-12-15 다음 거래일 복귀: SGOV 전량 → QLD'
        tr.publish(*args, NOW)
        create.assert_not_called()
