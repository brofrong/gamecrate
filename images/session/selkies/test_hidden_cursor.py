# Тест hidden_cursor.py и его врезки в Selkies. Запуск: SELKIES_PATH=<папка с пакетом selkies>
# python3 -I test_hidden_cursor.py (в Dockerfile — при сборке образа, после наложения патчей).
import os
import sys
import unittest

sys.path.insert(0, os.environ["SELKIES_PATH"])

from selkies import hidden_cursor, webrtc_mode  # noqa: E402

ARROW = {"curdata": "arrow", "handle": 1}
CROSS = {"curdata": "cross", "handle": 2}


class CursorGateTest(unittest.TestCase):
    def setUp(self):
        self.sent = []
        self.gate = hidden_cursor.CursorGate(self.sent.append)

    def test_hide_and_show_same_cursor(self):
        self.gate.image(ARROW)
        self.gate.blank(True)
        self.gate.blank(True)
        self.gate.blank(False)
        self.assertEqual(self.sent, [ARROW, hidden_cursor.HIDDEN, ARROW])

    def test_late_image_does_not_show_hidden_cursor(self):
        self.gate.blank(True)
        self.gate.image(CROSS)
        self.assertEqual(self.sent, [hidden_cursor.HIDDEN])
        self.gate.blank(False)
        self.assertEqual(self.sent, [hidden_cursor.HIDDEN, CROSS])

    def test_visible_without_image_sends_nothing(self):
        self.gate.blank(False)
        self.assertEqual(self.sent, [])

    def test_is_blank(self):
        self.assertTrue(hidden_cursor.is_blank([0]))
        self.assertTrue(hidden_cursor.is_blank([0x00FFFFFF, 0]))
        self.assertFalse(hidden_cursor.is_blank([0, 0x01000000]))

    def test_wired(self):
        self.assertIs(webrtc_mode.hidden_cursor, hidden_cursor)


if __name__ == "__main__":
    unittest.main()
