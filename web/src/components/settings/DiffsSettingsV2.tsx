import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import type { ExtendedSettings, SettingsPatch } from "../../lib/settings-compat.ts";
import { Highlight, SettingRow, SettingsCard, SwitchRow, selectClass } from "../SettingsPrimitives.tsx";
import {
  DIFF_FILE_STATE_OPTIONS, DIFF_LAYOUT_OPTIONS, DIFF_PALETTES, DIFFS_SEARCH_ITEMS, diffPalette, resolveDiffSettings,
} from "./diffs-settings-model.ts";
import type { DiffColorScheme, DiffPalette, DiffSettingsFields, DiffSettingsPatch, DiffsSearchItem } from "./diffs-settings-model.ts";

export * from "./diffs-settings-model.ts";

export interface DiffsSettingsV2Props {
  /** Current settings; the new diff and PR keys may be missing on an older server. */
  settings: ExtendedSettings & Partial<DiffSettingsFields>;
  busy: boolean;
  /** Same `save` the settings modal passes to other pages; resolves false when saving failed. */
  save: (patch: SettingsPatch & DiffSettingsPatch) => Promise<boolean>;
}

type SwitchKey = "diffIgnoreWhitespace" | "diffWordWrap" | "diffHideTestFiles" | "prAutoOpenPanels" | "prOpenInApp";
const CONTROL_WIDTH = { width: "10.5rem" } as const;
const item = (key: DiffsSearchItem["key"]) => DIFFS_SEARCH_ITEMS.find((entry) => entry.key === key)!;

/** «Diff og pull requests», laid out one-to-one with T3 Code's Diffs & pull requests page. */
export function DiffsSettingsV2({ settings, busy, save }: DiffsSettingsV2Props) {
  const values = resolveDiffSettings(settings);
  const layoutId = useId();
  const fileStateId = useId();
  const layout = item("diffLayout");
  const fileState = item("diffDefaultFileState");
  const colors = item("diffColorScheme");
  const switchRow = (key: SwitchKey) => {
    const { label, detail } = item(key);
    return <SwitchRow key={key} label={label} detail={detail} checked={values[key]} disabled={busy}
      onChange={(checked) => void save({ [key]: checked })} />;
  };

  return (
    <div className="t3-settings-stack" data-settings-page="diffs">
      <DiffsGroup title="Diff">
        <SettingRow label={layout.label} detail={layout.detail} htmlFor={layoutId}>
          <select id={layoutId} className={selectClass} style={CONTROL_WIDTH} disabled={busy} value={values.diffLayout}
            onChange={(event) => void save({ diffLayout: event.target.value as DiffSettingsFields["diffLayout"] })}>
            {DIFF_LAYOUT_OPTIONS.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
          </select>
        </SettingRow>
        {switchRow("diffIgnoreWhitespace")}
        <SettingRow label={fileState.label} detail={fileState.detail} htmlFor={fileStateId}>
          <select id={fileStateId} className={selectClass} style={CONTROL_WIDTH} disabled={busy} value={values.diffDefaultFileState}
            onChange={(event) => void save({ diffDefaultFileState: event.target.value as DiffSettingsFields["diffDefaultFileState"] })}>
            {DIFF_FILE_STATE_OPTIONS.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
          </select>
        </SettingRow>
        <SettingRow label={colors.label} detail={colors.detail}>
          <DiffColorSelect label={colors.label} value={values.diffColorScheme} disabled={busy}
            onChange={(diffColorScheme) => void save({ diffColorScheme })} />
        </SettingRow>
        {switchRow("diffWordWrap")}
        {switchRow("diffHideTestFiles")}
      </DiffsGroup>
      <DiffsGroup title="Pull requests">
        {switchRow("prAutoOpenPanels")}
        {switchRow("prOpenInApp")}
      </DiffsGroup>
    </div>
  );
}

/** Group heading above the card, as in T3 Code, with the rows inside one bordered card. */
function DiffsGroup({ title, children }: { title: string; children: ReactNode }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="grid gap-2" data-setting={title}>
      <h3 id={headingId} className="px-1 text-base font-semibold text-foreground"><Highlight text={title} /></h3>
      <SettingsCard>{children}</SettingsCard>
    </section>
  );
}

function PaletteDots({ palette }: { palette: DiffPalette }) {
  return (
    <span aria-hidden="true" className="inline-flex shrink-0 items-center gap-1">
      {palette.swatches.map((color, index) => <span key={index} className="size-2 rounded-full" style={{ background: color }} />)}
    </span>
  );
}

/** A select whose options show the two diff colours; native <option> cannot render swatches. */
export function DiffColorSelect({ label, value, disabled, onChange }: {
  label: string; value: DiffColorScheme; disabled?: boolean; onChange: (value: DiffColorScheme) => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const current = diffPalette(value);
  const selectedIndex = Math.max(0, DIFF_PALETTES.findIndex(({ id }) => id === current.id));

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  function show(index = selectedIndex) {
    setActive(index);
    setOpen(true);
  }

  function choose(index: number) {
    const palette = DIFF_PALETTES[index];
    setOpen(false);
    buttonRef.current?.focus();
    if (palette && palette.id !== current.id) onChange(palette.id);
  }

  function onKeyDown(event: ReactKeyboardEvent) {
    const last = DIFF_PALETTES.length - 1;
    const move = (index: number) => {
      event.preventDefault();
      if (open) setActive(index);
      else show(index);
    };
    switch (event.key) {
      case "ArrowDown": return move(open ? Math.min(last, active + 1) : selectedIndex);
      case "ArrowUp": return move(open ? Math.max(0, active - 1) : selectedIndex);
      case "Home": return open ? move(0) : undefined;
      case "End": return open ? move(last) : undefined;
      case "Enter":
      case " ":
        event.preventDefault();
        return open ? choose(active) : show();
      case "Escape":
        if (!open) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        return;
      case "Tab":
        setOpen(false);
    }
  }

  return (
    <div ref={rootRef} className="relative" style={CONTROL_WIDTH} data-escape-scope={open || undefined}>
      <button ref={buttonRef} type="button" role="combobox" aria-label={label} aria-haspopup="listbox" aria-expanded={open}
        aria-controls={listId} aria-activedescendant={open ? `${listId}-${DIFF_PALETTES[active]?.id}` : undefined}
        disabled={disabled} onClick={() => (open ? setOpen(false) : show())} onKeyDown={onKeyDown}
        className={`${selectClass} flex items-center gap-2 text-left`}>
        <PaletteDots palette={current} />
        <span className="min-w-0 flex-1 truncate">{current.label}</span>
        <ChevronDown size={14} aria-hidden="true" className="shrink-0 text-muted" />
      </button>
      <ul id={listId} role="listbox" aria-label={label} hidden={!open}
        className="absolute right-0 z-20 mt-1 grid w-full min-w-max gap-0.5 rounded-md border border-border bg-surface p-1 shadow-lg">
        {DIFF_PALETTES.map((palette, index) => {
          const selected = palette.id === current.id;
          return (
            <li key={palette.id} id={`${listId}-${palette.id}`} role="option" aria-selected={selected}
              data-active={index === active || undefined}
              onPointerEnter={() => setActive(index)}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => choose(index)}
              className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm text-foreground data-[active]:bg-raised">
              <PaletteDots palette={palette} />
              <span className="flex-1">{palette.label}</span>
              <Check size={14} aria-hidden="true" className={selected ? "shrink-0" : "invisible shrink-0"} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
