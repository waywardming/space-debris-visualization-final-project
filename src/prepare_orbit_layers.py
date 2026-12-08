"""Build optional 3D layers from three saved CelesTrak GP/OMM feeds."""

import json
from collections import Counter

from orbit_data import DATA, RAW, near_earth_fields, output, read_csv, status
from prepare_orbit3d import pack

FEEDS = ("gp-name-deb.csv", "gp-gpz-plus.csv", "gp-active.csv")
LAYERS = (
    ("extra-debris", "其他编目碎片", "DEB"),
    ("rocket", "火箭体", "R/B"),
    ("payload", "在轨载荷", "PAY"),
)


def main():
    orbit_data = (DATA / "ORBIT3D.js").read_text(encoding="utf-8")
    events = json.loads(orbit_data.removeprefix("window.ORBIT3D = ").strip().removesuffix(";"))
    core_ids = {r[0] for g in events["groups"] for r in g["rows"]} | {events["station"][0]}
    catalogue = {int(r["NORAD_CAT_ID"]): r for r in read_csv(RAW / "satcat.csv")}
    merged = {}
    for feed in FEEDS:
        for row in read_csv(RAW / feed):
            number = int(row["NORAD_CAT_ID"])
            item = catalogue.get(number)
            if (
                number not in core_ids and item and status(item) == "orbit"
                and near_earth_fields(item) and row["OBJECT_ID"] == item["OBJECT_ID"]
                and row["EPHEMERIS_TYPE"] == "0"
                and (number not in merged or merged[number]["EPOCH"] < row["EPOCH"])
            ):
                merged[number] = row

    groups = []
    for key, label, kind in LAYERS:
        rows = [pack(merged[n], catalogue[n]) for n in sorted(merged) if catalogue[n]["OBJECT_TYPE"] == kind]
        groups.append({"key": key, "label": label, "kind": kind, "rows": rows})
    ids = [row[0] for group in groups for row in group["rows"]]
    assert not core_ids & set(ids) and len(ids) == len(set(ids))
    output("ORBIT_LAYERS", {"feeds": FEEDS, "groups": groups})
    print(Counter({group["key"]: len(group["rows"]) for group in groups}))


if __name__ == "__main__":
    main()
