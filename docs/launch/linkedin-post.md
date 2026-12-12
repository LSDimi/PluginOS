# LinkedIn post draft: PluginOS 1.0

<!-- DRAFT for Dimi. Post it yourself after the Figma Community listing is approved (spec 5.8). Written with the dimi-linkedin-voice skill, which has no section for profile posts yet (only comments), so expect to edit the rhythm. Every [CHECK] needs your confirmation before it goes out. -->

PluginOS 1.0 is out, and it's open source!

For the last months we have been using it in our own work at Vice Versa as our custom Figma MCP, since the AI kept dumping half the Figma API into its context and still missed the details that matter in a real file. PluginOS gives agents like Claude and Cursor 62 tested operations instead (audits, lint, token checks, bulk renames and fixes), so they get back short summaries of a few hundred tokens instead of raw node trees. [CHECK: "a few hundred tokens" matches the ~230 tokens/call figure in the README]

What I care about the most is that it's go-live-safe, since bigger writes show you a plan first, a version-history checkpoint is saved before the agent touches anything, and every change can be reverted (the agent also never moves your page or selection while you work). 1.0 also adds Draw and Motion, FigJam, Slides and Buzz, and saved recipes, so a fix you repeat becomes one call.

I have to admit that I didn't expect to spend this much time on the boring parts, like one server for every agent session and a doctor command that cleans up old installs, but this is what makes it usable outside my own laptop.

It runs locally, with no account and no telemetry. You can get it from the Figma Community, the Claude plugin directory or Cursor, and the code is on GitHub. Feedback and issues are very welcome 🚀

<!-- Links go in the first comment, not the post body:
- Figma Community: LAUNCH live link
- GitHub: https://github.com/LSDimi/pluginos
- INSTALL: https://github.com/LSDimi/pluginos/blob/main/INSTALL.md
-->
