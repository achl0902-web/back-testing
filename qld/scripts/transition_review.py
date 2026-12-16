"""Translate a published v2 model transition into one review request, never an order."""
import datetime as dt
import os
from pathlib import Path
import json
import subprocess

import collect


def transition(s, now):
    """Check the producer's event, not a forecast, the last trade, or OUT alone."""
    f, action = s.get('fresh'), s.get('action')
    if not isinstance(f, dict) or not isinstance(action, dict) or s.get('strategy') != 'v2':
        return None
    day = collect.expected_session(now)
    try:
        checked = dt.datetime.fromisoformat(f['checked'].replace('Z', '+00:00'))
        expiry = dt.datetime.fromisoformat(f['valid_until'])
        if not collect.close_final(day) <= checked <= now < expiry:
            return None
    except (KeyError, TypeError, ValueError, AttributeError):
        return None
    # During the 30 min finalization window the old close is no longer actionable.
    series = f.get('series_last')
    if (s.get('stale') is not False or f.get('stale') is not False or f.get('ok') is not True
            or f.get('failure') or f.get('missing_sessions') or f.get('missing_series') or f.get('qqq_proxy_dates')
            or collect.expected_session(now + dt.timedelta(minutes=30)) != day
            or not isinstance(series, dict) or any(series.get(k) != day.isoformat() for k in collect.SERIES)
            or not day.isoformat() == s.get('date') == f.get('data_last') == f.get('expected_last')
            or s.get('macro_ok') is not True or s.get('infl_ok') is not True
            or not isinstance(s.get('reentryOK'), bool) or not isinstance(s.get('inflBlock'), bool)
            or not isinstance(s.get('inflNow'), dict) or s['inflNow'].get('on') is not s['inflBlock']):
        return None
    event = (s.get('regime'), s.get('next'), action.get('type'))
    if event == ('in', 'out', 'exit'):
        return 'exit'
    if event == ('out', 'in', 'reentry') and s['reentryOK'] and not s['inflBlock']:
        return 'reentry'
    return None


def marker(s, kind):
    return f"<!-- qld:v2:{s['date']}:{kind} -->"


def review(s, now):
    kind = transition(s, now)
    if not kind:
        return None
    focus = ('기존 보유분은 전량 보유·일부 매도·전량 매도를 비교합니다.' if kind == 'exit' else
             '기존 보유분과 신규 자금의 위험 노출을 늘릴지 검토합니다.')
    return (f"[QLD] {s['date']} v2 모의 {kind.upper()} · Stock Advisor 종합 재검토",
            f"**{s['regime'].upper()} → {s['next'].upper()}** (다음 거래일 종가 모의 전환). "
            f"{focus} 정기 적립과 단계별 추가매수는 각각 별도로 판단합니다.\n"
            "  기존 Stock Advisor 절차에서 전체 위험, 실제 가용 재원, 세금·비용, 시장과 장기 목적을 함께 확인하세요. "
            "M3는 국면 전환 예측이지 수익률 예측이 아닙니다. 이 이슈는 재검토 요청이며 자동 분석·주문이 아닙니다.")


def publish(s, body, repo, sha, now):
    """Run only after a successful status push. A saved signal is NOT a delivery receipt."""
    title = s['title']
    keys = {title}
    if s.get('action') and not s.get('stale'):
        notice = review(s, now)
        if not notice or title != notice[0] or notice[1] not in body:
            raise ValueError('전환 유효성 또는 게시 상태 불일치: 알림 보류')
        kind = s['action']['type']
        legacy = '이탈: QLD 전량 매도 → SGOV' if kind == 'exit' else '복귀: SGOV 전량 → QLD'
        keys.update((marker(s, kind), f"[QLD] {s['date']} 다음 거래일 {legacy}"))
        body += f"\n[발표 당시 상태](https://github.com/{repo}/blob/{sha}/qld/data/status.json)\n\n{marker(s, kind)}\n"
    # Include closed issues and renamed reports; a non-bot issue cannot suppress delivery.
    previous = subprocess.check_output([
        'gh', 'api', '--paginate', f'repos/{repo}/issues?state=all&per_page=100',
        '--jq', '.[] | select(.pull_request == null and .user.login == "github-actions[bot]") | (.title, .body)'
    ], text=True)
    if keys.isdisjoint(previous.splitlines()):
        subprocess.run(['gh', 'issue', 'create', '--title', title, '--body-file', '-', '--assignee', 'achl0902-web'],
                       input=body, text=True, check=True)


if __name__ == '__main__':
    status = json.loads(Path('qld/data/status.json').read_text())
    revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
    publish(status, Path('qld/alert.md').read_text(), os.environ['GITHUB_REPOSITORY'], revision,
            dt.datetime.now(dt.timezone.utc))
