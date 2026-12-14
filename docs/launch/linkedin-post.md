# LinkedIn post draft: PluginOS 1.0

## Merged draft (2026-12-14): Dimi's draft + the benchmark points

<!-- Numbers: 0.8.1 had 29 operations (README table and registerOperation count at the v0.8.1 tag). Benchmarks from docs/testing/benchmarks.md: whole-page lint 75 ms vs 55.7 s (~740x), ~6,262 vs ~106,232 tokens (94% fewer); Figma's side ran once. LinkedIn does not render **bold**, so there is none. Links go in the first comment. -->

PluginOS reached v1.0 🚀

I know I left it a bit stale for a few months, since we've been building some great things that I will share more about later on. But I found some time to focus on it again, and v1.0 comes with some great upgrades:

• Jumped from 29 operations to 62 (audits, tokens, layout, drawing, motion and bulk edits)
• Besides Figma Design, it now supports FigJam, Slides and Buzz 🎉
• Hundreds of times faster than the official Figma MCP on a whole-page audit, one call in 75 ms against 157 calls and almost a minute
• 94% fewer tokens for that same audit (about 6,300 against 106,000)
• Safe to let loose, since bigger edits show you a plan first, a checkpoint lands in the version history and every change can be reverted
• You add your Figma API token in the plugin settings, and it can also read and reply to comments on your behalf, directly from your LLM session 😎

Figma's MCP is still better at turning a single frame into React code, so imo the two work well together (theirs for building from a design, PluginOS for checking and fixing the files).

If you haven't tried it yet, do yourself a favor and check it out (link in the first comment), and your 5h limit will last a lot longer when designing. If you DID try it, just lmk how well (or bad) it did!

#Figma #MCP #AgenticDesign

## Dimi's original draft (2026-12-14)

PluginOS reached v.1.0 🚀

I know I left it stale for a few months, we've been building some great things that I will share more about later on. But since I found some time to focus on it, v.1.0 comes with some **great** upgrades:

• Jumped from 27 operations to 62!
• Besides Figma Design, now supporting Figjam, Slides and Buzz 🎉
• X times faster than the official Figma MCP, benchmarked yesterday
• Still XX% lower token consumption than the official Figma MCP
• You add your Figma API token in the plugin settings, and it can also read & post comments on your behalf, directly from your LLM session 😎

If you haven't tried it yet, do yourself a favor and go check XXX, and you may never hit the 5h limit for designing again. If you DID try it, just lmk how well (or bad) it did!

#Figma #MCP #AgenticDesign

## Earlier draft (Claude, 2026-12-13)

<!-- DRAFT for Dimi. Post it yourself after the Figma Community listing is approved (spec 5.8). Written with the dimi-linkedin-voice skill, which has no section for profile posts yet (only comments), so expect to edit the rhythm. Every [CHECK] needs your confirmation before it goes out.  The comparison numbers come from docs/testing/benchmarks.md (Figma's side ran once, PluginOS medians of 3). -->

PluginOS 1.0 is out, and it's open source!

For the last months we have been using it in our own work at Vice Versa as our custom Figma MCP, since the AI kept dumping half the Figma API into its context and still missed the details that matter in a real file. PluginOS gives agents like Claude and Cursor 62 tested operations instead (audits, lint, token checks, bulk renames and fixes), so they get back short summaries of a few hundred tokens instead of raw node trees. [CHECK: "a few hundred tokens" matches the ~230 tokens/call figure in the README]

Since Figma now has its own MCP, I wanted to know how the two compare, so I ran the same tasks through both on our test files. To give you an example, checking a whole page for hard-coded styles took PluginOS one call (75 ms and about 6,300 tokens), while Figma's MCP needed 157 calls, almost a minute and about 106,000 tokens, since it hands the agent raw design data one layer at a time and leaves the checking to it. Figma's MCP is better at turning a single frame into React code though, so imo the two work well together, with theirs for building from a design and ours for checking and fixing the files (also in Slides and Buzz, where theirs doesn't run).

What I care about the most is that it's go-live-safe, since bigger writes show you a plan first, a version-history checkpoint is saved before the agent touches anything, and every change can be reverted (the agent also never moves your page or selection while you work). 1.0 also adds Draw and Motion, FigJam, Slides and Buzz, and saved recipes, so a fix you repeat becomes one call.

I have to admit that I didn't expect to spend this much time on the boring parts, like one server for every agent session and a doctor command that cleans up old installs, but this is what makes it usable outside my own laptop.

It runs locally, with no account and no telemetry. You can get it from the Figma Community, the Claude plugin directory or Cursor, and the code is on GitHub. Feedback and issues are very welcome 🚀

<!-- Links go in the first comment, not the post body:
- Figma Community: LAUNCH live link
- GitHub: https://github.com/LSDimi/pluginos
- INSTALL: https://github.com/LSDimi/pluginos/blob/main/INSTALL.md
- Comparison with Figma's MCP: https://github.com/LSDimi/pluginos/blob/main/docs/testing/benchmarks.md#comparing-with-the-official-figma-mcp-server
-->

<!-- If the Figma Community listing is rejected, use this last paragraph instead:
It runs locally, with no account and no telemetry. You can get it from the Claude plugin directory or Cursor, and one command adds the Figma plugin (the steps are on GitHub). Feedback and issues are very welcome 🚀
-->
