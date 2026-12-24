"""Validate planning artifacts only; this does not test the application."""
import csv
import json
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent
rows = json.loads((ROOT / "backlog.json").read_text())
report = json.loads((ROOT / "validation.json").read_text())
markdown = (ROOT / "backlog.md").read_text()
ids = {row["id"] for row in rows}
assert len(rows) == len(ids) == 160
assert len({row["title"] for row in rows}) == 160
assert Counter(row["points"] for row in rows) == {100: 30, 150: 80, 200: 50}
assert sum(row["points"] for row in rows) == 25_000
retained = [row for row in rows if row["existing_github_issue"]]
assert len(retained) == 1 and retained[0]["existing_github_issue"] == 349
assert retained[0]["points"] == 200
assert sum(row["points"] for row in rows if not row["existing_github_issue"]) == 24_800

graph = {row["id"]: row["dependencies"] for row in rows}
visiting, visited = set(), set()


def visit(identifier):
    assert identifier not in visiting, f"Cycle at {identifier}"
    if identifier in visited:
        return
    visiting.add(identifier)
    for dependency in graph[identifier]:
        assert dependency in ids and dependency != identifier
        visit(dependency)
    visiting.remove(identifier)
    visited.add(identifier)


for row in rows:
    visit(row["id"])
    assert len(row["acceptance"]) >= 2
    assert row["purpose"] and row["validation"] and row["out_of_scope"]
    assert f"### {row['id']} — {row['title']}" in markdown
    for path in row["current_code"].split("; "):
        assert (ROOT.parents[2] / path).exists(), f"Missing starting point: {path}"

with (ROOT / "backlog.csv").open(newline="") as stream:
    exported = list(csv.DictReader(stream))
assert len(exported) == len(rows)
for row, export in zip(rows, exported):
    for key, value in row.items():
        expected = "; ".join(value) if isinstance(value, list) else "" if value is None else str(value)
        assert export[key] == expected, (row["id"], key)

assert report["total_reserved_points"] == 25_000
for phase in report["phases"]:
    subset = [row for row in rows if row["phase"] == phase["phase"]]
    assert len(subset) == phase["count"]
    assert sum(row["points"] for row in subset) == phase["points"]
    counts = Counter(row["points"] for row in subset)
    assert (counts[100], counts[150], counts[200]) == (phase["small"], phase["medium"], phase["high"])

print("Planning validation passed: 160 unique briefs, 25,000 points, 159 new candidates + #349.")
print("Checked dependency DAG, acceptance fields, source paths, phase totals, and CSV/JSON/Markdown agreement.")
print("Application tests and production-readiness checks were not run.")
