"""Build data/ORBIT_ACTORS.js from the station / active-GP snapshots.

Rows use exactly the same 15-value layout as data/ORBIT3D.js and
data/ORBIT_LAYERS.js: 13 OMM fields + perigee + apogee (km).

The perigee / apogee values follow the formula used for the figures in the
design document: Keplerian semi-major axis from the GP mean motion plus
eccentricity, with the WGS-84 equatorial radius.  Keeping the same formula
is what reproduces the document's 382.0 / 392.9 km for Tianhe and
412.5 / 422.4 km for the ISS.  (The older prepare_orbit3d.py / 
prepare_orbit_layers.py builders read the integer PERIGEE / APOGEE columns
from satcat.csv instead; the two sources differ by at most one kilometre.)
"""

import json
import math

from orbit_data import DATA, RAW, SNAPSHOT, read_csv

MU = 398600.4418          # km^3 / s^2, WGS-84
EARTH_RADIUS = 6378.137   # km, WGS-84 equatorial radius

FIELDS = (
    "NORAD_CAT_ID", "OBJECT_NAME", "OBJECT_ID", "EPOCH", "MEAN_MOTION",
    "ECCENTRICITY", "INCLINATION", "RA_OF_ASC_NODE", "ARG_OF_PERICENTER",
    "MEAN_ANOMALY", "BSTAR", "MEAN_MOTION_DOT", "MEAN_MOTION_DDOT",
)

STATION_IDS = (48274, 53239, 54216)   # Tianhe / Wentian / Mengtian
ISS_ID = 25544
BEIDOU_MEO_MEAN_MOTION = 1.5          # rev/day; MEO is ~1.862, IGSO/GEO ~1.0027
BEIDOU_GEO_INCLINATION = 10.0         # degrees; GEO is 0.5-4.9, IGSO 54.5-60.5


def heights(gp):
    """Perigee / apogee in km from GP mean motion and eccentricity."""
    mean_motion = float(gp["MEAN_MOTION"])
    eccentricity = float(gp["ECCENTRICITY"])
    if not (mean_motion > 0 and 0 <= eccentricity < 1):
        raise ValueError(f"bad GP elements for {gp['NORAD_CAT_ID']}")
    radians_per_second = mean_motion * 2 * math.pi / 86400
    semi_major = (MU / radians_per_second ** 2) ** (1 / 3)
    peri = semi_major * (1 - eccentricity) - EARTH_RADIUS
    apo = semi_major * (1 + eccentricity) - EARTH_RADIUS
    if not (0 < peri <= apo):
        raise ValueError(f"bad heights for {gp['NORAD_CAT_ID']}: {peri} / {apo}")
    return round(peri, 1), round(apo, 1)


def pack(gp):
    assert gp["EPHEMERIS_TYPE"] == "0", gp["NORAD_CAT_ID"]
    parameters = [float(gp[key]) for key in FIELDS[4:]]
    assert all(map(math.isfinite, parameters))
    assert parameters[0] > 0 and 0 <= parameters[1] < 1
    peri, apo = heights(gp)
    return [int(gp["NORAD_CAT_ID"]), gp["OBJECT_NAME"], gp["OBJECT_ID"],
            gp["EPOCH"], *parameters, peri, apo]


def beidou_group(gp):
    """Classify a BeiDou satellite from its mean motion and inclination."""
    if float(gp["MEAN_MOTION"]) > BEIDOU_MEO_MEAN_MOTION:
        return "beidou-meo"
    if float(gp["INCLINATION"]) < BEIDOU_GEO_INCLINATION:
        return "beidou-geo"
    return "beidou-igso"


def main():
    orbit3d = json.loads(
        (DATA / "ORBIT3D.js").read_text(encoding="utf-8")
        .removeprefix("window.ORBIT3D = ").strip().removesuffix(";")
    )
    assert tuple(orbit3d["fields"]) == FIELDS, orbit3d["fields"]

    station_feed = {int(row["NORAD_CAT_ID"]): row for row in read_csv(RAW / "station.csv")}
    for number in STATION_IDS + (ISS_ID,):
        assert number in station_feed, number

    station_rows = [pack(station_feed[number]) for number in STATION_IDS]
    iss_rows = [pack(station_feed[ISS_ID])]

    beidou_rows = [
        row for row in read_csv(RAW / "gp-active.csv")
        if "BEIDOU" in row["OBJECT_NAME"].upper()
    ]
    assert len(beidou_rows) == 39, len(beidou_rows)

    buckets = {"beidou-meo": [], "beidou-igso": [], "beidou-geo": []}
    for row in beidou_rows:
        buckets[beidou_group(row)].append(pack(row))
    for rows in buckets.values():
        rows.sort(key=lambda row: row[0])
    assert [len(buckets[key]) for key in ("beidou-meo", "beidou-igso", "beidou-geo")] == [28, 5, 6]
    assert all(48274 not in {row[0] for row in rows} for rows in buckets.values())

    payload = {
        "snapshot": SNAPSHOT.isoformat(),
        "fields": list(FIELDS),
        "station": {
            "key": "css",
            "label": "中国空间站",
            "kind": "STATION",
            "rows": station_rows,
        },
        "iss": {
            "key": "iss",
            "label": "国际空间站",
            "kind": "STATION",
            "rows": iss_rows,
        },
        "beidou": {
            "groups": [
                {"key": "beidou-meo", "label": "北斗 MEO", "kind": "PAY", "rows": buckets["beidou-meo"]},
                {"key": "beidou-igso", "label": "北斗 IGSO", "kind": "PAY", "rows": buckets["beidou-igso"]},
                {"key": "beidou-geo", "label": "北斗 GEO", "kind": "PAY", "rows": buckets["beidou-geo"]},
            ]
        },
    }

    header = """/*
 * 主角数据：中国空间站（天宫）、国际空间站、北斗 active 子集。
 *
 * 行 = 15 个值，与 data/ORBIT3D.js / data/ORBIT_LAYERS.js 完全一致：
 *   NORAD_CAT_ID, OBJECT_NAME, OBJECT_ID, EPOCH,
 *   MEAN_MOTION, ECCENTRICITY, INCLINATION, RA_OF_ASC_NODE,
 *   ARG_OF_PERICENTER, MEAN_ANOMALY, BSTAR, MEAN_MOTION_DOT,
 *   MEAN_MOTION_DDOT, PERIGEE_KM, APOGEE_KM
 * row[13] / row[14] 是近地点 / 远地点，单位 km。
 *
 * 天宫：48274 天和 / 53239 问天 / 54216 梦天三行是三舱共用的根数，
 * 建模与计数时按 1 个组合体点处理（rows 保留 3 行以便追溯）。
 * 66515 SZ-21 MODULE（2025-246C）是神舟-21任务单独编目的舱段/模块，
 * 轨道 253×270 km，与 382–393 km 的组合体不共位，故不并入本站点。
 *
 * 北斗：gp-active.csv 中 name 含 BEIDOU 的 39 颗 active 卫星。
 * 分组不硬编码名单，按根数判定：
 *   MEAN_MOTION > 1.5 rev/day                         -> MEO（28 颗，约 1.862 rev/day）
 *   MEAN_MOTION <= 1.5 且 INCLINATION < 10°           -> GEO（6 颗，约 1.0027 rev/day）
 *   MEAN_MOTION <= 1.5 且 INCLINATION >= 10°          -> IGSO（5 颗，约 1.0025 rev/day）
 * 数据文件里另外 15 颗非 active 北斗仍由 data/ORBIT_LAYERS.js 承载（54 = 39 + 15）。
 *
 * peri / apo 用 GP 平均运动 + 偏心率按 Kepler 公式计算：
 *   n = MEAN_MOTION * 2π / 86400
 *   a = (398600.4418 / n²)^(1/3)
 *   peri = a(1-e) - 6378.137, apo = a(1+e) - 6378.137
 * 这与方案 6.1 的 382.0 / 392.9 km 基准一致。
 */
"""
    text = header + "window.ORBIT_ACTORS = " + json.dumps(
        payload, ensure_ascii=False, indent=2
    ) + ";\n"
    (DATA / "ORBIT_ACTORS.js").write_text(text, encoding="utf-8")

    print(f"station rows: {len(station_rows)} (modelled as 1 point)")
    print(f"iss rows: {len(iss_rows)}")
    print("beidou rows: " + ", ".join(f"{key}={len(buckets[key])}" for key in buckets))


if __name__ == "__main__":
    main()
