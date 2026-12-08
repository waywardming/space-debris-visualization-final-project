"""Reconstruct annual stock and flows of separately orbiting GCAT objects."""

import csv
import gzip
import json
import re
from collections import Counter

from orbit_data import DATA, RAW, output
from orbit_data import EVENTS

FIRST_YEAR = 1957
LAST_YEAR = 2026
KINDS = ("D", "C", "R", "P")
ACTIVE = "In Earth orbit"
ENDED = {"Reentered Earth atmosphere", "Deorbited into Earth atmosphere"}
YEAR = re.compile(r"^(\d{4})(?=\s|\?|$)")


def field_year(value):
    match = YEAR.match(value)
    return int(match[1]) if match else None


def archive():
    with gzip.open(RAW / "gcat-currentcat.tsv.gz", "rt", encoding="utf-8-sig", newline="") as handle:
        header = handle.readline().rstrip("\r\n").removeprefix("#").split("\t")
        release = handle.readline().strip().removeprefix("# Updated ").strip()
        rows = [{key: value.strip() for key, value in row.items()}
                for row in csv.DictReader(handle, fieldnames=header, delimiter="\t")]
    return release, rows


def intervals(rows):
    seen = set()
    exclusions = Counter()
    for record in rows:
        kind = record["Type"][:1]
        if kind not in KINDS or not record["JCAT"].startswith("S") or not record["Satcat"].isdigit():
            continue
        number = int(record["Satcat"])
        assert number not in seen
        seen.add(number)
        outcome = record["ExpandedStatus"]
        if record["DeepCat"] != "-" or outcome not in ({ACTIVE} | ENDED):
            exclusions["scope"] += 1
            continue
        start = field_year(record["SDate"])
        end = field_year(record["DDate"])
        if (
            start is None or not FIRST_YEAR <= start <= LAST_YEAR
            or (outcome in ENDED and (end is None or end < start))
            or (outcome == ACTIVE and record["DDate"] != "-")
        ):
            exclusions["dates"] += 1
            continue
        yield (number, kind, start, end)
    print("Additional exclusions", dict(exclusions))


def main():
    release, source = archive()
    records = list(intervals(source))
    added = Counter((start, kind) for _, kind, start, _ in records)
    removed = Counter((end, kind) for _, kind, _, end in records if end is not None)
    starlink_ids = {
        int(row["Satcat"]) for row in source
        if row["JCAT"].startswith("S") and row["Satcat"].isdigit()
        and row["Owner"] == "SPXS" and row["Name"].casefold().startswith("starlink")
    }
    starlink_added = Counter(start for number, kind, start, _ in records
                            if kind == "P" and number in starlink_ids)
    stocks = Counter()
    data = []
    for year in range(FIRST_YEAR, LAST_YEAR + 1):
        row = [year]
        for kind in KINDS:
            inflow, outflow = added[year, kind], removed[year, kind]
            stocks[kind] += inflow - outflow
            assert stocks[kind] >= 0
            row.extend([stocks[kind], inflow, outflow])
        row.append(starlink_added[year])
        data.append(row)

    with (DATA / "orbit-history.csv").open("w", encoding="utf-8-sig", newline="") as handle:
        header = ["year", *(f"{kind}_{key}" for kind in KINDS for key in ("in_orbit", "separated", "reentered")),
                  "P_starlink_separated"]
        writer = csv.writer(handle)
        writer.writerow(header)
        writer.writerows(data)
    output("ORBIT_HISTORY", {
        "sourceRecords": len(source),
        "coveredRecords": len(records),
        "updated": release,
        "lastCut": "2026-12-08",
        "years": data,
        "events": [{"id": key, "label": label, "date": when} for key, label, when, _, _ in EVENTS],
    })
    def orbit_groups(name):
        snapshot = (DATA / f"{name}.js").read_text(encoding="utf-8")
        return json.loads(snapshot.removeprefix(f"window.{name} = ").strip().removesuffix(";"))["groups"]

    debris_groups = orbit_groups("ORBIT3D") + [group for group in orbit_groups("ORBIT_LAYERS") if group["kind"] == "DEB"]
    orbit_ids = {row[0] for group in debris_groups for row in group["rows"]}
    births = {n: start for n, kind, start, end in records if n in orbit_ids and kind in ("D", "C") and end is None}
    output("ORBIT_BIRTH_YEARS", births)
    print(f"{len(births):,} GP debris with GCAT separation years.")
    for year in (1957, 2000, 2006, 2007, 2009, 2020, 2021, 2024, 2025, 2026):
        print(data[year - FIRST_YEAR])


if __name__ == "__main__":
    main()
