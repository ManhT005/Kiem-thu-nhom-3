#!/usr/bin/env python3
"""Safely import the Test_Cases worksheet into the test catalog.

This is an Excel-to-CSV specification importer. It never imports execution
results and preserves catalog-only v2 columns when the workbook is legacy.
It uses only Python's standard library.
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import os
import posixpath
import shutil
import sys
import tempfile
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DESTINATION = ROOT / "tests" / "catalog" / "test-cases.csv"
BACKUP_DIR = ROOT / "test-results" / "catalog" / "backups"
NS = {
    "m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
}
CATALOG_HEADERS = [
    "Test Case ID", "Test Objective", "Test Design", "Test Level", "Automation Status", "Automation Key",
    "Automation Script / Collection", "Requirement ID", "Feature", "Priority", "Preconditions", "Test Data (JSON)",
    "Steps (JSON)", "Expected Result (JSON)", "Execution Mode", "Automation Spec (JSON)", "Active", "Tags",
]
SOURCE_ALIASES = {
    "Test Case ID": ("Test Case ID",),
    "Test Objective": ("Test Objective", "Scenario / Test Objective"),
    "Test Design": ("Test Design",),
    "Test Level": ("Test Level",),
    "Automation Status": ("Automation Status",),
    "Automation Key": ("Automation Key",),
    "Automation Script / Collection": ("Automation Script / Collection",),
    "Requirement ID": ("Requirement ID",),
    "Feature": ("Feature",),
    "Priority": ("Priority",),
    "Preconditions": ("Preconditions",),
    "Test Data (JSON)": ("Test Data (JSON)",),
    "Steps (JSON)": ("Steps (JSON)",),
    "Expected Result (JSON)": ("Expected Result (JSON)",),
    "Execution Mode": ("Execution Mode",),
    "Automation Spec (JSON)": ("Automation Spec (JSON)",),
    "Active": ("Active",),
    "Tags": ("Tags",),
}
LEGACY_REQUIRED = ["Test Case ID", "Test Objective", "Test Design", "Test Level", "Automation Status", "Automation Key", "Automation Script / Collection"]


def column_name(cell_ref: str) -> str:
    return "".join(char for char in cell_ref if char.isalpha())


def column_index(name: str) -> int:
    value = 0
    for char in name:
        value = value * 26 + ord(char.upper()) - 64
    return value - 1


def load_rows(workbook_path: Path) -> tuple[list[dict[str, str]], set[str]]:
    with zipfile.ZipFile(workbook_path) as archive:
        names = set(archive.namelist())
        workbook = ET.fromstring(archive.read("xl/workbook.xml"))
        relationships = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
        rel_map = {item.attrib["Id"]: item.attrib["Target"] for item in relationships}
        sheet = next((item for item in workbook.findall(".//m:sheet", NS) if item.attrib.get("name") == "Test_Cases"), None)
        if sheet is None:
            raise ValueError("Workbook is missing the required 'Test_Cases' sheet")
        rel_id = sheet.attrib.get(f"{{{NS['r']}}}id")
        if rel_id not in rel_map:
            raise ValueError("Test_Cases sheet relationship is missing")
        target = rel_map[rel_id].replace("\\", "/")
        if target.startswith("/"):
            sheet_path = target.lstrip("/")
        else:
            sheet_path = posixpath.normpath(posixpath.join("xl", target))
        if sheet_path.startswith("../") or sheet_path not in names:
            raise ValueError("Test_Cases worksheet path is invalid")
        worksheet = ET.fromstring(archive.read(sheet_path))
        shared_strings: list[str] = []
        if "xl/sharedStrings.xml" in names:
            shared_xml = ET.fromstring(archive.read("xl/sharedStrings.xml"))
            shared_strings = ["".join(node.text or "" for node in item.findall(".//m:t", NS)) for item in shared_xml.findall("m:si", NS)]
        rows: list[dict[str, str]] = []
        for row in worksheet.findall(".//m:sheetData/m:row", NS):
            cells: dict[str, str] = {}
            for cell in row.findall("m:c", NS):
                ref = cell.attrib.get("r", "")
                col = column_name(ref)
                if not col:
                    raise ValueError(f"Worksheet contains invalid cell reference: {ref}")
                value_node = cell.find("m:v", NS)
                value = value_node.text if value_node is not None else ""
                if cell.attrib.get("t") == "s" and value:
                    try:
                        value = shared_strings[int(value)]
                    except (IndexError, ValueError) as error:
                        raise ValueError(f"Invalid shared-string reference at {ref}") from error
                elif cell.attrib.get("t") == "inlineStr":
                    value = "".join(node.text or "" for node in cell.findall(".//m:t", NS))
                cells[col] = value or ""
            rows.append(cells)

    header_index = next((index for index, row in enumerate(rows) if any(value.strip() == "Test Case ID" for value in row.values())), None)
    if header_index is None:
        raise ValueError("Could not find 'Test Case ID' header in Test_Cases")
    header_row = rows[header_index]
    max_column = max((column_index(col) for col in header_row), default=-1)
    headers = [header_row.get(column_name_from_index(index), "").strip() for index in range(max_column + 1)]
    while headers and not headers[-1]:
        headers.pop()
    if len(headers) != len(set(headers)):
        raise ValueError("Workbook contains duplicate column headers")
    unknown = {header for header in headers if header and not any(header in aliases for aliases in SOURCE_ALIASES.values())}
    if unknown:
        raise ValueError("Unsupported workbook columns would be dropped: " + ", ".join(sorted(unknown)))
    source_map: dict[str, str] = {}
    for target_field, aliases in SOURCE_ALIASES.items():
        for alias in aliases:
            if alias in headers:
                source_map[target_field] = alias
                break
    missing = [field for field in LEGACY_REQUIRED if field not in source_map]
    if missing:
        raise ValueError("Missing required columns in Test_Cases: " + ", ".join(missing))

    output: list[dict[str, str]] = []
    for row in rows[header_index + 1:]:
        values = [row.get(column_name_from_index(index), "") for index in range(len(headers))]
        if not any(value.strip() for value in values):
            continue
        for index, value in enumerate(values):
            if index >= len(headers) or not headers[index]:
                if value.strip():
                    raise ValueError(f"Non-empty data exists under an unnamed workbook column {column_name_from_index(index)}")
        raw = {headers[index]: values[index] for index in range(len(headers)) if headers[index]}
        if not raw.get(source_map["Test Case ID"], "").strip():
            raise ValueError("A non-empty worksheet row is missing Test Case ID")
        output.append({field: raw.get(source, "") for field, source in source_map.items()})
    if not output:
        raise ValueError("No test cases found below Test_Cases header")
    identifiers = [row["Test Case ID"].strip() for row in output]
    if len(identifiers) != len(set(identifiers)):
        raise ValueError("Workbook contains duplicate Test Case ID values")
    return output, set(source_map)


def column_name_from_index(index: int) -> str:
    result = ""
    number = index + 1
    while number:
        number, remainder = divmod(number - 1, 26)
        result = chr(65 + remainder) + result
    return result


def read_catalog(path: Path) -> list[dict[str, str]]:
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        if reader.fieldnames != CATALOG_HEADERS:
            raise ValueError("Catalog must be migrated to the v2 18-column schema before import")
        rows = list(reader)
    if not rows:
        raise ValueError("Catalog has no cases")
    identifiers = [row["Test Case ID"].strip() for row in rows]
    if len(identifiers) != len(set(identifiers)):
        raise ValueError("Catalog contains duplicate Test Case ID values")
    return rows


def merge_rows(catalog: list[dict[str, str]], incoming: list[dict[str, str]], incoming_fields: set[str]) -> tuple[list[dict[str, str]], dict[str, int]]:
    by_id = {row["Test Case ID"].strip(): row for row in catalog}
    stats = {"insert": 0, "update": 0, "unchanged": 0}
    for source in incoming:
        identifier = source["Test Case ID"].strip()
        current = by_id.get(identifier)
        if current is None:
            if not set(CATALOG_HEADERS).issubset(incoming_fields):
                raise ValueError(f"New case {identifier} requires all v2 columns in the workbook")
            current = {field: source.get(field, "") for field in CATALOG_HEADERS}
            catalog.append(current)
            by_id[identifier] = current
            stats["insert"] += 1
        else:
            changed = False
            for field in incoming_fields:
                if field == "Test Case ID":
                    continue
                value = source.get(field, "")
                # A blank cell in a legacy or partially filled workbook does not erase catalog-only data.
                if value != "" and current.get(field, "") != value:
                    current[field] = value
                    changed = True
            stats["update" if changed else "unchanged"] += 1
    return catalog, stats


def serialize_catalog(rows: list[dict[str, str]]) -> str:
    import io
    buffer = io.StringIO(newline="")
    writer = csv.DictWriter(buffer, fieldnames=CATALOG_HEADERS, lineterminator="\r\n", extrasaction="raise")
    writer.writeheader()
    writer.writerows(rows)
    return buffer.getvalue()


def atomic_write(destination: Path, content: str) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8-sig", newline="", dir=destination.parent, prefix=destination.name + ".", suffix=".tmp", delete=False)
    temporary = Path(handle.name)
    try:
        with handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, destination)
    finally:
        if temporary.exists():
            temporary.unlink()


def run_import(workbook: Path, destination: Path, dry_run: bool = False) -> dict[str, int]:
    incoming, incoming_fields = load_rows(workbook)
    catalog = read_catalog(destination)
    merged, stats = merge_rows(catalog, incoming, incoming_fields)
    if dry_run:
        return stats
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H-%M-%S-%fZ")
    backup = BACKUP_DIR / f"test-cases-before-xlsx-import-{stamp}.csv"
    shutil.copy2(destination, backup)
    try:
        atomic_write(destination, serialize_catalog(merged))
    except Exception:
        shutil.copy2(backup, destination)
        raise
    print(f"Backup: {backup.relative_to(ROOT)}")
    return stats


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbook", type=Path)
    parser.add_argument("--dry-run", action="store_true", help="Preview inserts/updates without writing")
    args = parser.parse_args(argv)
    workbook = args.workbook.expanduser().resolve()
    if not workbook.is_file():
        print(f"Workbook not found: {workbook}", file=sys.stderr)
        return 2
    if workbook == DESTINATION.resolve():
        print("Workbook and catalog destination must be different files", file=sys.stderr)
        return 2
    try:
        stats = run_import(workbook, DESTINATION, args.dry_run)
    except (OSError, KeyError, ValueError, zipfile.BadZipFile, ET.ParseError) as error:
        print(f"Import failed: {error}", file=sys.stderr)
        return 1
    print(f"Excel-to-catalog import {'preview' if args.dry_run else 'complete'}: " + ", ".join(f"{key}={value}" for key, value in stats.items()))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
