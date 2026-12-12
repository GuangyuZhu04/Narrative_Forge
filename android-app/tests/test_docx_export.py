"""Validate the exported package as an OOXML consumer, without python-docx."""

import io
import sys
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime"))

from app.services.export_service import DocxExporter, export_service


class DocxExportTests(unittest.IsolatedAsyncioTestCase):
    def database(self, name, chapters):
        query = Mock()
        query.scalars.return_value.all.return_value = chapters
        return SimpleNamespace(
            get=AsyncMock(return_value=SimpleNamespace(name=name)),
            execute=AsyncMock(return_value=query),
        )

    async def test_chinese_export_is_complete_word_package(self):
        db = self.database('春山 & <远行> "记"', [
            SimpleNamespace(sort_order=0, title="启程", content="  第一段：你好🌙  \n\n第二段 & <内容>\x00\x0b"),
            SimpleNamespace(sort_order=1, title="回家", content=None),
        ])
        payload, filename, mime = await export_service.export_project(db, "project", "docx")
        self.assertEqual(filename, '春山 & <远行> "记".docx')
        self.assertEqual(mime, "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
        with zipfile.ZipFile(io.BytesIO(payload)) as archive:
            self.assertIsNone(archive.testzip())
            # Each relationship must point to a real, parseable package part.
            roots = {name: ET.fromstring(archive.read(name)) for name in archive.namelist()}
            relationships = roots["_rels/.rels"]
            self.assertEqual(relationships[0].get("Target"), "word/document.xml")
            self.assertIn(relationships[0].get("Target"), roots)
            self.assertIn("word/" + roots["word/_rels/document.xml.rels"][0].get("Target"), roots)
            namespace = {"w": DocxExporter.WORD_NS}
            document = roots["word/document.xml"]
            paragraphs = document.findall("w:body/w:p", namespace)
            text = ["".join(p.itertext()) for p in paragraphs]
            self.assertEqual(text, [
                '春山 & <远行> "记"', "第1章 启程", "  第一段：你好🌙  ",
                "第二段 & <内容>", "第2章 回家",
            ])
            self.assertEqual(
                [p.find("w:pPr/w:pStyle", namespace).get(DocxExporter._word("val")) for p in paragraphs],
                ["Title", "Heading1", "Normal", "Normal", "Heading1"],
            )
            style_ids = {
                node.get(DocxExporter._word("styleId"))
                for node in roots["word/styles.xml"].findall("w:style", namespace)
            }
            self.assertTrue({"Title", "Heading1", "Normal"}.issubset(style_ids))
            self.assertIsNotNone(document.find("w:body/w:sectPr", namespace))

    async def test_empty_project_still_exports_valid_document(self):
        payload = await DocxExporter().export(self.database("新书", []), "project")
        with zipfile.ZipFile(io.BytesIO(payload)) as archive:
            document = ET.fromstring(archive.read("word/document.xml"))
            self.assertEqual("".join(document.itertext()), "新书")


if __name__ == "__main__":
    unittest.main()
