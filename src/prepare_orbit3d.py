"""Match the local CelesTrak GP snapshots to the verified SATCAT breakup cohorts."""

import json
import math
from datetime import datetime

from orbit_data import DATA, RAW, SNAPSHOT, near_earth_fields, read_csv, status
from orbit_data import EVENTS, object_signature

FIELDS = (
    "NORAD_CAT_ID", "OBJECT_NAME", "OBJECT_ID", "EPOCH", "MEAN_MOTION",
    "ECCENTRICITY", "INCLINATION", "RA_OF_ASC_NODE", "ARG_OF_PERICENTER",
    "MEAN_ANOMALY", "BSTAR", "MEAN_MOTION_DOT", "MEAN_MOTION_DDOT",
)


def pack(gp, catalogue_row):
    assert gp["EPHEMERIS_TYPE"] == "0", gp["NORAD_CAT_ID"]
    datetime.fromisoformat(gp["EPOCH"])
    parameters = [float(gp[key]) for key in FIELDS[4:]]
    assert all(map(math.isfinite, parameters))
    assert parameters[0] > 0 and 0 <= parameters[1] < 1
    perigee, apogee, _ = near_earth_fields(catalogue_row)
    return [int(gp["NORAD_CAT_ID"]), gp["OBJECT_NAME"], gp["OBJECT_ID"],
            gp["EPOCH"], *parameters, perigee, apogee]


def main():
    catalogue = {r["NORAD_CAT_ID"]: r for r in read_csv(RAW / "satcat.csv")}
    groups = []
    for key, label, started, signatures, files in EVENTS:
        signatures = set(signatures)
        matches = {}
        for path in files:
            for gp in read_csv(RAW / path):
                number = gp["NORAD_CAT_ID"]
                record = catalogue.get(number)
                if (record and record["OBJECT_TYPE"] == "DEB"
                        and object_signature(record) in signatures
                        and object_signature(gp) == object_signature(record)
                        and status(record) == "orbit" and near_earth_fields(record)):
                    if number not in matches or matches[number]["EPOCH"] < gp["EPOCH"]:
                        matches[number] = gp
        rows = [pack(matches[number], catalogue[number]) for number in sorted(matches, key=int)]
        groups.append({"key": key, "label": label, "date": started, "rows": rows})

    ids = [row[0] for group in groups for row in group["rows"]]
    assert len(ids) == len(set(ids))
    station = next(r for r in read_csv(RAW / "station.csv") if r["NORAD_CAT_ID"] == "25544")
    payload = {
        "snapshot": SNAPSHOT.isoformat(),
        "baseTime": "2026-12-07T06:00:00Z",
        "fields": FIELDS,
        "groups": groups,
        "station": pack(station, catalogue["25544"]),
    }
    encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    (DATA / "ORBIT3D.js").write_text("window.ORBIT3D = " + encoded + ";\n", encoding="utf-8")
    print(f"{len(ids):,} matched debris objects across {len(groups)} cohorts, plus ISS.")


if __name__ == "__main__":
    main()
