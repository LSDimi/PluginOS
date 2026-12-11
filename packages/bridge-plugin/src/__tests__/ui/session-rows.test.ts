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

  it("only the targeting session gets a row; the rest fold into one summary line", () => {
    renderSessions({ sessions: SESSIONS, lastEdit: null }, "Checkout v3", NOW);
    const rows = document.querySelectorAll("#session-rows > .session-row");
    expect(rows.length).toBe(1);
    expect(rows[0]!.textContent).toBe("● Claude (Steve) audit_motion · target: Checkout v3");
    const summary = document.querySelector("#session-rows details > summary")!;
    expect(summary.textContent).toBe("2 other agent sessions connected");
    expect(document.getElementById("sessions-block")!.hidden).toBe(false);
  });

  it("expanding the fold lists the other sessions", () => {
    renderSessions({ sessions: SESSIONS, lastEdit: null }, "F", NOW);
    const details = document.querySelector("#session-rows details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    details.open = true;
    const inner = details.querySelectorAll(".session-row");
    expect(Array.from(inner).map((r) => r.textContent)).toEqual([
      "○ Claude Code not targeting this file",
      "○ Claude not targeting this file",
    ]);
    // A refresh (the 30 s footer timer) keeps it open.
    renderSessions({ sessions: SESSIONS, lastEdit: null }, "F", NOW);
    expect((document.querySelector("#session-rows details") as HTMLDetailsElement).open).toBe(true);
  });

  it("with no targeting session, only the fold line shows (singular for one)", () => {
    renderSessions(
      {
        sessions: [{ label: "Claude Code", targetsThisFile: false, activity: "idle" }],
        lastEdit: null,
      },
      "F",
      NOW
    );
    expect(document.querySelectorAll("#session-rows > .session-row").length).toBe(0);
    expect(document.querySelector("#session-rows summary")!.textContent).toBe(
      "1 other agent session connected"
    );
  });

  it("folded rows group by label only, whatever their activity", () => {
    renderSessions(
      {
        sessions: [
          { label: "Cursor", targetsThisFile: false, activity: "idle" },
          { label: "Cursor", targetsThisFile: false, activity: "audit_motion" },
        ],
        lastEdit: null,
      },
      "F",
      NOW
    );
    const inner = document.querySelectorAll("#session-rows details .session-row");
    expect(Array.from(inner).map((r) => r.textContent)).toEqual([
      "○ Cursor not targeting this file ×2",
    ]);
  });

  it("same label and same state collapse into one row marked ×2", () => {
    const targeting = { label: "Claude Code", targetsThisFile: true, activity: "idle" };
    renderSessions(
      {
        sessions: [
          targeting,
          targeting,
          { ...targeting, activity: "audit_motion" },
          { label: "Cursor", targetsThisFile: false, activity: "idle" },
          { label: "Cursor", targetsThisFile: false, activity: "idle" },
        ],
        lastEdit: null,
      },
      "F",
      NOW
    );
    const rows = Array.from(document.querySelectorAll("#session-rows > .session-row"));
    expect(rows.map((r) => r.textContent)).toEqual([
      "● Claude Code idle · target: F ×2",
      "● Claude Code audit_motion · target: F",
    ]);
    expect(document.querySelector("#session-rows summary")!.textContent).toBe(
      "2 other agent sessions connected"
    );
    expect(document.querySelectorAll("#session-rows details .session-row")[0]!.textContent).toBe(
      "○ Cursor not targeting this file ×2"
    );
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
