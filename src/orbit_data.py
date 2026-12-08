"""Paths, classification and event definitions shared by the archive builders."""

import csv
import json
from datetime import date
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data"
RAW = DATA / "raw"
SNAPSHOT = date(2026, 12, 5)

# Match the launch designator and catalogue name together.
EVENTS = [
    ("fy", "风云一号 C", "2007-01-11", [("1999-025", "FENGYUN 1C DEB")], ["gp-fengyun.csv"]),
    ("collision", "铱星 33 / 宇宙 2251", "2009-02-10",
     [("1997-051", "IRIDIUM 33 DEB"), ("1993-036", "COSMOS 2251 DEB")], ["gp-iridium.csv", "gp-cosmos.csv"]),
    ("noaa16", "NOAA 16", "2015-11-25", [("2000-055", "NOAA 16 DEB")], ["gp-noaa16.csv"]),
    ("noaa17", "NOAA 17", "2021-03-10", [("2002-032", "NOAA 17 DEB")], ["gp-noaa17.csv"]),
    ("cosmos", "宇宙 1408", "2021-11-15", [("1982-092", "COSMOS 1408 DEB")], ["gp-cosmos1408.csv"]),
    ("cz22", "长征六号甲 · 2022", "2022-11-12", [("2022-151", "CZ-6A DEB")], ["gp-cz22.csv"]),
    ("cz24", "长征六号甲 · 2024", "2024-08-06", [("2024-140", "CZ-6A DEB")], ["gp-cz24.csv"]),
    ("is33", "Intelsat 33e", "2024-10-19", [("2016-053", "INTELSAT 33E DEB")], ["gp-is33.csv"]),
]


def read_csv(path):
    with path.open(encoding="utf-8-sig", newline="") as handle:
        return list(csv.DictReader(handle))


def output(name, data):
    encoded = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    (DATA / f"{name}.js").write_text(f"window.{name} = {encoded};\n", encoding="utf-8")


def object_signature(row):
    return row["OBJECT_ID"][:8], row["OBJECT_NAME"]


def status(row):
    if row["DECAY_DATE"]:
        return "decayed"
    if row["ORBIT_CENTER"] == "EA" and row["ORBIT_TYPE"] == "ORB":
        return "orbit"
    return "other"


def near_earth_fields(row):
    try:
        peri, apo, inc = [float(row[key]) for key in ("PERIGEE", "APOGEE", "INCLINATION")]
    except (ValueError, TypeError):
        return None
    if 0 < peri <= apo and 0 <= inc <= 180 and row["DATA_STATUS_CODE"] == "":
        return [peri, apo, inc]
    return None
