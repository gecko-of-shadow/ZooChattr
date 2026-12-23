import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SETTINGS_SEARCH_CATALOG, settingsSearchHelpers } from "@/lib/settingsSearch";
import { SettingsBody } from "./SettingsDialog";

/** The text Settings shows for a search, without the section names. */
function shownFor(query: string): string {
  const html = renderToStaticMarkup(createElement(SettingsBody, { searchQuery: query, onRequestLogin: () => {} }));
  return html.replace(/<h3.*?<\/h3>/gs, "").replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
}

/** Two entries stand for a whole block that has no line with their name: look for a line of it instead. */
const LINE_OF: Record<string, string> = { overrides: "No per-channel overrides yet", backup: "Back up settings" };

describe("searching Settings", () => {
  // Every word of an entry at once: only that entry matches, so another one in its group can't hide the mistake.
  for (const section of SETTINGS_SEARCH_CATALOG) {
    for (const row of section.rows) {
      it(`shows "${row.label}" in ${section.title}`, () => {
        const query = [row.label, row.hint ?? "", ...(row.choices ?? [])].join(" ");
        const search = settingsSearchHelpers(query);
        const found = section.rows.filter((r) => search.rowVisible(section.title, r.id)).map((r) => r.id);
        expect(found).toEqual([row.id]);
        expect(shownFor(query)).toContain(LINE_OF[row.id] ?? row.label);
      });
    }
  }
});
