// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from "vitest";
import { renderSessions, relativeTime } from "../../ui/render-ui";

const NOW = Date.parse("2026-12-11T10:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

function setupDom(): void {
  document.body.innerHTML = `
    <div id="sessions-block" hidden>
      <div id="session-rows"></div>
      <div id="last-edit" hidden></div>
    </div>`;
}

const SESSIONS = [
  { label: "Claude (Steve)", targetsThisFile: true, activity: "audit_motion" },
  { label: "Claude Code", targetsThisFile: false, activity: "idle" },
  { label: "Claude", targetsThisFile: false, activity: "idle" },
];

describe("renderSessions", () => {
  beforeEach(setupDom);

  it("renders one row per session; the targeting one starts with a filled dot", () => {
    renderSessions({ sessions: SESSIONS, lastEdit: null }, "Checkout v3", NOW);
    const rows = document.querySelectorAll("#session-rows .session-row");
    expect(rows.length).toBe(3);
    expect(rows[0]!.textContent).toBe("● Claude (Steve) audit_motion · target: Checkout v3");
    expect(rows[1]!.textContent).toBe("○ Claude Code not targeting this file");
    expect(rows[2]!.textContent).toBe("○ Claude not targeting this file");
    expect(document.getElementById("sessions-block")!.hidden).toBe(false);
  });

  it("shows idle · target for an idle targeting session", () => {
    renderSessions(
      {
        sessions: [{ label: "Claude Code", targetsThisFile: true, activity: "idle" }],
        lastEdit: null,
      },
      "F",
      NOW
    );
    expect(document.querySelector(".session-row")!.textContent).toBe(
      "● Claude Code idle · target: F"
    );
  });

  it("renders the last edit footer with relative time and revertable", () => {
    renderSessions(
      {
        sessions: SESSIONS,
        lastEdit: { label: "Claude (Steve)", at: ago(2 * 60_000), revertable: true },
      },
      "F",
      NOW
    );
    const footer = document.getElementById("last-edit")!;
    expect(footer.hidden).toBe(false);
    expect(footer.textContent).toBe("Last edit: Claude (Steve) · 2 min ago · revertable");
  });

  it("omits revertable when the edit cannot be reverted", () => {
    renderSessions(
      { sessions: SESSIONS, lastEdit: { label: "A", at: ago(5000), revertable: false } },
      "F",
      NOW
    );
    expect(document.getElementById("last-edit")!.textContent).toBe("Last edit: A · just now");
  });

  it("hides the footer when lastEdit is null", () => {
    renderSessions({ sessions: SESSIONS, lastEdit: null }, "F", NOW);
    expect(document.getElementById("last-edit")!.hidden).toBe(true);
  });

  it("hides the block when there are no sessions", () => {
    renderSessions({ sessions: [], lastEdit: null }, "F", NOW);
    expect(document.getElementById("sessions-block")!.hidden).toBe(true);
  });

  it("treats labels as text, never markup", () => {
    renderSessions(
      {
        sessions: [
          { label: "<img src=x onerror=alert(1)>", targetsThisFile: false, activity: "idle" },
        ],
        lastEdit: null,
      },
      "F",
      NOW
    );
    expect(document.querySelector("#session-rows img")).toBeNull();
    expect(document.querySelector(".session-row")!.textContent).toContain("<img src=x");
  });

  it("is a no-op when the panel elements are missing", () => {
    document.body.innerHTML = "";
    expect(() => renderSessions({ sessions: SESSIONS, lastEdit: null }, "F", NOW)).not.toThrow();
  });
});

describe("relativeTime", () => {
  it("formats the ranges", () => {
    expect(relativeTime(ago(10_000), NOW)).toBe("just now");
    expect(relativeTime(ago(59_000), NOW)).toBe("just now");
    expect(relativeTime(ago(60_000), NOW)).toBe("1 min ago");
    expect(relativeTime(ago(2 * 60_000), NOW)).toBe("2 min ago");
    expect(relativeTime(ago(59 * 60_000), NOW)).toBe("59 min ago");
    expect(relativeTime(ago(60 * 60_000), NOW)).toBe("1 h ago");
    expect(relativeTime(ago(5 * 3_600_000), NOW)).toBe("5 h ago");
    expect(relativeTime(ago(30 * 3_600_000), NOW)).toBe("1 d ago");
    expect(relativeTime(ago(-5000), NOW)).toBe("just now");
    expect(relativeTime("garbage", NOW)).toBe("");
  });
});
