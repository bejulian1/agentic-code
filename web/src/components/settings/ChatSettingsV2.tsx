/**
 * Innstillinger › Chat, bygget 1-til-1 etter T3 Code: Komponist, Oppfølginger, Subagenter og sidechatter,
 * Aktivitet og Skjermleser. Modulen er selvstendig, slik at SettingsModal bare trenger å rendre
 * <ChatSettingsV2 settings={settings} busy={busy} save={save} /> og bruke CHAT_SEARCH_LABELS i søket.
 *
 * Nye felt (ChatSettingsFields) er valgfrie på tråden, og hver lesing faller tilbake til standardverdien,
 * så modulen fungerer også mot en server som ennå ikke kjenner feltene.
 */
import { useContext, useId, useState } from "react";
import type { ReactNode } from "react";
import { Bell } from "lucide-react";
import type { ComposerStyle } from "../../../../shared/protocol.ts";
import { playChime, requestNotificationPermission } from "../../lib/notify.ts";
import { resolvePreferences, searchTerms, textMatches } from "../../lib/settings-compat.ts";
import type { ExtendedSettings, SettingsPatch } from "../../lib/settings-compat.ts";
import {
  Disclosure, outlineButtonClass, selectClass, SettingRow, SettingsCard, SettingsSearchContext, SwitchRow,
} from "../SettingsPrimitives.tsx";

/* ------------------------------------------------------------------------------------------------
 * Data: nye felt, standardverdier og oppløsning
 * ---------------------------------------------------------------------------------------------- */

export type SendShortcut = "enter" | "mod-enter";
export type FollowUpBehavior = "steer" | "queue";
export type SubagentOpenTarget = "side-panel" | "main-view";
export type ToolCallVisibility = "all" | "hide-successful" | "zen";
export type ScreenReaderAnnouncements = "status" | "status-and-messages" | "everything";
export type ChatPlatform = "mac" | "other";

/** Nye AppSettings-nøkler denne modulen leser og skriver. */
export interface ChatSettingsFields {
  /** Vis formatert Markdown mens du skriver. */
  richTextComposer: boolean;
  /** Ta også med ferdigheter i /-menyen. Ferdigheter vises alltid etter $. */
  showSkillsInSlashMenu: boolean;
  /** Hva en melding sendt under en kjøring gjør. Ctrl/⌘+Enter gjør det motsatte for én melding. */
  followUpBehavior: FollowUpBehavior;
  /** Hvor et vanlig klikk åpner en subagent eller sidechat. */
  subagentOpenTarget: SubagentOpenTarget;
  /** Hvor mye av agentens verktøybruk tidslinjen viser. */
  toolCallVisibility: ToolCallVisibility;
  /** Hva skjermlesere får kunngjort fra den åpne tråden. */
  screenReaderAnnouncements: ScreenReaderAnnouncements;
  /** Start vindustittelen med trådens status og navn. */
  screenReaderWindowTitle: boolean;
}

/** Alle feltene modulen viser, også de som allerede finnes i AppSettings. */
export interface ChatPreferences extends ChatSettingsFields {
  composerStyle: ComposerStyle;
  enterToSend: boolean;
  notifyOnComplete: boolean;
  autoFoldWork: boolean;
  showTokenCounts: boolean;
}

export type ChatSettings = ExtendedSettings & Partial<ChatSettingsFields>;
export type ChatSettingsPatch = SettingsPatch & Partial<ChatSettingsFields>;

export const CHAT_SETTINGS_KEYS = [
  "richTextComposer", "showSkillsInSlashMenu", "followUpBehavior", "subagentOpenTarget",
  "toolCallVisibility", "screenReaderAnnouncements", "screenReaderWindowTitle",
] as const satisfies readonly (keyof ChatSettingsFields)[];

export const CHAT_SETTINGS_DEFAULTS: ChatSettingsFields = {
  richTextComposer: true,
  showSkillsInSlashMenu: true,
  followUpBehavior: "steer",
  subagentOpenTarget: "side-panel",
  toolCallVisibility: "all",
  screenReaderAnnouncements: "status",
  screenReaderWindowTitle: false,
};

export const FOLLOW_UP_BEHAVIORS: readonly FollowUpBehavior[] = ["steer", "queue"];
export const SUBAGENT_OPEN_TARGETS: readonly SubagentOpenTarget[] = ["side-panel", "main-view"];
export const TOOL_CALL_VISIBILITIES: readonly ToolCallVisibility[] = ["all", "hide-successful", "zen"];
export const SCREEN_READER_ANNOUNCEMENTS: readonly ScreenReaderAnnouncements[] = ["status", "status-and-messages", "everything"];

const oneOf = <T extends string>(values: readonly T[], value: unknown, fallback: T): T =>
  values.includes(value as T) ? value as T : fallback;
const bool = (value: unknown, fallback: boolean) => typeof value === "boolean" ? value : fallback;

/** Hver chatinnstilling med standardverdi; ukjente verdier fra serveren faller trygt tilbake. */
export function resolveChatPreferences(settings: Partial<ChatSettings> | null | undefined): ChatPreferences {
  const s = settings ?? {};
  const d = CHAT_SETTINGS_DEFAULTS;
  const base = resolvePreferences(s);
  return {
    richTextComposer: bool(s.richTextComposer, d.richTextComposer),
    showSkillsInSlashMenu: bool(s.showSkillsInSlashMenu, d.showSkillsInSlashMenu),
    followUpBehavior: oneOf(FOLLOW_UP_BEHAVIORS, s.followUpBehavior, d.followUpBehavior),
    subagentOpenTarget: oneOf(SUBAGENT_OPEN_TARGETS, s.subagentOpenTarget, d.subagentOpenTarget),
    toolCallVisibility: oneOf(TOOL_CALL_VISIBILITIES, s.toolCallVisibility, d.toolCallVisibility),
    screenReaderAnnouncements: oneOf(SCREEN_READER_ANNOUNCEMENTS, s.screenReaderAnnouncements, d.screenReaderAnnouncements),
    screenReaderWindowTitle: bool(s.screenReaderWindowTitle, d.screenReaderWindowTitle),
    composerStyle: oneOf<ComposerStyle>(["roomy", "compact"], s.composerStyle, "roomy"),
    enterToSend: base.enterToSend,
    notifyOnComplete: base.notifyOnComplete,
    autoFoldWork: base.autoFoldWork,
    showTokenCounts: bool(s.showTokenCounts, false),
  };
}

/** Send-snarveien er en visning av enterToSend, så eksisterende lagrede valg beholdes. */
export const sendShortcutFor = (enterToSend: boolean): SendShortcut => enterToSend ? "enter" : "mod-enter";
export const enterToSendFor = (shortcut: SendShortcut): boolean => shortcut === "enter";

/** Ctrl + Enter med motsatt oppførsel gjelder bare én melding; selve valget endres ikke. */
export const oppositeFollowUp = (behavior: FollowUpBehavior): FollowUpBehavior => behavior === "steer" ? "queue" : "steer";

export function detectPlatform(): ChatPlatform {
  const nav = typeof navigator === "undefined" ? undefined
    : navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav?.userAgentData?.platform ?? nav?.platform ?? "";
  return /mac|iphone|ipad/i.test(platform) ? "mac" : "other";
}

export const modifierLabel = (platform: ChatPlatform) => platform === "mac" ? "Cmd" : "Ctrl";

/* ------------------------------------------------------------------------------------------------
 * Tekster og søk
 * ---------------------------------------------------------------------------------------------- */

export const CHAT_SECTION_TITLES = {
  composer: "Komponist",
  followUps: "Oppfølginger",
  subagents: "Subagenter og sidechatter",
  activity: "Aktivitet",
  screenReader: "Skjermleser",
} as const;
export type ChatSectionKey = keyof typeof CHAT_SECTION_TITLES;

export const CHAT_LABELS = {
  richTextComposer: "Rik tekst-komponist",
  sendShortcut: "Send-snarvei",
  advanced: "Avansert",
  showSkillsInSlashMenu: "Vis ferdigheter i /-menyen",
  composerStyle: "Komponiststil",
  notifyOnComplete: "Varsle ved fullføring",
  testSound: "Test lyd",
  followUpBehavior: "Oppfølgingsatferd",
  subagentOpenTarget: "Åpne subagenter og sidechatter i",
  toolCallVisibility: "Verktøykall i chat",
  autoFoldWork: "Fold arbeidssteg automatisk",
  showTokenCounts: "Vis token-antall per melding",
  screenReaderAnnouncements: "Skjermleser-kunngjøringer",
  screenReaderWindowTitle: "Skjermleser-vindustittel",
} as const;

export const FOLLOW_UP_OPTIONS: readonly (readonly [FollowUpBehavior, string])[] = [
  ["steer", "Styr nå (Steer)"], ["queue", "Legg i kø (Queue)"],
];
export const SUBAGENT_OPEN_OPTIONS: readonly (readonly [SubagentOpenTarget, string])[] = [
  ["side-panel", "Sidepanel"], ["main-view", "Hovedvisning"],
];
export const TOOL_CALL_OPTIONS: readonly (readonly [ToolCallVisibility, string])[] = [
  ["all", "Vis alle"], ["hide-successful", "Skjul vellykkede"], ["zen", "Zen (kun sluttsvar)"],
];
export const SCREEN_READER_OPTIONS: readonly (readonly [ScreenReaderAnnouncements, string])[] = [
  ["status", "Kun status"], ["status-and-messages", "Status og meldinger"], ["everything", "Alt"],
];
export const COMPOSER_STYLE_OPTIONS: readonly (readonly [ComposerStyle, string])[] = [
  ["roomy", "Romslig"], ["compact", "Kompakt"],
];

export function sendShortcutOptions(platform: ChatPlatform): readonly (readonly [SendShortcut, string])[] {
  return [["enter", "Enter"], ["mod-enter", `${modifierLabel(platform)}+Enter`]];
}

export const chatHelp = {
  richTextComposer: "Vis formatert Markdown mens du skriver.",
  sendShortcut: "Velg om Enter sender en melding eller setter inn en ny linje.",
  showSkillsInSlashMenu: "Ta også med ferdigheter i /-kommandomenyen. Ferdigheter vises alltid når du skriver $.",
  composerStyle: "Romslig gir skrivefeltet mer luft. Kompakt holder det lavt og tett.",
  notifyOnComplete: "Spill en lyd, og vis et systemvarsel hvis nettleseren tillater det, når en tråd blir ferdig i bakgrunnen.",
  followUpBehavior: (platform: ChatPlatform) =>
    `Legg oppfølginger i kø mens agenten kjører, eller styr pågående kjøring. Trykk ${modifierLabel(platform)} + Enter for å gjøre det motsatte for én melding.`,
  subagentOpenTarget: (platform: ChatPlatform) =>
    `Hvor et klikk åpner en subagent eller sidechat. ${modifierLabel(platform)}-klikk eller midtklikk åpner den i hovedvisningen i stedet.`,
  toolCallVisibility: "Skjul kommandoer, redigeringer og søk som agenter kjører. Skjul vellykkede beholder feil. Zen viser bare sluttsvar. Godkjenninger, spørsmål og feil vises alltid.",
  autoFoldWork: "Ferdige svar samler verktøykall og tenkning under «Jobbet i 42 s». Skru av for å vise alt utfoldet.",
  showTokenCounts: "Vis hvor mange tokens hver melding brukte.",
  screenReaderAnnouncements: "Hva en skjermleser hører fra den åpne tråden: at en kjøring starter, trenger deg og slutter. Status og meldinger legger til det agenten skriver før sluttsvaret. Alt legger til hvert steg.",
  screenReaderWindowTitle: "Start vindustittelen med trådens status, som «Trenger godkjenning», og navnet, slik at skjermlesere leser det først når du bytter app. Oppgavelinjer, delte skjermer og tidsregistrering ser den også.",
} as const;

export interface ChatSearchItem {
  /** Stabil nøkkel: innstillingsfeltet, eller en kontroll uten eget felt. */
  id: keyof ChatPreferences | "sendShortcut" | "testSound";
  label: string;
  section: ChatSectionKey;
  sectionTitle: string;
  keywords: string;
  /** Ligger under «Avansert» i Komponist. */
  advanced?: boolean;
}

const item = (id: ChatSearchItem["id"], label: string, section: ChatSectionKey, keywords: string, advanced?: boolean): ChatSearchItem =>
  ({ id, label, section, sectionTitle: CHAT_SECTION_TITLES[section], keywords, ...(advanced && { advanced }) });

/** Metadata for det globale søket i SettingsModal: én rad per synlig innstilling, i visningsrekkefølge. */
export const CHAT_SEARCH_ITEMS: readonly ChatSearchItem[] = [
  item("richTextComposer", CHAT_LABELS.richTextComposer, "composer", "markdown formatering rich text composer skrivefelt"),
  item("sendShortcut", CHAT_LABELS.sendShortcut, "composer", "enter ctrl cmd send ny linje shortcut enterToSend"),
  item("showSkillsInSlashMenu", CHAT_LABELS.showSkillsInSlashMenu, "composer", "skills ferdigheter slash kommando $ avansert", true),
  item("composerStyle", CHAT_LABELS.composerStyle, "composer", "romslig kompakt stil skrivefelt avansert", true),
  item("notifyOnComplete", CHAT_LABELS.notifyOnComplete, "composer", "varsel lyd notifikasjon ferdig avansert", true),
  item("testSound", CHAT_LABELS.testSound, "composer", "spill av lyd varsel chime avansert", true),
  item("followUpBehavior", CHAT_LABELS.followUpBehavior, "followUps", "follow-up steer queue styr kø oppfølging"),
  item("subagentOpenTarget", CHAT_LABELS.subagentOpenTarget, "subagents", "subagent sidechat side panel sidepanel hovedvisning"),
  item("toolCallVisibility", CHAT_LABELS.toolCallVisibility, "activity", "tool calls verktøy zen skjul vellykkede kommandoer"),
  item("autoFoldWork", CHAT_LABELS.autoFoldWork, "activity", "fold jobbet tidslinje arbeid"),
  item("showTokenCounts", CHAT_LABELS.showTokenCounts, "activity", "tokens tokenantall bruk"),
  item("screenReaderAnnouncements", CHAT_LABELS.screenReaderAnnouncements, "screenReader", "screen reader tilgjengelighet aria kunngjøring"),
  item("screenReaderWindowTitle", CHAT_LABELS.screenReaderWindowTitle, "screenReader", "screen reader vindustittel tittel tilgjengelighet"),
];

/** Etikettene SettingsModal kan legge i SETTINGS_SECTIONS["chat"].settings. */
export const CHAT_SEARCH_LABELS: readonly string[] = [
  ...Object.values(CHAT_SECTION_TITLES), ...CHAT_SEARCH_ITEMS.map(entry => entry.label),
];

/** Søkeord for chatseksjonen som helhet. */
export const CHAT_SEARCH_KEYWORDS = [...new Set(CHAT_SEARCH_ITEMS.flatMap(entry => entry.keywords.split(/\s+/)))].join(" ");

/** Rader som treffer søket, med seksjonsnavn og søkeord. */
export function matchChatSettings(query: string): ChatSearchItem[] {
  if (!searchTerms(query).length) return [];
  return CHAT_SEARCH_ITEMS.filter(entry => textMatches(`${entry.sectionTitle} ${entry.label} ${entry.keywords}`, query));
}

/** «Avansert» åpnes av seg selv når søket treffer noe som ligger der. */
export const advancedMatches = (query: string) => matchChatSettings(query).some(entry => entry.advanced);

/* ------------------------------------------------------------------------------------------------
 * Komponent
 * ---------------------------------------------------------------------------------------------- */

export interface ChatSettingsV2Props {
  settings: ChatSettings;
  busy: boolean;
  /** Lagrer en delvis endring. SettingsModal sin save passer direkte. */
  save: (patch: ChatSettingsPatch) => Promise<boolean>;
  /** Overstyrer plattformgjenkjenning for Ctrl/Cmd-tekster. */
  platform?: ChatPlatform;
  /** Starttilstand for «Avansert». */
  defaultAdvancedOpen?: boolean;
}

const SELECT_WIDTH = { width: "min(11rem, 100%)" } as const;
/** «Avansert» er en lav skillelinje-rad i kortet, som i T3 Code. */
const ADVANCED_TOGGLE_STYLE = { paddingBlock: ".2rem" } as const;
/** Radene under «Avansert» beholder kortets rytme og skillelinjer selv om de ligger i en egen gruppe. */
const ADVANCED_GROUP_STYLE = {
  display: "grid", gap: "inherit", marginInline: "-.35rem", paddingInline: ".35rem",
  borderTop: "1px solid var(--t3-line)",
} as const;

function SelectRow<T extends string>({ label, detail, value, options, disabled, onChange, preview }: {
  label: string; detail: ReactNode; value: T; options: readonly (readonly [T, string])[];
  disabled: boolean; onChange: (value: T) => void; preview?: boolean;
}) {
  const id = useId();
  return (
    <SettingRow label={label} detail={detail} htmlFor={`${id}-select`} id={`${id}-detail`} preview={preview}>
      <select id={`${id}-select`} className={selectClass} style={SELECT_WIDTH} value={value} disabled={disabled}
        aria-describedby={`${id}-detail`} onChange={event => onChange(event.target.value as T)}>
        {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
      </select>
    </SettingRow>
  );
}

export function ChatSettingsV2({ settings, busy, save, platform: platformOverride, defaultAdvancedOpen = false }: ChatSettingsV2Props) {
  const id = useId();
  const query = useContext(SettingsSearchContext);
  const [advancedOpen, setAdvancedOpen] = useState(defaultAdvancedOpen);
  const [soundStatus, setSoundStatus] = useState("");
  const platform = platformOverride ?? detectPlatform();
  const prefs = resolveChatPreferences(settings);
  const showAdvanced = advancedOpen || advancedMatches(query);
  const advancedId = `${id}-advanced`;

  async function toggleNotify(notifyOnComplete: boolean) {
    setSoundStatus("");
    if (notifyOnComplete) {
      await requestNotificationPermission();
      playChime();
    }
    await save({ notifyOnComplete });
  }

  return (
    <div className="t3-settings-stack" data-settings-module="chat-v2">
      <SettingsCard title={CHAT_SECTION_TITLES.composer}>
        <SwitchRow label={CHAT_LABELS.richTextComposer} detail={chatHelp.richTextComposer} checked={prefs.richTextComposer}
          disabled={busy} preview onChange={richTextComposer => void save({ richTextComposer })} />
        <SelectRow label={CHAT_LABELS.sendShortcut} detail={chatHelp.sendShortcut} disabled={busy}
          value={sendShortcutFor(prefs.enterToSend)} options={sendShortcutOptions(platform)}
          onChange={shortcut => void save({ enterToSend: enterToSendFor(shortcut) })} />
        <div className="t3-setting-row" style={ADVANCED_TOGGLE_STYLE} data-chat-advanced-toggle="">
          <Disclosure open={showAdvanced} label={CHAT_LABELS.advanced} controls={advancedId}
            onToggle={() => setAdvancedOpen(!showAdvanced)} />
        </div>
        <div id={advancedId} role="group" aria-label={CHAT_LABELS.advanced} hidden={!showAdvanced}
          style={showAdvanced ? ADVANCED_GROUP_STYLE : undefined}>
          <SwitchRow label={CHAT_LABELS.showSkillsInSlashMenu} detail={chatHelp.showSkillsInSlashMenu}
            checked={prefs.showSkillsInSlashMenu} disabled={busy}
            onChange={showSkillsInSlashMenu => void save({ showSkillsInSlashMenu })} />
          <SelectRow label={CHAT_LABELS.composerStyle} detail={chatHelp.composerStyle} disabled={busy}
            value={prefs.composerStyle} options={COMPOSER_STYLE_OPTIONS}
            onChange={composerStyle => void save({ composerStyle })} />
          <SwitchRow label={CHAT_LABELS.notifyOnComplete} detail={chatHelp.notifyOnComplete}
            checked={prefs.notifyOnComplete} disabled={busy} onChange={value => void toggleNotify(value)} />
          {prefs.notifyOnComplete && (
            <SettingRow label={CHAT_LABELS.testSound} detail={soundStatus || "Spiller av lyden slik den høres når et svar blir ferdig."}>
              <button type="button" className={outlineButtonClass} onClick={() =>
                setSoundStatus(playChime() ? "" : "Nettleseren kan ikke spille av lyd her.")}>
                <Bell size={14} aria-hidden="true" /> Spill av
              </button>
            </SettingRow>
          )}
        </div>
      </SettingsCard>

      <SettingsCard title={CHAT_SECTION_TITLES.followUps}>
        <SelectRow label={CHAT_LABELS.followUpBehavior} detail={chatHelp.followUpBehavior(platform)} disabled={busy}
          value={prefs.followUpBehavior} options={FOLLOW_UP_OPTIONS}
          onChange={followUpBehavior => void save({ followUpBehavior })} />
      </SettingsCard>

      <SettingsCard title={CHAT_SECTION_TITLES.subagents}>
        <SelectRow label={CHAT_LABELS.subagentOpenTarget} detail={chatHelp.subagentOpenTarget(platform)} disabled={busy}
          value={prefs.subagentOpenTarget} options={SUBAGENT_OPEN_OPTIONS}
          onChange={subagentOpenTarget => void save({ subagentOpenTarget })} />
      </SettingsCard>

      <SettingsCard title={CHAT_SECTION_TITLES.activity}>
        <SelectRow label={CHAT_LABELS.toolCallVisibility} detail={chatHelp.toolCallVisibility} disabled={busy}
          value={prefs.toolCallVisibility} options={TOOL_CALL_OPTIONS}
          onChange={toolCallVisibility => void save({ toolCallVisibility })} />
        <SwitchRow label={CHAT_LABELS.autoFoldWork} detail={chatHelp.autoFoldWork} checked={prefs.autoFoldWork}
          disabled={busy} onChange={autoFoldWork => void save({ autoFoldWork })} />
        <SwitchRow label={CHAT_LABELS.showTokenCounts} detail={chatHelp.showTokenCounts} checked={prefs.showTokenCounts}
          disabled={busy} onChange={showTokenCounts => void save({ showTokenCounts })} />
      </SettingsCard>

      <SettingsCard title={CHAT_SECTION_TITLES.screenReader}>
        <SelectRow label={CHAT_LABELS.screenReaderAnnouncements} detail={chatHelp.screenReaderAnnouncements} disabled={busy} preview
          value={prefs.screenReaderAnnouncements} options={SCREEN_READER_OPTIONS}
          onChange={screenReaderAnnouncements => void save({ screenReaderAnnouncements })} />
        <SwitchRow label={CHAT_LABELS.screenReaderWindowTitle} detail={chatHelp.screenReaderWindowTitle}
          checked={prefs.screenReaderWindowTitle} disabled={busy}
          onChange={screenReaderWindowTitle => void save({ screenReaderWindowTitle })} />
      </SettingsCard>
    </div>
  );
}

export default ChatSettingsV2;
