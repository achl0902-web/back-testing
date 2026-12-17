#!/usr/bin/env python3
"""Read-only QLD fallback. No Actions, git writes, Pages deploy, issue, or order.

From a fresh back-testing checkout (Python 3.12, Node 20+):
  python3 -B tools/qld_manual.py                         # check tracked status
  python3 -B tools/qld_manual.py --replay                # full-grid offline check; needs pandas
  python3 -B tools/qld_manual.py --build --output ../run # public sources; +yfinance

Only the last form saves local files. Output must not exist. A local candidate is
not a production forecast, an alert, or a new observation in the public ledger.
"""
import argparse
import copy
import csv
import datetime as dt
import io
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'qld' / 'scripts'))
import collect
import transition_review


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def validate(s, log, now):
    """Refuse to present a stale or inconsistent result as current."""
    day = collect.expected_session(now)
    f, fc = s['fresh'], s['forecast']
    require(s['strategy'] == 'v2' and s['macro_ok'] is True and s['infl_ok'] is True
            and s['stale'] is False and f['ok'] is True and f['stale'] is False
            and not any(f[k] for k in ('failure', 'missing_series', 'missing_sessions', 'qqq_proxy_dates')),
            'incomplete strategy inputs')
    require(day.isoformat() == s['date'] == f['data_last'] == f['expected_last'] == fc['date']
            and collect.close_final(day) <= dt.datetime.fromisoformat(f['checked']) <= now
            < dt.datetime.fromisoformat(f['valid_until'])
            and all(f['series_last'][k] == s['date'] for k in collect.SERIES),
            'expired or incomplete session')
    require((s['action'] is None and s['regime'] == s['next'])
            or transition_review.transition(s, now), 'unconfirmed transition')
    row = log[-1]
    require((row['date'], row.get('rev', 0), row['issuedAt'], row['displayModel']) ==
            (fc['date'], fc['rev'], fc['issuedAt'], fc['model'])
            and fc['shadow']['operational']['ok'] is True and fc['model'] == fc['display']['model']
            and (fc['model'] != fc['shadow']['model'] or fc['items'] == fc['shadow']['items']),
            'unpaired forecast')
    result = {}
    for model, entry in ((fc.get('legacy', fc), row), (fc['shadow'], row['shadow'])):
        items = {x['k']: x for x in model['items']}
        require(model['model'] == entry['model'] and items.keys() == entry['items'].keys()
                and all(v['cdf'] == entry['items'][k]['cdf'] for k, v in items.items()),
                'forecast/ledger mismatch')
        result[model['model']] = items['regime']['cdf'][fc['ck'].index(20)]
    return result


def check_history(previous, refreshed):
    """A partial provider reply must not erase valid historical observations."""
    def valid(path):
        with path.open(newline='') as fh:
            dates = set()
            for row in csv.reader(fh):
                if len(row) < 2 or not row[0][:4].isdigit():
                    continue
                try:
                    if all(math.isfinite(float(value)) for value in row[1:]):
                        dates.add(row[0])
                except ValueError:
                    continue
            return dates

    for prior in sorted(previous.glob('*.csv')):
        current = refreshed / prior.name
        require(current.is_file(), 'missing series: ' + prior.name)
        if prior.read_bytes() != current.read_bytes():
            lost = valid(prior) - valid(current)
            require(not lost, f'{prior.name}: lost {len(lost)} observations')


def results(s):
    # Exclude only transport/collection metadata and wall-clock timing.
    out = copy.deepcopy(s)
    for k in ('fresh', 'built', 'sources', 'added_rows', 'title'):
        out.pop(k, None)
    out['forecast']['shadow'].pop('timing', None)
    return out


def main():
    p = argparse.ArgumentParser(description=__doc__)
    group = p.add_mutually_exclusive_group()
    group.add_argument('--replay', action='store_true')
    group.add_argument('--build', action='store_true')
    p.add_argument('--output', type=Path)
    args = p.parse_args()
    dest = args.output.resolve() if args.output else None
    if args.build != bool(dest) or (dest and (dest.exists() or dest.is_relative_to(ROOT))):
        p.error('--build requires --output pointing to a new directory outside the repository')
    sha = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
    subprocess.run(['git', 'diff', '--quiet', sha, '--', 'qld'], cwd=ROOT, check=True)
    with tempfile.TemporaryDirectory(dir=dest.parent if dest else None) as tmp:
        base = Path(tmp)
        arc = subprocess.check_output(['git', 'archive', sha, 'qld'], cwd=ROOT)
        with tarfile.open(fileobj=io.BytesIO(arc)) as archive:
            archive.extractall(base, filter='data')
        q = base / 'qld'
        status, log = q / 'data/status.json', q / 'data/forecast_log.json'
        source = json.loads(status.read_text())
        prior = log.read_bytes()
        # Public pull only. No FC_* overrides, Actions, GitHub, KIS, or FRED keys.
        env = dict(PATH=os.environ['PATH'], HOME=tmp, TMPDIR=tmp, GITHUB_SHA=sha,
                   PYTHONDONTWRITEBYTECODE='1', PYTHONUTF8='1')
        if args.build:  # Keep managed network/TLS routing, including lower-case variants.
            net = {'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
                   'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE'}
            env.update((k, v) for k, v in os.environ.items() if k.upper() in net)

        def run(*cmd):
            subprocess.run(cmd, cwd=base, check=True, env=env, stdout=subprocess.DEVNULL, timeout=1800)

        if args.replay:
            # base.json alone predates recent closes. Offline freshness is never evidence.
            shutil.copyfile(q / 'research/data/ndx_ms.json', q / 'data/base.json')
            run(sys.executable, '-B', 'qld/scripts/build.py', '--offline')
            require(log.read_bytes() == prior and results(json.loads(status.read_text())) == results(source),
                    'replay differs from the published forecast or ledger')
        if args.build:
            run(sys.executable, '-B', 'qld/scripts/fetch_macro.py')
            check_history(ROOT / 'qld/data/macro', q / 'data/macro')
            run(sys.executable, '-B', 'qld/scripts/build.py')
        if args.build or args.replay:
            require(status.read_bytes() == (q / 'site/status.json').read_bytes(), 'page mismatch')
        run('node', '-e', 'require("./qld/src/fledger.js").readLedger("qld/data/forecast_log.json")')
        s = json.loads(status.read_text()) if args.build else source
        ledger, before = json.loads(log.read_text()), json.loads(prior)
        require(ledger[:len(before)] == before, 'history changed')
        cdf = validate(s, ledger, dt.datetime.now(dt.timezone.utc))
        record = dict(source_sha=sha, mode='build' if args.build else 'replay' if args.replay else 'check',
                      published=False, date=s['date'], checked=s['fresh']['checked'],
                      valid_until=s['fresh']['valid_until'], regime=s['regime'], next=s['next'],
                      action=s['action'], display=s['forecast']['model'], transition_cdf_20=cdf,
                      ledger_rows=len(ledger), added_local_rows=len(ledger) - len(before))
        if dest:
            require(sha == subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip(),
                    'checkout changed during the run')
            # fetch_macro intentionally retains old data when remote series fail.
            lines = (q / 'data/macro/_fetch_log.txt').read_text().splitlines()
            fetched = set()
            for line in lines:
                if ': ok ' not in line:
                    continue
                kind, _, name = line.partition(':')[0].partition(' ')
                if kind == 'FRED':
                    fetched.add(name)
                elif kind == 'YAHOO':
                    fetched.add('Y_' + name.split()[0])
            record['macro_last'] = s['fresh']['macro_last']
            record['macro_not_refetched'] = sorted(set(record['macro_last']) - fetched)
            dest.mkdir(mode=0o700)
            (q / 'site').rename(dest / 'site')
            for path in (log, q / 'data/forecast_calib.json'):
                path.rename(dest / path.name)
            (dest / 'verified.json').write_text(json.dumps(record, indent=2))
        print(json.dumps(record, ensure_ascii=False))


if __name__ == '__main__':
    main()
