/** Status next to "Comments access": when the token was saved, if known. */
export function patSavedText(savedAt?: string): string {
  if (!savedAt) return "Set up ✓";
  const d = new Date(savedAt);
  if (Number.isNaN(d.getTime())) return "Set up ✓";
  const day = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  return `Set up ✓ (saved ${day})`;
}
