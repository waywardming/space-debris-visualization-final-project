"""Compare the browser model with Python SGP4 from the original OMM snapshots."""

import argparse
import json
import math
import os
import subprocess
from datetime import datetime, timezone
from pathlib import Path

from sgp4 import omm
from sgp4.api import Satrec

from orbit_data import DATA, RAW, read_csv
from orbit_data import EVENTS
from prepare_orbit_layers import FEEDS

CHECK_MODEL = r"""
const fs = require("node:fs");
const model = require(process.env.ORBIT_VALIDATION_MODEL);
const read = (name) => JSON.parse(fs.readFileSync(`data/${name}.js`, "utf8").trim().slice(`window.${name} = `.length, -1));
const data = read("ORBIT3D");
const groups = process.env.ORBIT_VALIDATION_LAYERS ? read("ORBIT_LAYERS").groups : data.groups;
const rows = groups.flatMap(group => group.rows);
if (!process.env.ORBIT_VALIDATION_LAYERS) rows.push(data.station);
const reference = Date.parse(data.baseTime);
const actual = [];
for (const row of rows) {
  const object = model.initialize(row, data.fields, {});
  for (const hours of [-3, 0, 3]) {
    const timestamp = reference + hours * model.HOUR;
    if (Math.abs(timestamp - object.epoch) > 48 * model.HOUR) continue;
    const result = model.stateAt(object, timestamp);
    actual.push([object.id, object.epochLabel, row.slice(4, data.fields.length), timestamp,
      result && Object.values(result.position), result && Object.values(result.velocity)]);
  }
}
process.stdout.write(JSON.stringify(actual));
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", help="orbit3d-model.js bundled for Node.js as CommonJS")
    parser.add_argument("--layers", action="store_true", help="verify the optional catalogue layers")
    options = parser.parse_args()
    module_path = Path(options.model).resolve(strict=True)
    env = dict(os.environ, ORBIT_VALIDATION_MODEL=str(module_path))
    if options.layers:
        env["ORBIT_VALIDATION_LAYERS"] = "1"
    result = subprocess.run(["node", "-e", CHECK_MODEL], cwd=DATA.parent, env=env,
                            text=True, encoding="utf-8", capture_output=True, check=True)
    files = FEEDS if options.layers else (*{file for event in EVENTS for file in event[-1]}, "station.csv")
    keys = ("MEAN_MOTION", "ECCENTRICITY", "INCLINATION", "RA_OF_ASC_NODE", "ARG_OF_PERICENTER",
            "MEAN_ANOMALY", "BSTAR", "MEAN_MOTION_DOT", "MEAN_MOTION_DDOT")
    source = {(int(row["NORAD_CAT_ID"]), row["EPOCH"], tuple(float(row[field]) for field in keys)): row
              for file in files for row in read_csv(RAW / file)}

    satellites = {}
    checked = 0
    position_diff = velocity_diff = 0.0
    for number, epoch_label, parameters, timestamp, position, velocity in json.loads(result.stdout):
        key = (number, epoch_label, tuple(parameters))
        if key not in satellites:
            sat = Satrec()
            omm.initialize(sat, source[key])
            satellites[key] = sat, datetime.fromisoformat(epoch_label).replace(tzinfo=timezone.utc)
        sat, epoch = satellites[key]
        time = datetime.fromtimestamp(timestamp / 1000, timezone.utc)
        error, expected_position, expected_velocity = sat.sgp4_tsince((time - epoch).total_seconds() / 60)
        assert (error != 0) == (position is None), (number, time, error)
        if not error:
            position_diff = max(position_diff, math.dist(position, expected_position))
            velocity_diff = max(velocity_diff, math.dist(velocity, expected_velocity))
            checked += 1

    print(f"{checked:,} TEME states across {len(satellites):,} objects")
    print(f"Maximum position difference: {position_diff * 1000:.6f} m")
    print(f"Maximum velocity difference: {velocity_diff * 1000:.9f} m/s")
    assert checked > 9000
    assert position_diff < 0.00001 and velocity_diff < 0.0000001


if __name__ == "__main__":
    main()
