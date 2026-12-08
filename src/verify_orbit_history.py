"""Check the annual series against independent SQLite counts from the GCAT snapshot."""

import csv
import gzip
import sqlite3

from orbit_data import DATA, RAW


def year_token(field):
    value = field.strip()
    return value[:4] if value[4:5] in ("", " ", "?") else ""


def main():
    with gzip.open(RAW / "gcat-currentcat.tsv.gz", "rt", encoding="utf-8-sig", newline="") as file:
        delimit = csv.DictReader((line for line in file if not line.startswith("# ")), delimiter="\t")
        source = [(int(row["Satcat"]), row["Type"].strip()[:1], year_token(row["SDate"]), year_token(row["DDate"]),
                   row["ExpandedStatus"].strip(), row["DeepCat"].strip(), row["Owner"].strip(), row["Name"].strip())
                  for row in delimit if row["#JCAT"].startswith("S") and row["Satcat"].strip().isdigit()]
    with (DATA / "orbit-history.csv").open(encoding="utf-8-sig", newline="") as file:
        expected = list(csv.reader(file))[1:]

    with sqlite3.connect(":memory:") as db:
        db.execute("CREATE TABLE objects (id INTEGER PRIMARY KEY, kind, start, finish, result, deep, owner, name)")
        db.executemany("INSERT INTO objects VALUES (?,?,?,?,?,?,?,?)", source)
        db.execute("""CREATE VIEW eligible AS
            SELECT kind, owner, name, CAST(start AS INTEGER) AS first_year,
              CASE WHEN result = 'In Earth orbit' THEN 9999 ELSE CAST(finish AS INTEGER) END AS end_year
            FROM objects
            WHERE kind IN ('D','C','R','P') AND deep = '-' AND start BETWEEN '1957' AND '2026'
              AND start GLOB '[0-9][0-9][0-9][0-9]'
              AND ((result = 'In Earth orbit' AND finish = '-')
                OR (result IN ('Reentered Earth atmosphere','Deorbited into Earth atmosphere')
                    AND finish >= start AND finish GLOB '[0-9][0-9][0-9][0-9]'))
        """)
        count = db.execute("SELECT count(*) FROM eligible").fetchone()[0]
        assert count == 67799, count
        assert len(expected) == 70
        for row in expected:
            year, *counts = map(int, row)
            observed = []
            for kind in ("D", "C", "R", "P"):
                totals = db.execute("""SELECT sum(first_year<=:year AND end_year>:year), sum(first_year=:year),
                                                sum(end_year=:year) FROM eligible WHERE kind=:kind""",
                                    {"year": year, "kind": kind}).fetchone()
                observed.extend(totals)
            starlink = db.execute("""SELECT count(*) FROM eligible WHERE kind='P' AND owner='SPXS'
                                     AND name LIKE 'starlink%' AND first_year=?""", (year,)).fetchone()[0]
            observed.append(starlink)
            assert observed == counts, (year, observed, counts)
    print("70 years of stocks, flows and Starlink separation counts verified against 67,799 eligible objects.")


if __name__ == "__main__":
    main()
