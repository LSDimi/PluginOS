# Demo clip script (20-30 s)

Goal: two agents edit two Figma files at the same time, then one change is reverted. No voiceover; short on-screen captions.

## Setup

- Two Figma files open in Figma desktop: `Marketing site` and `Mobile app`. PluginOS Bridge running in both (green pill).
- Two agent windows side by side: Claude Code (agent A) and Cursor (agent B). Both use PluginOS 1.0.
- Marketing site has a page with a few cards using inconsistent text styles. Mobile app has a screen with low-contrast labels.

## Shot list

| Time    | Shot | Caption |
| ------- | ---- | ------- |
| 0-3 s   | Both agent windows and both Figma files visible. Plugin pills green. | One server. Many agents. Many files. |
| 3-9 s   | Agent A types: `Use the "Marketing site" file. Find text that doesn't use a text style and list it.` Result summary appears. | Agent A: Marketing site |
| 9-15 s  | Agent B types at the same time: `Use the "Mobile app" file. Find labels on this page below 4.5:1 contrast and set them to a readable color.` Fills change in Figma. | Agent B: Mobile app |
| 15-20 s | Cut to Figma: the Mobile app labels now readable. Each file's panel shows its own agent session. | No cross-talk. Each agent writes only to its own file. |
| 20-26 s | Agent B types: `Revert that last change.` Labels return to the old colors. | Undo, by the agent |
| 26-30 s | Title card: PluginOS. github.com/LSDimi/pluginos | Install from your client's marketplace |

## Exact prompts

1. Agent A: `Use the "Marketing site" file. Find text that doesn't use a text style and list it.`
2. Agent B: `Use the "Mobile app" file. Find labels on this page below 4.5:1 contrast and set them to a readable color.`
3. Agent B: `Revert that last change.`

## Notes

- Dry-run the exact prompts on the demo files first. Keep each write under 25 nodes, or a plan appears instead of the edit. If a result is slow, trim it in the edit; do not speed up the type-in.
- The contrast fix goes through `execute_figma` (there is no dedicated fix-contrast operation), so check the agent reaches the same result each take.
- Record at 1920 x 1080. Keep the clip under 30 s.
- The revert shot shows `revert` working. Do not use a file where nodes were deleted: `revert` does not recreate them.
- Check what is on screen for client names or private file content before publishing.
