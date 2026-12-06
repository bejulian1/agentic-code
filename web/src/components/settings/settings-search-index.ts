/**
 * Global Settings search over every Settings V2 page. Each page exports the rows it renders (`*_SEARCH_ITEMS`); they are
 * merged here into the sidebar sections so `/` search reaches every setting and jumps to the matching row.
 */
import {
  rankSettings, SETTINGS_SECTIONS, withSearchItems, type SettingsSearchEntry, type SettingsSectionId,
} from "../../lib/settings-compat.ts";
import { APPEARANCE_SEARCH_ITEMS } from "./appearance-v2-model.ts";
import { CHAT_SEARCH_ITEMS, CHAT_SEARCH_LABELS } from "./ChatSettingsV2.tsx";
import { DIFFS_SEARCH_ITEMS } from "./diffs-settings-model.ts";
import { KEYBINDINGS_SEARCH_ITEMS } from "./keybindings-v2-model.ts";
import { LABS_SEARCH_ITEMS, MAINTENANCE_SEARCH_ITEMS, SCHEDULED_SEARCH_ITEMS } from "./MaintenanceLabsSettingsV2.tsx";
import { PROJECTS_SEARCH_ITEMS } from "./ProjectsSettingsV2.tsx";
import { PROVIDERS_SEARCH_ITEMS } from "./ProvidersSettingsV2.tsx";
import { SOURCE_CONTROL_SEARCH_ITEMS } from "./SourceControlSettingsV2.tsx";
import { THREADS_SEARCH_ITEMS } from "./threads-settings-model.ts";
import { WORKTREES_SEARCH_ITEMS } from "./WorktreesSettingsV2.tsx";

/** Every Settings V2 row, keyed by the sidebar section that renders it. */
export const SETTINGS_V2_SEARCH_ITEMS: Partial<Record<SettingsSectionId, readonly SettingsSearchEntry[]>> = {
  appearance: APPEARANCE_SEARCH_ITEMS,
  chat: [...CHAT_SEARCH_ITEMS, ...CHAT_SEARCH_LABELS.map((label) => ({ label }))],
  diffs: DIFFS_SEARCH_ITEMS,
  shortcuts: KEYBINDINGS_SEARCH_ITEMS,
  providers: PROVIDERS_SEARCH_ITEMS,
  threads: THREADS_SEARCH_ITEMS,
  scheduled: SCHEDULED_SEARCH_ITEMS,
  projects: PROJECTS_SEARCH_ITEMS,
  "source-control": SOURCE_CONTROL_SEARCH_ITEMS,
  worktrees: WORKTREES_SEARCH_ITEMS,
  maintenance: MAINTENANCE_SEARCH_ITEMS,
  labs: LABS_SEARCH_ITEMS,
};

/** The Settings sidebar with every V2 row searchable. */
export const SETTINGS_SECTIONS_V2 = withSearchItems(SETTINGS_SECTIONS, SETTINGS_V2_SEARCH_ITEMS);

export function rankSettingsV2(query: string) {
  return rankSettings(query, SETTINGS_SECTIONS_V2);
}
