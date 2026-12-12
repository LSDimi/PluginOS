# New surfaces (long tail)

Use these in `execute_figma` when no registered op fits. Prefer ops: `list_operations` category `motion`, `draw`, `shaders`.

## Prelude helpers

All throw `Error("PLUGINOS_UNSUPPORTED: <what>")` when the API is missing or runtime-gated. Catch it and report "unsupported"; never substitute.

- `await PluginOS.motion.styles(): {styleId, name, short}[]` from `figma.motion.figmaAnimationStyles()` (sync or Promise). Names are i18n keys (`motion.preset_name.opacity`); `short` is the suffix (`opacity`). Discover ids; never hardcode.
- `PluginOS.motion.stagger(nodes, styleId, stepMs): number` applies the style per node with `timelineOffset = i * stepMs / 1000`. Returns count.
- `PluginOS.draw.repeat(nodes, { type?: "linear"|"radial", count?, spacing? }): TransformGroupNode` wraps nodes with a `REPEAT` modifier (defaults: linear, horizontal, 3, 16 px; radial 100 px, as `create_repeat`).
- `PluginOS.draw.taper(node, both?)` sets `variableWidthStrokeProperties` to `TAPER` (`MIRRORED_TAPER` when `both`).
- `await PluginOS.shader.apply(node, shaderId, props?)` imports the shader, then sets an effect or a fill by the shader's type. `props` keys may be property names or ids (`propertyDefinitions` is an `{ [defId]: def }` map); an unknown key throws `PLUGINOS_UNSUPPORTED: unknown shader property`. It appends: re-running stacks duplicate effects/fills. The helper does not race these calls itself: `listAvailableShaders()`/`importShaderById` may never resolve where shaders are unavailable, so pass a `timeout` on the call.

## Motion (Beta, runtime-gated)

- Times are seconds, not ms. `AnimationStyleConfiguration`: `{ type?: "FIGMA", duration, timelineOffset, props }`; custom styles accept only `timelineOffset`.
- `timelines` always holds a default 2 s timeline; it does not mean animated. A node is animated only when `animationStyles` is non-empty or `manualKeyframeTracks` has a track.
- `node.applyAnimationStyle(styleId, config)` returns the applied id; remove with `removeAnimationStyle(id)`. Verify by reading `animationStyles`, not `animations`.
- Keyframes: `applyManualKeyframeTrack(field, { keyframes: [{ timelinePosition, value, easing }] })`; omit `baseValue` on new tracks, keep `id`s when editing. `setTimelineDuration(id, seconds)`: extend only, never shorten unasked.
- Animation styles and keyframes work on any layer, the top-level frame included. Every node reports a default 2 s timeline, so `timelines` does not mean a layer is animated; check `animationStyles` and keyframe tracks. Text stagger exists only if discovery returns it.
- Video export (the top-level frame): `frame.exportAsync({ format: "MP4"|"WEBM"|"GIF", ... })` works only on a top-level frame whose children are animated (`getTopLevelFrame()`), Figma Design only. MP4/WEBM fps 12/24/30/60; GIF fps 8/12/15/24/30, `loopCount` 0-1000. Slow; keep under the size cap.

## Draw

- Brushes: `await figma.loadBrushesAsync("STRETCH"|"SCATTER")` once per run before setting `complexStrokeProperties`. Custom brush names are unsupported. Variable width is not allowed on branching vector networks; dynamic strokes clear variable-width points.
- Patterns: `PatternPaint` can only be set with `await node.setFillsAsync([...])` / `setStrokesAsync`; plain `node.fills =` throws.
- Repeat: `figma.transformGroup(nodes, parent, index, modifiers)`; nodes non-empty, scene nodes, not instance children. Radial `offset` is the distance from the group center.
- Text on a path: `await figma.loadFontAsync(...)` first; `figma.createTextPath(shape, 0, 0)` removes the shape and returns a new node on the page, so use the returned node and `parent.insertChild(index, tp)` it back.
- Variable width: reset with `{ widthProfile: "UNIFORM" }` (`null` throws). Only `widthProfile: "CUSTOM"` takes `variableWidthPoints`; strip them before writing a read-back preset.

## Shaders

- `await figma.listAvailableShaders()` lists id, name, `type` ("effect"|"fill"), `imported`. `propertyDefinitions` fill in only after import.
- Import before apply (`importShaderById` is idempotent); applying first throws "Shader not imported".
- `properties` is keyed by property-definition id, not name; omitted static props reset to defaults. Authoring shaders is out of plugin scope.

## Grid layout and slots

- Grid: set `layoutMode = "GRID"`, then counts and gaps. `gridRowCount =` throws when `gridAutoTracks === "ROWS"`; `setGridChildPosition` throws in `ROW_AUTO_FLOW`.
- Slots: `ComponentNode.createSlot()`; `InstanceNode.setProperties` cannot set a SLOT. Fill by finding the `SlotNode` in the instance and using `appendChild`; check `limitViolations` after; `resetSlot()` reverts.

## Editors

- `figma.editorType`: figma, figjam, slides, buzz. Dev Mode is out of scope.
- Slides: `figma.getCanvasGrid()`, `createSlide(row?, col?)`; set x/y only after `appendChild`. No speaker-notes API.
- FigJam: `figma.createTable(rows, cols)`, `table.cellAt(r, c).text`; `loadFontAsync(cell.text.fontName)` before `characters =`.
- Buzz: `figma.buzz.getTextContent(node)` then `setValueAsync(v)`; `getMediaContent(node)` then `setMediaAsync(paint)`.
