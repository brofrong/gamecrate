# Тест патча shared-keyboard.patch (общая клавиатура в ссылке на сессию): правило ввода Selkies
# после патча. Запуск: SELKIES_PATH=<папка с пакетом selkies> python3 -I test_shared_keyboard.py
# (в Dockerfile — при сборке образа, сразу после наложения патча).
import os
import sys
import unittest

sys.path.insert(0, os.environ["SELKIES_PATH"])

from selkies import sessions  # noqa: E402

TABLE = {
    "own": {"role": "controller", "slot": 1, "mk_control": False, "kb_control": True},
    "g1": {"role": "viewer", "slot": None, "mk_control": True, "kb_control": True},
    "g2": {"role": "viewer", "slot": None, "mk_control": False, "kb_control": True},
    "g3": {"role": "viewer", "slot": 2, "mk_control": False, "kb_control": False},
}


def verdict(msg, token, is_viewer):
    return sessions.shared_keyboard_verdict(msg, token, is_viewer)


class SharedKeyboardTest(unittest.TestCase):
    def setUp(self):
        s = sessions.app_settings
        self._saved = (s.master_token, s.enable_collab)
        s.master_token = "test-master-token"
        s.enable_collab = (True, False)
        sessions.set_token_table(TABLE)

    def tearDown(self):
        sessions.app_settings.master_token, sessions.app_settings.enable_collab = self._saved
        sessions.set_token_table({})

    def test_owner_keyboard_while_guest_has_mouse(self):
        self.assertEqual(verdict("kd,65", "own", False), "allow")

    def test_keyboard_guest(self):
        self.assertEqual(verdict("ku,65", "g2", True), "allow")
        self.assertEqual(verdict("co,end,x", "g2", True), "allow")

    def test_mouse_from_keyboard_only_is_silent(self):
        self.assertEqual(verdict("m,1,1,0,0", "g2", True), "drop")
        self.assertEqual(verdict("m,1,1,0,0", "own", False), "drop")

    def test_mouse_holder(self):
        self.assertIsNone(verdict("m,1,1,0,0", "g1", True))

    def test_non_holder_denied(self):
        self.assertEqual(verdict("kd,65", "g3", True), "deny")
        self.assertIsNone(verdict("js,c,0", "g3", True))

    def test_kr_with_many_holders(self):
        self.assertEqual(verdict("kr", "g2", True), "drop")
        self.assertEqual(verdict("kr", "own", False), "drop")

    def test_kr_single_holder(self):
        sessions.set_token_table({"own": TABLE["own"]})
        self.assertEqual(verdict("kr", "own", False), "allow")

    def test_legacy_table(self):
        sessions.set_token_table({
            "own": {"role": "controller", "slot": 1, "mk_control": False},
            "g1": {"role": "viewer", "slot": None, "mk_control": True},
        })
        self.assertEqual(verdict("kd,65", "g1", True), "allow")
        self.assertEqual(verdict("kd,65", "own", False), "deny")
        sessions.set_token_table({"own": {"role": "controller", "slot": 1, "mk_control": False}})
        self.assertEqual(verdict("kr", "own", False), "allow")

    def test_collab_off(self):
        sessions.app_settings.enable_collab = (False, False)
        self.assertEqual(verdict("kd,65", "g2", True), "deny")
        self.assertEqual(verdict("kd,65", "own", False), "allow")

    def test_not_secure(self):
        sessions.app_settings.master_token = ""
        self.assertIsNone(verdict("kd,65", "g3", True))

    def test_input_attached(self):
        self.assertTrue(sessions.input_attached("own", False))
        self.assertTrue(sessions.input_attached("g1", True))
        self.assertTrue(sessions.input_attached("g2", True))
        self.assertFalse(sessions.input_attached("g3", True))

    def test_cmd_untouched(self):
        self.assertIsNone(verdict("cmd,ls", "own", False))


if __name__ == "__main__":
    unittest.main()
