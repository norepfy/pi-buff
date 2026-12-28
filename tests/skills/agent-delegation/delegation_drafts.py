"""Delegation never disturbs the caller's editor, in both terminal integration tests."""
import time


def check_drafts(parent, call, text, key, screen, focused, task):
    def expect(pane, value):
        deadline = time.monotonic() + 5
        while value not in screen(pane):
            if time.monotonic() > deadline:
                raise AssertionError(f"{pane}: missing draft {value!r}")
            time.sleep(.05)
        assert focused() == parent, "delegation changed the active pane"

    def draft(pane, first):
        text(pane, first)
        key(pane, "shift+enter")
        text(pane, "LEFT_RIGHT")
        for _ in "RIGHT":
            key(pane, "left")
        expect(pane, first + "\nLEFT_RIGHT")

    draft(parent, "Parent draft")
    kept = call("run", "--keep", "--label", "Review", "--task", "Briefly acknowledge the first probe.")
    child = kept["pane"]
    assert kept["status"] == "result_candidate" and kept["cleanup"] == "kept"
    text(parent, "A")
    expect(parent, "Parent draft\nLEFT_ARIGHT")
    job = call("ask", kept["receipt"], "--async", "--task", task)
    assert job["status"] == "submitted" and job["pane"] == child
    text(parent, "C")
    follow = call("collect", job["receipt"])
    assert follow["status"] == "result_candidate" and follow["pane"] == child
    assert follow["cleanup"] == "recovered"  # closed before it was collected
    expect(parent, "Parent draft\nLEFT_ACRIGHT")
    text(parent, "E")
    expect(parent, "Parent draft\nLEFT_ACERIGHT")
    key(parent, "ctrl+c")
    return follow
