"""Build the chapter-5 scenario projection (SIM_FUTURE) from the GCAT archive and the orbit snapshots.

Inputs are data/raw/gcat-currentcat.tsv.gz, data/ORBIT3D.js and data/ORBIT_LAYERS.js; the derived
files data/ORBIT_HISTORY.js and data/ORBIT_BIRTH_YEARS.js are cross-checked when present but never
used to build the output.  No network access.
"""

import csv
import gzip
import json
import re
from collections import Counter, defaultdict

from orbit_data import DATA, RAW, output

FIRST_YEAR = 2015          # first year of the observation segment
BASE_YEAR = 2026           # last observed year / anchor of every series
LAST_YEAR = 2056           # last projected year
KINDS = ("D", "C", "R", "P")
ACTIVE = "In Earth orbit"
ENDED = {"Reentered Earth atmosphere", "Deorbited into Earth atmosphere"}
YEAR = re.compile(r"^(\d{4})(?=\s|\?|$)")
LAYER_BOUNDS = (100, 400, 600, 900, 2000, 21000, 40000)
BREAKUP_MIN = 30           # fragments from one parent in one year = one fragmentation event
BEIDOU_SHELL = (21000, 25000)
NAMES = ("leo-debris", "layer-L1", "layer-L2", "layer-L3", "layer-L4", "layer-L5", "layer-L6",
         "station-conj-20km", "station-conj-50km", "beidou-meo-count", "leo-payloads", "l2-payloads")
PAYLOAD_NAMES = ("leo-payloads", "l2-payloads")

# 5.3 baseline table (plan section 5.3).  The script asserts every value instead of trusting it.
BASE_LAYERS = (240, 1255, 6198, 2290, 197, 126)
BASE_LEO = 9983
BASE_CONJ_20 = 1
BASE_CONJ_50 = 3
BASE_PAYLOAD_LEO = 16167
BASE_PAYLOAD_L2 = 12129
PAYLOAD_L2_SHARE = BASE_PAYLOAD_L2 / BASE_PAYLOAD_LEO
PAYLOAD_LAUNCH_START = 2020   # the ramp-up regime that defines the trend launch rate
PAYLOAD_LAUNCH_END = 2026


def field_year(value):
    match = YEAR.match(value)
    return int(match.group(1)) if match else None


def catalogue():
    """Load GCAT with the 67,799-record scope used by 三维与年度方法.md."""
    with gzip.open(RAW / "gcat-currentcat.tsv.gz", "rt", encoding="utf-8-sig", newline="") as handle:
        header = handle.readline().rstrip("\r\n").removeprefix("#").split("\t")
        release = handle.readline().strip().removeprefix("# Updated ").strip()
        rows = [{key: (value or "").strip() for key, value in row.items() if key is not None}
                for row in csv.DictReader(handle, fieldnames=header, delimiter="\t")]
    records = []
    for row in rows:
        kind = row["Type"][:1]
        if kind not in KINDS or not row["JCAT"].startswith("S") or not row["Satcat"].isdigit():
            continue
        if row["DeepCat"] != "-" or row["ExpandedStatus"] not in ({ACTIVE} | ENDED):
            continue
        start = field_year(row["SDate"])
        end = field_year(row["DDate"])
        if start is None:
            continue
        if row["ExpandedStatus"] in ENDED and (end is None or end < start):
            continue
        if row["ExpandedStatus"] == ACTIVE and row["DDate"] != "-":
            continue
        records.append({"norad": int(row["Satcat"]), "kind": kind, "parent": row["Parent"],
                        "start": start, "end": end, "peri": row["Perigee"],
                        "apo": row["Apogee"], "op": row["OpOrbit"]})
    return release, records


def load(name):
    text = (DATA / f"{name}.js").read_text(encoding="utf-8")
    return json.loads(text.removeprefix(f"window.{name} = ").strip().removesuffix(";"))


def optional(name):
    return load(name) if (DATA / f"{name}.js").exists() else None


def layer_of(perigee):
    for index in range(6):
        if LAYER_BOUNDS[index] <= perigee < LAYER_BOUNDS[index + 1]:
            return index + 1
    return None


def orbit_class(record):
    """LEO / HIGH / None for a GCAT record, on the perigee criterion with OpOrbit as the label check.

    Perigee is present for every object still in orbit; reentered objects keep neither Perigee nor
    OpOrbit (the field is "-"), so they stay UNKNOWN instead of being silently counted as LEO.
    """
    try:
        return "LEO" if float(record["peri"]) < 2000 else "HIGH"
    except ValueError:
        pass
    op = record["op"]
    if op.startswith(("LEO", "LLEO")):
        return "LEO"
    if op.startswith(("MEO", "HEO", "GEO", "GTO", "VHEO", "HCO", "CLO", "DSO")):
        return "HIGH"
    return None


def payload_flows(records):
    """Year-end P stock, its LEO share, and the three altitude buckets, on the 67,799 scope."""
    payload = [record for record in records if record["kind"] == "P"]
    added = Counter(record["start"] for record in payload)
    removed = Counter(record["end"] for record in payload if record["end"] is not None)
    stock, share, buckets = {}, {}, {}
    for year in range(FIRST_YEAR, BASE_YEAR + 1):
        live = [record for record in payload
                if record["start"] <= year and (record["end"] is None or record["end"] > year)]
        classes = Counter(orbit_class(record) for record in live)
        known = classes["LEO"] + classes["HIGH"]
        stock[year] = len(live)
        share[year] = classes["LEO"] / known
        buckets[year] = (classes["LEO"], classes["HIGH"], classes[None])
    return payload, added, removed, stock, share, buckets


def debris_rows(snapshot3d, layers):
    rows = [row for group in snapshot3d["groups"] for row in group["rows"]]
    rows += [row for group in layers["groups"] if group["kind"] == "DEB" for row in group["rows"]]
    return rows


def snapshot_layers(debris, snapshot3d, layers):
    """DEB counts per layer, the LEO total and the BeiDou MEO shell, all on the perigee criterion."""
    per_layer = Counter()
    for row in debris:
        index = layer_of(row[13])
        assert index is not None, row
        per_layer[index] += 1
    counts = tuple(per_layer[index] for index in range(1, 7))
    leo = sum(counts[:4])
    meo = sum(1 for row in debris if BEIDOU_SHELL[0] <= row[13] < BEIDOU_SHELL[1])
    every = [row for group in snapshot3d["groups"] for row in group["rows"]]
    every += [row for group in layers["groups"] for row in group["rows"]]
    all_shell = sum(1 for row in every if BEIDOU_SHELL[0] <= row[13] < BEIDOU_SHELL[1])
    return counts, leo, meo, all_shell


def flows(records):
    added, removed = Counter(), Counter()
    for record in records:
        if record["kind"] == "D":
            added[record["start"]] += 1
            if record["end"] is not None:
                removed[record["end"]] += 1
    stock, running = {}, 0
    for year in range(1957, LAST_YEAR + 1):
        running += added[year] - removed[year]
        stock[year] = running
    return added, removed, stock


def breakups(records):
    """Fragmentation events = clusters of D debris sharing a parent and a separation year."""
    clusters = Counter()
    for record in records:
        if record["kind"] == "D":
            clusters[(record["parent"], record["start"])] += 1
    events, fragments = defaultdict(int), defaultdict(int)
    for (_, year), size in clusters.items():
        if size >= BREAKUP_MIN:
            events[year] += 1
            fragments[year] += size
    return events, fragments


def split_int(total, weights):
    """Round a weighted split so that the parts sum to the total exactly."""
    raw = [weight * total for weight in weights]
    parts = [int(value) for value in raw]
    order = sorted(range(len(raw)), key=lambda index: -(raw[index] - parts[index]))
    for index in order[:total - sum(parts)]:
        parts[index] += 1
    return parts


def main():
    release, records = catalogue()
    assert len(records) == 67799, len(records)
    snapshot3d, layers = load("ORBIT3D"), load("ORBIT_LAYERS")
    debris = debris_rows(snapshot3d, layers)

    counts, leo, meo, all_shell = snapshot_layers(debris, snapshot3d, layers)
    assert counts == BASE_LAYERS, counts
    assert leo == BASE_LEO, leo
    assert len(debris) == 10306, len(debris)

    added, removed, stock = flows(records)
    # Separation year of every object still in orbit: the same rule prepare_orbit_history.py uses.
    births = {record["norad"]: record["start"] for record in records
              if record["kind"] in ("D", "C") and record["end"] is None}
    # The two derived files are only cross-checked, never used as inputs, so the script still runs
    # from GCAT + ORBIT3D + ORBIT_LAYERS alone.
    history = optional("ORBIT_HISTORY")
    if history is not None:
        history_rows = {row[0]: row for row in history["years"]}
        for year in range(1957, BASE_YEAR + 1):
            assert stock[year] == history_rows[year][1], (year, stock[year], history_rows[year][1])
    shipped = optional("ORBIT_BIRTH_YEARS")
    if shipped is not None:
        shipped_births = {int(key): value for key, value in shipped.items()}
        gp_births = {row[0]: births[row[0]] for row in debris if row[0] in births}
        assert shipped_births == gp_births, (len(shipped_births), len(gp_births))

    events, fragments = breakups(records)
    span = BASE_YEAR - FIRST_YEAR + 1
    window = range(FIRST_YEAR, BASE_YEAR + 1)
    breakup_rate = round(sum(events[year] for year in window) / span, 3)
    fragments_per_breakup = round(sum(fragments[year] for year in window)
                                  / sum(events[year] for year in window), 1)
    breakup_add = breakup_rate * fragments_per_breakup
    launch_add = round((sum(added[year] for year in window)
                        - sum(fragments[year] for year in window)) / span, 1)
    payload_rate = sum(1 for record in records
                       if record["kind"] == "P" and FIRST_YEAR <= record["start"] <= BASE_YEAR) / span

    # Share of the 2015-2026 additions that went above LEO, from the separation years of surviving debris.
    high = Counter()
    for row in debris:
        year = births.get(row[0], FIRST_YEAR)
        if FIRST_YEAR <= year <= BASE_YEAR:
            high[layer_of(row[13])] += 1
    share5, share6 = high[5] / sum(added[year] for year in window), high[6] / sum(added[year] for year in window)

    # Removal rate = reentries / stock at risk.  DDate = "-" records are right-censored and simply never
    # enter the numerator; they are not treated as "reentered 0".  The denominator is rescaled from the
    # GCAT all-altitude stock to the set-A LEO stock so the same removal count is applied to the LEO series.
    removal = sum(removed[year] for year in range(FIRST_YEAR + 1, BASE_YEAR + 1))
    exposure = sum(stock[year] for year in range(FIRST_YEAR, BASE_YEAR))
    decay = round(removal / exposure * stock[BASE_YEAR] / leo, 4)

    # ---- payload line (v2.3) -------------------------------------------------
    # Set A payload counts come from the same snapshot as the debris layers, plus the single ISS row
    # that prepare_orbit_layers.py keeps out of ORBIT_LAYERS.  Both 5.3 anchors are asserted here.
    payload_rows = [row for group in layers["groups"] if group["kind"] == "PAY"
                    for row in group["rows"]]
    station_row = snapshot3d["station"]
    assert 400 <= station_row[13] < 600, station_row
    assert sum(1 for row in payload_rows if row[13] < 2000) + 1 == BASE_PAYLOAD_LEO
    assert sum(1 for row in payload_rows if 400 <= row[13] < 600) + 1 == BASE_PAYLOAD_L2

    _, pay_added, pay_removed, pay_stock, pay_share, pay_buckets = payload_flows(records)
    # Coverage of set A against GCAT at 2026, the payload analogue of the debris line's 0.9468:
    # 16,167 / (20,048 x 0.9044) = 0.8917.  Constant, because GCAT has no yearly GP coverage.
    pay_coverage = BASE_PAYLOAD_LEO / (pay_stock[BASE_YEAR] * pay_share[BASE_YEAR])
    pay_history = {year: round(pay_stock[year] * pay_share[year] * pay_coverage)
                   for year in range(FIRST_YEAR, BASE_YEAR)}
    pay_history[BASE_YEAR] = BASE_PAYLOAD_LEO
    # LEO launches per year = P separations x that year's LEO share.  A per-object flag would
    # undercount the early years, because reentered records keep neither Perigee nor OpOrbit.
    pay_add_leo = {year: pay_added[year] * pay_share[year] for year in range(FIRST_YEAR, BASE_YEAR + 1)}
    pay_removal = sum(pay_removed[year] for year in range(FIRST_YEAR + 1, BASE_YEAR + 1))
    pay_exposure = sum(pay_stock[year] for year in range(FIRST_YEAR, BASE_YEAR))
    pay_decay = round(pay_removal / pay_exposure * pay_stock[BASE_YEAR] / BASE_PAYLOAD_LEO, 4)
    pay_launch = round(sum(pay_add_leo[year] for year in range(PAYLOAD_LAUNCH_START, PAYLOAD_LAUNCH_END + 1))
                       / (PAYLOAD_LAUNCH_END - PAYLOAD_LAUNCH_START + 1), 1)

    weights = [count / leo for count in counts[:4]]
    launch_term = {"freeze": None, "trend": launch_add, "expand": 2 * launch_add}
    breakup_term = {"freeze": 0.0, "trend": breakup_rate, "expand": breakup_rate}
    per_breakup = {key: fragments_per_breakup for key in ("freeze", "trend", "expand")}
    decay_term = {key: decay for key in ("freeze", "trend", "expand")}

    # Observation segment 2015-2026: leo-debris = GCAT D stock rescaled to the set-A LEO count at 2026.
    scale = leo / stock[BASE_YEAR]
    observed = {year: round(scale * stock[year]) for year in window}
    observed[BASE_YEAR] = leo
    # L5/L6 decay is negligible: reconstruct their history from the separation years of survivors.
    high_history = {5: {year: 0 for year in window}, 6: {year: 0 for year in window}}
    for row in debris:
        index = layer_of(row[13])
        if index in (5, 6):
            year = max(FIRST_YEAR, min(BASE_YEAR, births.get(row[0], FIRST_YEAR)))
            for target in range(year, BASE_YEAR + 1):
                high_history[index][target] += 1
    assert high_history[5][BASE_YEAR] == counts[4] and high_history[6][BASE_YEAR] == counts[5]

    series = {name: {key: {} for key in ("freeze", "trend", "expand")} for name in NAMES}
    for year in window:
        parts = split_int(observed[year], weights)
        series["leo-debris"]["freeze"][year] = observed[year]
        for index, value in enumerate(parts, start=1):
            series[f"layer-L{index}"]["freeze"][year] = value
        series["layer-L5"]["freeze"][year] = high_history[5][year]
        series["layer-L6"]["freeze"][year] = high_history[6][year]
        series["station-conj-20km"]["freeze"][year] = round(BASE_CONJ_20 * parts[0] / BASE_LAYERS[0], 2)
        series["station-conj-50km"]["freeze"][year] = round(BASE_CONJ_50 * parts[0] / BASE_LAYERS[0], 2)
        series["beidou-meo-count"]["freeze"][year] = 0
        series["leo-payloads"]["freeze"][year] = pay_history[year]
        series["l2-payloads"]["freeze"][year] = round(pay_history[year] * PAYLOAD_L2_SHARE)
    for key in ("trend", "expand"):
        for name in NAMES:
            for year in window:
                series[name][key][year] = series[name]["freeze"][year]

    # Projection 2027-2056.
    for key in ("freeze", "trend", "expand"):
        total, layer5, layer6 = float(leo), float(counts[4]), float(counts[5])
        launches = pay_launch * (2 if key == "expand" else 1)
        payload_total = float(BASE_PAYLOAD_LEO)
        launch = launch_add if launch_term[key] is None else launch_term[key]
        addition = breakup_term[key] * per_breakup[key]
        for year in range(BASE_YEAR + 1, LAST_YEAR + 1):
            total = total + launch + addition * (1 - share5 - share6) - decay_term[key] * total
            layer5 += share5 * addition
            layer6 += share6 * addition
            payload_total = payload_total + launches - pay_decay * payload_total
            assert total >= 0 and payload_total >= 0
            rounded = round(total)
            parts = split_int(rounded, weights)
            series["leo-debris"][key][year] = rounded
            for index, value in enumerate(parts, start=1):
                series[f"layer-L{index}"][key][year] = value
            series["layer-L5"][key][year] = round(layer5)
            series["layer-L6"][key][year] = round(layer6)
            series["station-conj-20km"][key][year] = round(BASE_CONJ_20 * parts[0] / BASE_LAYERS[0], 2)
            series["station-conj-50km"][key][year] = round(BASE_CONJ_50 * parts[0] / BASE_LAYERS[0], 2)
            series["beidou-meo-count"][key][year] = 0
            leo_payload = round(payload_total)
            series["leo-payloads"][key][year] = leo_payload
            series["l2-payloads"][key][year] = round(leo_payload * PAYLOAD_L2_SHARE)

    years = list(range(FIRST_YEAR, LAST_YEAR + 1))
    method = (f"按 GCAT 2015–2026 的分离与再入记录做质量平衡外推：碎片年注入约 {breakup_add + launch_add:.0f} 枚"
              f"（碎裂 {breakup_rate:.2f} 次/年 × {fragments_per_breakup:.0f} 枚 + 发射 {launch_add:.0f} 枚），"
              f"年再入率 {decay * 100:.2f}%。载荷按 LEO 年入轨约 {pay_launch:,.0f} 枚、再入率 {pay_decay * 100:.2f}% 递推，"
              f"2026 锚定集合 A（LEO {BASE_PAYLOAD_LEO:,}、400–600 km {BASE_PAYLOAD_L2:,}），"
              f"400–600 km 载荷份额固定 {PAYLOAD_L2_SHARE:.4f}；六层构成固定 2026 年比例，"
              f"交会次数与 L1 碎片数成正比。观测段按 LEO 占比近似（载荷逐年、碎片 2026 值），"
              f"2027 年起为情景推演，属质量平衡外推，非拟合模型。")
    assert len(method) <= 280, len(method)
    assert "预测" not in method and "预报" not in method
    model = {
        "version": "2.0.0",
        "generatedAt": "2026-12-09T00:00:00Z",
        "baseSnapshot": snapshot3d["snapshot"],
        "years": years,
        "scenarios": [
            {"key": "freeze", "label": "不新增碎裂"},
            {"key": "trend", "label": "维持现状"},
            {"key": "expand", "label": "星座继续扩张"},
        ],
        "parameters": {
            "launchPerYear": launch_term,
            "breakupPerYear": breakup_term,
            "fragmentsPerBreakup": per_breakup,
            "decayRate": decay_term,
        },
        "series": {name: {key: [series[name][key][year] for year in years]
                          for key in ("freeze", "trend", "expand")} for name in NAMES},
        "method": method,
    }
    output("SIM_FUTURE", model)

    # ---- self checks -------------------------------------------------------
    print(f"GCAT release {release}; records {len(records):,}; D stock 2026 {stock[BASE_YEAR]:,}")
    print(f"snapshot DEB {len(debris):,}; layers {counts}; LEO {leo:,}")
    print(f"BeiDou 21,000-25,000 km, perigee criterion: DEB {meo}; all catalogued objects {all_shell}")
    print(f"additions: breakup {breakup_rate:.3f}/yr x {fragments_per_breakup:.1f} = {breakup_add:.1f}/yr; "
          f"launch {launch_add:.1f}/yr; payload launches {payload_rate:.0f}/yr")
    print(f"removals: {removal:,} over exposure {exposure:,} -> decay {decay:.4f}/yr; "
          f"reentries 2016-2026 {removal}")
    print(f"layer shares L1-L4 {['%.4f' % value for value in weights]}; L5 {share5:.4f}; L6 {share6:.4f}")
    print(f"method {len(method)} chars")
    assert len(years) == 42 and years[0] == FIRST_YEAR and years[-1] == LAST_YEAR
    for name in NAMES:
        for key in ("freeze", "trend", "expand"):
            values = model["series"][name][key]
            assert len(values) == 42, (name, key, len(values))
            assert all(value is not None and value >= 0 for value in values), (name, key)
    for key in ("freeze", "trend", "expand"):
        for index in range(42):
            layer_sum = sum(model["series"][f"layer-L{number}"][key][index] for number in range(1, 5))
            assert layer_sum == model["series"]["leo-debris"][key][index], (key, index, layer_sum)
    assert model["series"]["leo-debris"]["trend"][11] == BASE_LEO
    assert [model["series"][f"layer-L{index}"]["trend"][11] for index in range(1, 7)] == list(BASE_LAYERS)
    assert model["series"]["station-conj-20km"]["trend"][11] == BASE_CONJ_20
    assert model["series"]["station-conj-50km"]["trend"][11] == BASE_CONJ_50
    for year in range(FIRST_YEAR, BASE_YEAR + 1):
        index = year - FIRST_YEAR
        expected = round(scale * stock[year]) if year < BASE_YEAR else BASE_LEO
        assert model["series"]["leo-debris"]["freeze"][index] == expected
        assert model["series"]["leo-debris"]["trend"][index] == expected

    # ---- payload checks ------------------------------------------------------
    assert model["series"]["leo-payloads"]["trend"][11] == BASE_PAYLOAD_LEO
    assert model["series"]["l2-payloads"]["trend"][11] == BASE_PAYLOAD_L2
    for name in PAYLOAD_NAMES:
        assert model["series"][name]["freeze"] == model["series"][name]["trend"], name
        for key in ("freeze", "trend", "expand"):
            for index in range(42):
                assert model["series"]["l2-payloads"][key][index] == round(
                    model["series"]["leo-payloads"][key][index] * PAYLOAD_L2_SHARE), (key, index)
    diffs = []
    for year in range(FIRST_YEAR, BASE_YEAR):
        index = year - FIRST_YEAR
        expected = round(pay_stock[year] * pay_share[year] * pay_coverage)
        assert model["series"]["leo-payloads"]["trend"][index] == expected, (year, index)
        diffs.append(abs(expected - pay_stock[year] * pay_share[year] * pay_coverage))
    print(f"payload anchors: leo {BASE_PAYLOAD_LEO:,} l2 {BASE_PAYLOAD_L2:,}; "
          f"history max |round diff| {max(diffs):.2f} over 2015-2025")
    print(f"payload flows: P stock 2026 {pay_stock[BASE_YEAR]:,}; LEO share "
          f"{pay_share[FIRST_YEAR] * 100:.2f}% -> {pay_share[BASE_YEAR] * 100:.2f}%; coverage {pay_coverage:.4f}")
    print(f"payload removals: {pay_removal:,} over exposure {pay_exposure:,} -> decay {pay_decay:.4f}/yr; "
          f"LEO launches mean {sum(pay_add_leo[year] for year in window) / span:.1f}/yr; "
          f"trend {pay_launch:.1f}/yr ({PAYLOAD_LAUNCH_START}-{PAYLOAD_LAUNCH_END})")
    print("year  P stock   LEO  high  unknown  LEO/known  unknown-as-LEO")
    for year in window:
        low, high, unknown = pay_buckets[year]
        print(f"{year}  {pay_stock[year]:>7,}  {low:>4,}  {high:>4,}  {unknown:>6,}  "
              f"{pay_share[year] * 100:>8.2f}%  {(low + unknown) / pay_stock[year] * 100:>12.2f}%")
    for key in ("freeze", "trend", "expand"):
        print(f"payload {key:<7} 2026 leo {model['series']['leo-payloads'][key][11]:>6,} "
              f"l2 {model['series']['l2-payloads'][key][11]:>6,} "
              f"| 2056 leo {model['series']['leo-payloads'][key][-1]:>6,} "
              f"l2 {model['series']['l2-payloads'][key][-1]:>6,} "
              f"L2total {model['series']['layer-L2'][key][-1] + model['series']['l2-payloads'][key][-1]:>6,}")
    print(f"L2 total (debris + payload) 2026 {BASE_LAYERS[1] + BASE_PAYLOAD_L2:,}; 2056 "
          + "  ".join(f"{key} {model['series']['layer-L2'][key][-1] + model['series']['l2-payloads'][key][-1]:,}"
                      for key in ("freeze", "trend", "expand")))

    for key in ("freeze", "trend", "expand"):
        print(f"{key:<7} " + "  ".join(
            f"{year}: LEO {model['series']['leo-debris'][key][year - FIRST_YEAR]:>6} "
            f"<20km {model['series']['station-conj-20km'][key][year - FIRST_YEAR]:>5.2f} "
            f"<50km {model['series']['station-conj-50km'][key][year - FIRST_YEAR]:>5.2f}"
            for year in (BASE_YEAR, 2036, LAST_YEAR)))
    print("layer-L1/L3/L6 2056:", {key: (model["series"]["layer-L1"][key][-1],
                                         model["series"]["layer-L3"][key][-1],
                                         model["series"]["layer-L6"][key][-1]) for key in
                                   ("freeze", "trend", "expand")})

    # Hindcast: same recursion driven by the observed 2016-2026 additions, started at the observed
    # 2015 value.  It shows how much of the observed shape a constant-rate reservoir can reproduce.
    hindcast, value = {FIRST_YEAR: observed[FIRST_YEAR]}, float(observed[FIRST_YEAR])
    for year in range(FIRST_YEAR + 1, BASE_YEAR + 1):
        value += (added[year] - fragments[year] * (share5 + share6)) - decay * value
        hindcast[year] = round(value)
    errors = [hindcast[year] - observed[year] for year in window]
    mse = sum(error ** 2 for error in errors) / len(errors)
    mean = sum(observed.values()) / len(observed)
    sst = sum((observed[year] - mean) ** 2 for year in window)
    print(f"hindcast 2016-2026: RMSE {mse ** 0.5:.0f}, max |error| {max(abs(e) for e in errors):.0f}, "
          f"R2 {1 - mse * len(errors) / sst:.2f}")
    print("year  observed  hindcast   diff")
    for year in window:
        print(f"{year}  {observed[year]:>8}  {hindcast[year]:>8}  {hindcast[year] - observed[year]:>5}")
    for rate in (0.0120, 0.0272, 0.0473, 0.0819):
        ends = []
        for key in ("freeze", "trend", "expand"):
            launch = launch_add if launch_term[key] is None else launch_term[key]
            value = float(leo)
            for _ in range(LAST_YEAR - BASE_YEAR):
                value += launch + breakup_term[key] * per_breakup[key] * (1 - share5 - share6) - rate * value
            ends.append(round(value))
        print(f"sensitivity decay {rate * 100:.2f}%/yr -> 2056 freeze/trend/expand {ends}")
    # The chosen rate should also be the one that hindcasts best, otherwise the fit is not the fit.
    scores = []
    for rate in (0.0120, 0.0272, 0.0350, 0.0423, 0.0473, 0.0540, 0.0819):
        value, total = float(observed[FIRST_YEAR]), 0.0
        for year in range(FIRST_YEAR + 1, BASE_YEAR + 1):
            value += (added[year] - fragments[year] * (share5 + share6)) - rate * value
            total += (value - observed[year]) ** 2
        scores.append(f"{rate * 100:.2f}%:{round((total / 11) ** 0.5)}")
    print("hindcast RMSE by decay rate: " + "  ".join(scores))

    # ---- payload hindcast and launch candidates ------------------------------
    pay_hind, value = {FIRST_YEAR: pay_history[FIRST_YEAR]}, float(pay_history[FIRST_YEAR])
    for year in range(FIRST_YEAR + 1, BASE_YEAR + 1):
        value += pay_add_leo[year] - pay_decay * value
        pay_hind[year] = round(value)
    pay_errors = [pay_hind[year] - pay_history[year] for year in window]
    pay_mse = sum(error ** 2 for error in pay_errors) / len(pay_errors)
    pay_mean = sum(pay_history.values()) / len(pay_history)
    pay_sst = sum((pay_history[year] - pay_mean) ** 2 for year in window)
    print(f"payload hindcast 2016-2026 (actual LEO launches): RMSE {pay_mse ** 0.5:.0f}, "
          f"max |error| {max(abs(e) for e in pay_errors):.0f}, "
          f"R2 {1 - pay_mse * len(pay_errors) / pay_sst:.2f}")
    print("year  observed  hindcast   diff")
    for year in window:
        print(f"{year}  {pay_history[year]:>8,}  {pay_hind[year]:>8,}  "
              f"{pay_hind[year] - pay_history[year]:>6,}")
    candidates = [
        ("12yr mean all-P", sum(pay_added[year] for year in window) / span),
        ("2026 all-P", float(pay_added[BASE_YEAR])),
        ("12yr mean LEO", sum(pay_add_leo[year] for year in window) / span),
        ("2020-26 mean LEO", sum(pay_add_leo[year] for year in range(2020, 2027)) / 7),
        ("2022-26 mean LEO", sum(pay_add_leo[year] for year in range(2022, 2027)) / 5),
        ("2024-26 mean LEO", sum(pay_add_leo[year] for year in range(2024, 2027)) / 3),
        ("2026 LEO", pay_add_leo[BASE_YEAR]),
    ]
    print("payload launch candidates: name L  hindcast-RMSE(2015)  max|err|  end-diff  RMSE(2020)  2056-trend")
    for name, rate in candidates:
        value, errs = float(pay_history[FIRST_YEAR]), []
        for year in range(FIRST_YEAR + 1, BASE_YEAR + 1):
            value += rate - pay_decay * value
            errs.append(value - pay_history[year])
        end = value
        value, recent = float(pay_history[2020]), []
        for year in range(2021, BASE_YEAR + 1):
            value += rate - pay_decay * value
            recent.append(value - pay_history[year])
        value = float(BASE_PAYLOAD_LEO)
        for _ in range(LAST_YEAR - BASE_YEAR):
            value += rate - pay_decay * value
        print(f"{name:<16} {rate:>7.1f}  {(sum(e * e for e in errs) / len(errs)) ** 0.5:>17.0f}  "
              f"{max(abs(e) for e in errs):>8.0f}  {end - pay_history[BASE_YEAR]:>8.0f}  "
              f"{(sum(e * e for e in recent) / len(recent)) ** 0.5:>9.0f}  {round(value):>10,}")
    for rate in (0.0511, 0.0611, 0.0711):
        value = float(BASE_PAYLOAD_LEO)
        for _ in range(LAST_YEAR - BASE_YEAR):
            value += pay_launch - rate * value
        print(f"payload sensitivity decay {rate * 100:.2f}%/yr -> 2056 leo {round(value):,} "
              f"l2 {round(value * PAYLOAD_L2_SHARE):,}")
    print("checks passed")


if __name__ == "__main__":
    main()
