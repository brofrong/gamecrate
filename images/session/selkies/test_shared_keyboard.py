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
        # kr from non-holder is also silently dropped (like VIEWER_SILENT_DROP_PREFIXES upstream)
        self.assertEqual(verdict("kr", "g3", True), "drop")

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

    def test_viewer_role_controller_token_without_mk_denied(self):
        """A viewer-type peer presenting a controller-role token, with no
        kb_control field and no mk holder in the table, must not get input:
        the "no active_mk_token + controller role" fallback in
        keyboard_authorized only applies when is_viewer is False, and
        _mouse_authorized requires an active_mk_token for any viewer."""
        sessions.set_token_table({"own": {"role": "controller", "slot": 1, "mk_control": False}})
        self.assertFalse(sessions.input_attached("own", True))
        self.assertEqual(verdict("kd,65", "own", True), "deny")

    def test_peer_gone_release_legacy(self):
        """Test peer_gone_release: legacy (no kb_control) resets both."""
        from selkies.sessions import peer_gone_release
        # Legacy table: no kb_control field
        sessions.set_token_table({"own": {"role": "controller", "slot": 1, "mk_control": True}})
        # In legacy mode, keyboard_tokens is empty
        release_mouse, reset_kb = peer_gone_release("own", [])
        self.assertEqual((release_mouse, reset_kb), (True, True), "Legacy: reset both")

    def test_peer_gone_release_mk_with_kb_survivor(self):
        """Test peer_gone_release: mk holder leaves with kb survivor → (True, False)."""
        from selkies.sessions import peer_gone_release
        sessions.set_token_table(TABLE)
        # Simulate: g1 (mk holder) departs, g2 (kb holder) survives
        survivors = [{"client_token": "g2", "client_type": "viewer"}]
        release_mouse, reset_kb = peer_gone_release("g1", survivors)
        self.assertEqual((release_mouse, reset_kb), (True, False), "mk holder: release mouse only")

    def test_peer_gone_release_kb_with_owner(self):
        """Test peer_gone_release: kb guest leaves with owner present → (False, False)."""
        from selkies.sessions import peer_gone_release
        sessions.set_token_table(TABLE)
        # Simulate: g2 (kb holder) departs, own (has input) survives
        survivors = [{"client_token": "own", "client_type": "controller"}]
        release_mouse, reset_kb = peer_gone_release("g2", survivors)
        self.assertEqual((release_mouse, reset_kb), (False, False), "kb holder with survivor: nothing")

    def test_peer_gone_release_mk_alone(self):
        """Test peer_gone_release: mk holder leaves, no survivor → (True, True)."""
        from selkies.sessions import peer_gone_release
        sessions.set_token_table(TABLE)
        # Simulate: g1 (mk holder) departs, no survivor
        release_mouse, reset_kb = peer_gone_release("g1", [])
        self.assertEqual((release_mouse, reset_kb), (True, True), "mk holder alone: reset both")

    def test_peer_gone_release_kb_alone(self):
        """Test peer_gone_release: kb holder leaves, no survivor → (True, True)."""
        from selkies.sessions import peer_gone_release
        sessions.set_token_table(TABLE)
        # Simulate: g2 (kb holder) departs, no survivor
        release_mouse, reset_kb = peer_gone_release("g2", [])
        self.assertEqual((release_mouse, reset_kb), (True, True), "kb holder alone: reset both")


if __name__ == "__main__":
    unittest.main()
