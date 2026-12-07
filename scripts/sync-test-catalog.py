#!/usr/bin/env python3
"""Import the Test_Cases worksheet from an .xlsx tracker into the CSV catalog.

Uses only Python's standard library. It does not modify the workbook.
"""
from __future__ import annotations

import csv
import posixpath
import sys
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

NS = {
    "m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
}
FIELDS = [
    ("Test Case ID", "Test Case ID"),
    ("Test Objective", "Scenario / Test Objective"),
    ("Test Design", "Test Design"),
    ("Test Level", "Test Level"),
    ("Automation Status", "Automation Status"),
    ("Automation Key", "Automation Key"),
    ("Automation Script / Collection", "Automation Script / Collection"),
]


def column_name(cell_ref: str) -> str:
    return "".join(char for char in cell_ref if char.isalpha())


def load_rows(workbook_path: Path) -> list[dict[str, str]]:
    with zipfile.ZipFile(workbook_path) as archive:
        workbook = ET.fromstring(archive.read("xl/workbook.xml"))
        relationships = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
        rel_map = {item.attrib["Id"]: item.attrib["Target"] for item in relationships}
        sheet = next(
            (item for item in workbook.findall(".//m:sheet", NS)
             if item.attrib.get("name") == "Test_Cases"),
            None,
        )
        if sheet is None:
            raise ValueError("Workbook is missing the required 'Test_Cases' sheet")

        target = rel_map[sheet.attrib[f"{{{NS['r']}}}id"]].lstrip("/")
        sheet_path = target if target.startswith("xl/") else posixpath.normpath(posixpath.join("xl", target))
        worksheet = ET.fromstring(archive.read(sheet_path))

        shared_strings: list[str] = []
        if "xl/sharedStrings.xml" in archive.namelist():
            shared_xml = ET.fromstring(archive.read("xl/sharedStrings.xml"))
            shared_strings = [
                "".join(node.text or "" for node in item.findall(".//m:t", NS))
                for item in shared_xml.findall("m:si", NS)
            ]

        rows: list[dict[str, str]] = []
        for row in worksheet.findall(".//m:sheetData/m:row", NS):
            cells: dict[str, str] = {}
            for cell in row.findall("m:c", NS):
                value_node = cell.find("m:v", NS)
                value = value_node.text if value_node is not None else ""
                if cell.attrib.get("t") == "s" and value:
                    value = shared_strings[int(value)]
                elif cell.attrib.get("t") == "inlineStr":
                    value = "".join(node.text or "" for node in cell.findall(".//m:t", NS))
                cells[column_name(cell.attrib.get("r", ""))] = value
            rows.append(cells)

    header_index = next(
        (index for index, row in enumerate(rows)
         if row.get("A", "").strip() == "Test Case ID"),
        None,
    )
    if header_index is None:
        raise ValueError("Could not find 'Test Case ID' header in Test_Cases")

    source_columns: dict[str, str] = {}
    header = rows[header_index]
    for index in range(1, 27):
        col = ""
        number = index
        while number:
            number, remainder = divmod(number - 1, 26)
            col = chr(65 + remainder) + col
        label = header.get(col, "").strip()
        if not label:
            break
        source_columns[label] = col

    missing = [source for _, source in FIELDS if source not in source_columns]
    if missing:
        raise ValueError("Missing columns in Test_Cases: " + ", ".join(missing))

    output = []
    for row in rows[header_index + 1:]:
        if not row.get("A", "").strip():
            continue
        output.append({target: row.get(source_columns[source], "") for target, source in FIELDS})
    if not output:
        raise ValueError("No test cases found below Test_Cases header")
    return output


def main() -> int:
    if len(sys.argv) != 2:
        print("Usage: python scripts/sync-test-catalog.py <tracker.xlsx>", file=sys.stderr)
        return 2

    workbook = Path(sys.argv[1]).expanduser().resolve()
    if not workbook.is_file():
        print(f"Workbook not found: {workbook}", file=sys.stderr)
        return 2

    try:
        cases = load_rows(workbook)
    except (OSError, KeyError, ValueError, zipfile.BadZipFile, ET.ParseError) as error:
        print(f"Import failed: {error}", file=sys.stderr)
        return 1

    destination = Path(__file__).resolve().parents[1] / "tests" / "catalog" / "test-cases.csv"
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=[target for target, _ in FIELDS])
        writer.writeheader()
        writer.writerows(cases)

    print(f"Imported {len(cases)} cases into tests/catalog/test-cases.csv")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
