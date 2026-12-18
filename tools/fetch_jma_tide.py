#!/usr/bin/env python3
"""気象庁「潮位表」テキストデータを取得し、PWAが読めるJSONに変換する。

使い方:
  python3 tools/fetch_jma_tide.py [年] [地点記号...]
  例: python3 tools/fetch_jma_tide.py 2026          # 全地点
      python3 tools/fetch_jma_tide.py 2026 AO FK    # 青森・深浦だけ

出力: data/jma/{年}/{地点記号}.json
出典: 気象庁 潮位表（公共データ利用規約第1.0版に基づき、出典を明記して利用）
テキスト形式: 1行 = 毎時潮位24件×3文字 + 年2桁月2桁日2桁 + 地点記号2文字
              + 満潮(時刻4+潮位3)×4 + 干潮(同)×4。9999/999は欠測。
              月・日・時・分はゼロ埋めではなく空白埋め（例: "26 1 1"、" 9 9"）。
"""
import json
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
URL_TEMPLATES = [
    "https://www.data.jma.go.jp/kaiyou/data/db/tide/suisan/txt/{year}/{code}.txt",
    "https://www.data.jma.go.jp/gmd/kaiyou/data/db/tide/suisan/txt/{year}/{code}.txt",
]


def parse_extremes(line, start):
    out = []
    for i in range(4):
        t = line[start + i * 7: start + i * 7 + 4]
        cm_raw = line[start + i * 7 + 4: start + i * 7 + 7]
        # 時刻は時・分それぞれ空白埋め（例: 9時09分は " 9 9"）
        if len(t) < 4 or t == "9999":
            continue
        hh_raw, mi_raw = t[:2].strip(), t[2:4].strip()
        if not (hh_raw.isdigit() and mi_raw.isdigit()):
            continue
        try:
            cm = int(cm_raw)
        except ValueError:
            continue
        if cm == 999:
            continue
        hh, mi = int(hh_raw), int(mi_raw)
        if hh > 23 or mi > 59:
            continue
        out.append({"time": f"{hh}:{mi:02d}", "cm": cm})
    out.sort(key=lambda e: [int(x) for x in e["time"].split(":")])
    return out


def parse_jma_text(text):
    days = {}
    for raw in text.splitlines():
        line = raw.rstrip()
        if len(line) < 80:
            continue
        hourly = []
        for h in range(24):
            try:
                hourly.append(int(line[h * 3: h * 3 + 3]))
            except ValueError:
                hourly.append(None)
        # 年月日は空白埋め（例: 2026年1月1日は "26 1 1"）。数値化してゼロ埋めし直す
        yy, mm, dd = line[72:74].strip(), line[74:76].strip(), line[76:78].strip()
        if not (yy.isdigit() and mm.isdigit() and dd.isdigit()):
            continue
        if not (1 <= int(mm) <= 12 and 1 <= int(dd) <= 31):
            continue
        date = f"{2000 + int(yy)}-{int(mm):02d}-{int(dd):02d}"
        days[date] = {
            "hourly": hourly,
            "highs": parse_extremes(line, 80),
            "lows": parse_extremes(line, 108),
        }
    return days


def fetch_station(year, code):
    last_err = None
    for tmpl in URL_TEMPLATES:
        url = tmpl.format(year=year, code=code)
        try:
            req = urllib.request.Request(
                url, headers={"User-Agent": "tsuri-shugyo-pwa tide fetcher"})
            with urllib.request.urlopen(req, timeout=30) as res:
                text = res.read().decode("utf-8", errors="replace")
            days = parse_jma_text(text)
            if days:
                return days, url
            last_err = f"解析できた日がありません: {url}"
        except Exception as e:  # noqa: BLE001
            last_err = f"{url}: {e}"
    raise RuntimeError(last_err)


def main():
    year = int(sys.argv[1]) if len(sys.argv) > 1 else 2026
    only = sys.argv[2:]
    stations = json.loads(
        (ROOT / "data" / "jma-stations.json").read_text(encoding="utf-8"))["stations"]
    codes = [s[0] for s in stations if not only or s[0] in only]
    out_dir = ROOT / "data" / "jma" / str(year)
    out_dir.mkdir(parents=True, exist_ok=True)
    ok, failed = 0, []
    for code in codes:
        try:
            days, url = fetch_station(year, code)
            payload = {
                "source": "気象庁 潮位表テキストデータを加工して作成",
                "code": code, "year": year, "days": days,
            }
            (out_dir / f"{code}.json").write_text(
                json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
                encoding="utf-8")
            ok += 1
            print(f"OK {code}: {len(days)}日分 ({url})")
        except Exception as e:  # noqa: BLE001
            failed.append(code)
            print(f"NG {code}: {e}", file=sys.stderr)
    print(f"完了: 成功{ok}件 / 失敗{len(failed)}件 {failed}")
    return 1 if failed and ok == 0 else 0


if __name__ == "__main__":
    sys.exit(main())
