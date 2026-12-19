from __future__ import annotations

import csv
import importlib.util
import tempfile
import unittest
import zipfile
from pathlib import Path

MODULE_PATH = Path(__file__).with_name("sync-test-catalog.py")
SPEC = importlib.util.spec_from_file_location("sync_test_catalog", MODULE_PATH)
assert SPEC and SPEC.loader
importer = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(importer)


def col_name(index: int) -> str:
    name = ""
    value = index + 1
    while value:
        value, remainder = divmod(value - 1, 26)
        name = chr(65 + remainder) + name
    return name


def make_workbook(path: Path, headers: list[str], rows: list[list[str]]) -> None:
    def cell(ref: str, value: str) -> str:
        escaped = (value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;"))
        return f'<c r="{ref}" t="inlineStr"><is><t xml:space="preserve">{escaped}</t></is></c>'

    all_rows = [headers, *rows]
    row_xml = []
    for row_number, values in enumerate(all_rows, start=1):
        row_xml.append(f'<row r="{row_number}">' + "".join(cell(f"{col_name(index)}{row_number}", value) for index, value in enumerate(values)) + "</row>")
    workbook_xml = ('<?xml version="1.0" encoding="UTF-8"?>'
                    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                    '<sheets><sheet name="Test_Cases" sheetId="1" r:id="rId1"/></sheets></workbook>')
    rels_xml = ('<?xml version="1.0" encoding="UTF-8"?>'
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" '
                'Target="worksheets/sheet1.xml"/></Relationships>')
    sheet_xml = ('<?xml version="1.0" encoding="UTF-8"?>'
                 '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
                 '<sheetData>' + "".join(row_xml) + '</sheetData></worksheet>')
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("xl/workbook.xml", workbook_xml)
        archive.writestr("xl/_rels/workbook.xml.rels", rels_xml)
        archive.writestr("xl/worksheets/sheet1.xml", sheet_xml)


def catalog_row(identifier: str) -> dict[str, str]:
    return {header: (identifier if header == "Test Case ID" else f"existing-{header}") for header in importer.CATALOG_HEADERS}


class CatalogImporterTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.directory = Path(self.temp.name)

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_legacy_workbook_merges_by_id_and_preserves_extended_columns(self) -> None:
        workbook = self.directory / "legacy.xlsx"
        headers = ["Test Case ID", "Scenario / Test Objective", *importer.LEGACY_REQUIRED[2:]]
        values = ["CASE-01", "New objective", "Black-box", "API", "Manual", "", ""]
        make_workbook(workbook, headers, [values])
        incoming, fields = importer.load_rows(workbook)
        catalog = [catalog_row("CASE-01")]
        merged, stats = importer.merge_rows(catalog, incoming, fields)
        self.assertEqual(stats, {"insert": 0, "update": 1, "unchanged": 0})
        self.assertEqual(merged[0]["Test Objective"], "New objective")
        self.assertEqual(merged[0]["Requirement ID"], "existing-Requirement ID")
        self.assertEqual(merged[0]["Steps (JSON)"], "existing-Steps (JSON)")

    def test_full_workbook_updates_extended_fields_by_header_name(self) -> None:
        workbook = self.directory / "full.xlsx"
        headers = ["Test Case ID", "Scenario / Test Objective", *importer.CATALOG_HEADERS[2:]]
        values = ["CASE-01", "Updated", "Black-box", "API", "Manual", "", "", "FR-02", "PROD", "P1", "[]", "{}", "[]", "{}", "MANUAL", "{}", "true", "[]"]
        make_workbook(workbook, headers, [values])
        incoming, fields = importer.load_rows(workbook)
        merged, stats = importer.merge_rows([catalog_row("CASE-01")], incoming, fields)
        self.assertEqual(stats["update"], 1)
        self.assertEqual(merged[0]["Requirement ID"], "FR-02")
        self.assertEqual(merged[0]["Priority"], "P1")

    def test_duplicate_ids_missing_headers_and_unknown_columns_fail(self) -> None:
        workbook = self.directory / "duplicate.xlsx"
        headers = ["Test Case ID", "Scenario / Test Objective", *importer.LEGACY_REQUIRED[2:]]
        values = ["CASE-01", "Objective", "Black-box", "API", "Manual", "", ""]
        make_workbook(workbook, headers, [values, values])
        with self.assertRaisesRegex(ValueError, "duplicate Test Case ID"):
            importer.load_rows(workbook)

        make_workbook(workbook, ["Test Case ID", "Test Objective"], [["CASE-01", "Objective"]])
        with self.assertRaisesRegex(ValueError, "Missing required columns"):
            importer.load_rows(workbook)

        make_workbook(workbook, [*headers, "Actual Result"], [[*values, "PASS"]])
        with self.assertRaisesRegex(ValueError, "Unsupported workbook columns"):
            importer.load_rows(workbook)

    def test_import_rejects_legacy_catalog_and_dry_run_does_not_write(self) -> None:
        destination = self.directory / "catalog.csv"
        destination.write_text("Test Case ID,Test Objective\nCASE-01,old\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "v2 18-column schema"):
            importer.read_catalog(destination)

        workbook = self.directory / "legacy.xlsx"
        headers = ["Test Case ID", "Scenario / Test Objective", *importer.LEGACY_REQUIRED[2:]]
        values = ["CASE-01", "Updated", "Black-box", "API", "Manual", "", ""]
        make_workbook(workbook, headers, [values])
        rows = [catalog_row("CASE-01")]
        destination.write_text(importer.serialize_catalog(rows), encoding="utf-8-sig")
        before = destination.read_bytes()
        stats = importer.run_import(workbook, destination, dry_run=True)
        self.assertEqual(stats["update"], 1)
        self.assertEqual(destination.read_bytes(), before)

    def test_atomic_writer_replaces_destination_with_complete_utf8_csv(self) -> None:
        destination = self.directory / "catalog.csv"
        destination.write_text("partial", encoding="utf-8")
        content = importer.serialize_catalog([catalog_row("CASE-01")])
        importer.atomic_write(destination, content)
        with destination.open(encoding="utf-8-sig", newline="") as handle:
            rows = list(csv.DictReader(handle))
        self.assertEqual(rows[0]["Test Case ID"], "CASE-01")
        self.assertEqual(len(rows[0]), len(importer.CATALOG_HEADERS))


if __name__ == "__main__":
    unittest.main(verbosity=2)
