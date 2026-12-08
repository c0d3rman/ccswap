"""Manual hold: auto-switch leaves a hand-picked account alone until it reaches the threshold."""

from __future__ import annotations

import json
from pathlib import Path

from ccswap.autoswitch import NoSwitchEvent, TickOutcome
from tests.test_autoswitch import _R_LATER, _R_SOON, EngineHarness, _usage7

# Account 2's weekly window resets sooner, so consume-first wants to move 1 -> 2.
NUDGE = {"1": _usage7(20, 20, _R_LATER), "2": _usage7(10, 10, _R_SOON)}


def _harness(temp_home: Path) -> EngineHarness:
    h = EngineHarness(temp_home, strategy="consume-first", cooldown_seconds=0.0)
    h.seed(1, "a@example.com")
    h.seed(2, "b@example.com")
    h.make_live("a@example.com", 1)
    data = h.switcher._get_sequence_data()
    data["activeAccountNumber"] = 1
    h.switcher._write_json(h.switcher.sequence_file, data)
    return h


def _seed_state(h: EngineHarness, **fields) -> None:
    path = h.switcher.backup_dir / "autoswitch_state.json"
    state = json.loads(path.read_text()) if path.exists() else {}
    state.update(fields)
    path.write_text(json.dumps(state))


def _reasons(h: EngineHarness) -> list[str]:
    return [e.reason for e in h.events if isinstance(e, NoSwitchEvent)]


def test_first_run_adopts_the_active_account_without_a_hold(temp_home):
    h = _harness(temp_home)
    assert h.tick_with_usage(NUDGE) is TickOutcome.SWITCHED
    assert h.active_number() == 2
    assert h.state()["lastSeenActive"] == "2" and "manualHold" not in h.state()
    assert h.engine.manual_hold() is None


def test_a_noted_manual_switch_blocks_the_consume_first_nudge(temp_home):
    h = _harness(temp_home)
    h.engine.note_manual_switch("1")
    assert h.engine.manual_hold() == "1"
    assert h.tick_with_usage(NUDGE) is TickOutcome.NO_ACTION
    assert h.active_number() == 1
    assert _reasons(h) == ["manual-hold"]


def test_an_unexplained_active_change_starts_a_hold(temp_home):
    h = _harness(temp_home)
    _seed_state(h, lastSeenActive="2")  # the engine last left account 2 active
    assert h.tick_with_usage(NUDGE) is TickOutcome.NO_ACTION
    assert h.state()["manualHold"] == "1"
    assert h.engine.manual_hold() == "1"


def test_the_hold_ends_when_the_account_reaches_the_threshold(temp_home):
    h = _harness(temp_home)
    h.engine.note_manual_switch("1")
    outcome = h.tick_with_usage({"1": _usage7(95, 20, _R_LATER), "2": _usage7(10, 10, _R_SOON)})
    assert outcome is TickOutcome.SWITCHED
    assert h.active_number() == 2
    assert "manualHold" not in h.state() and h.engine.manual_hold() is None


def test_release_hands_control_back(temp_home):
    h = _harness(temp_home)
    h.engine.note_manual_switch("1")
    h.engine.release_manual_hold()
    assert h.engine.manual_hold() is None
    assert h.tick_with_usage(NUDGE) is TickOutcome.SWITCHED
    assert h.active_number() == 2


def test_a_stale_hold_is_not_reported(temp_home):
    h = _harness(temp_home)
    _seed_state(h, manualHold="1", lastSeenActive="2")
    assert h.engine.manual_hold() is None
