import unittest
from pathlib import Path
from unittest.mock import patch

from worker.worker import convert_document, cups_print_options


class PrintOrientationTests(unittest.TestCase):
    def test_landscape_is_requested_from_cups(self) -> None:
        self.assertIn("landscape", cups_print_options("landscape", "color"))

    def test_portrait_is_requested_from_cups(self) -> None:
        self.assertIn("orientation-requested=3", cups_print_options("portrait", "color"))

    def test_auto_leaves_page_orientation_to_the_document(self) -> None:
        options = cups_print_options("auto", "color")
        self.assertFalse(any(option.startswith("orientation-requested=") for option in options))

    def test_pdf_reaches_cups_without_a_second_orientation_transform(self) -> None:
        source_pdf = b"%PDF-1.4\n% orientation test\n%%EOF"
        received: dict[str, object] = {}

        def capture_filter(
            pdf_path: Path,
            out_prn: Path,
            orientation: str,
            color_mode: str,
        ) -> None:
            received["pdf"] = pdf_path.read_bytes()
            received["orientation"] = orientation
            received["color_mode"] = color_mode
            out_prn.write_bytes(b"\x1bEpson test stream")

        with patch("worker.worker.pdf_to_prn", side_effect=capture_filter):
            output, filename = convert_document(
                source_pdf,
                ".pdf",
                "orientation-test.pdf",
                "landscape",
                "color",
            )

        self.assertEqual(received["pdf"], source_pdf)
        self.assertEqual(received["orientation"], "landscape")
        self.assertEqual(received["color_mode"], "color")
        self.assertTrue(output.startswith(b"\x1b"))
        self.assertEqual(filename, "orientation-test.prn")


if __name__ == "__main__":
    unittest.main()
