import { useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { AlertTriangle, Check, ChevronDown, Copy, FileJson, Plus, RotateCcw, Search, Trash2 } from "lucide-react";
import { eventChord, type Keybindings } from "../../lib/keybindings.ts";
import type { SettingsPatch } from "../../lib/settings-compat.ts";
import {
  buttonClass, errorClass, Highlight, inputClass, ModalFrame, outlineButtonClass, primaryButtonClass, SettingsSearchContext,
} from "../SettingsPrimitives.tsx";
import {
  allConflicts, chordParts, chordText, commandV2, conflictsFor, KEYBINDING_COMMANDS_V2, KEYBINDING_GROUPS_V2,
  parseKeybindingsJson, resolveRowsV2, rowMatches, toKeybindingsJson, WHEN_OPTIONS, withAlias, withRowChange, withRowReset,
  type KeybindingRowV2,
} from "./keybindings-v2-model.ts";

export {
  KEYBINDINGS_SEARCH_ITEMS, KEYBINDING_COMMANDS_V2, NEW_COMMAND_IDS_V2, legacyOverridesV2,
  type KeybindingsSearchItem, type KeybindingCommandV2,
} from "./keybindings-v2-model.ts";

export interface KeybindingsSettingsV2Props {
  /** `settings.keybindings`; the module also stores When contexts and extra bindings here. */
  overrides?: Keybindings;
  busy: boolean;
  save: (patch: SettingsPatch) => Promise<boolean>;
}

const MODIFIER_KEYS = new Set(["Control", "Meta", "Alt", "Shift", "AltGraph", "OS"]);
const RECORD_HINT = "Bruk Ctrl/⌘ eller Alt sammen med en tast, eller en funksjonstast (F1–F12).";
const kbdClass = "inline-grid h-5 min-w-5 place-items-center rounded-[0.3rem] border border-border bg-raised px-1.5 font-sans text-[0.6875rem] font-medium leading-none text-muted";
const chipSelectClass = "cursor-pointer appearance-none [field-sizing:content] rounded-md border border-border bg-raised py-0.5 pl-2 pr-6 text-sm font-medium text-foreground hover:border-control-border";

function KeyCaps({ chord }: { chord: string }) {
  if (!chord) return <span className="text-xs text-muted">Ikke tilordnet</span>;
  return <span className="inline-flex items-center gap-1" aria-hidden="true">
    {chordParts(chord).map((part, index) => <kbd key={index} className={kbdClass}>{part}</kbd>)}
  </span>;
}

/** Focus target that turns the next key combination into a chord. Esc cancels, Backspace unbinds. */
function KeyRecorder({ label, onChord, onCancel, onUnbind, cancelOnBlur = true }: {
  label: string;
  onChord: (chord: string) => void;
  onCancel: () => void;
  onUnbind?: () => void;
  cancelOnBlur?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [hint, setHint] = useState("");
  useEffect(() => { ref.current?.focus(); }, []);

  function keyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    if (event.key === "Tab" && plain) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.nativeEvent.isComposing || MODIFIER_KEYS.has(event.key)) return;
    if (event.key === "Escape" && plain) return onCancel();
    if ((event.key === "Backspace" || event.key === "Delete") && plain && onUnbind) return onUnbind();
    const chord = eventChord(event.nativeEvent);
    if (chord) { setHint(""); onChord(chord); } else setHint(RECORD_HINT);
  }

  return <div className="grid justify-items-end gap-1">
    <div ref={ref} tabIndex={0} role="button" data-escape-scope="" aria-label={`${label}. Trykk tastekombinasjon. Esc avbryter${onUnbind ? ", Backspace fjerner tilordningen" : ""}.`}
      onKeyDown={keyDown} onBlur={() => { if (cancelOnBlur) onCancel(); }}
      className="inline-flex h-7 items-center gap-2 rounded-md border border-primary bg-background px-2.5 text-xs text-foreground outline-none ring-2 ring-primary/30">
      <span className="size-1.5 animate-pulse rounded-full bg-primary" aria-hidden="true" />
      Trykk tastekombinasjon…
    </div>
    <p className="text-[0.6875rem] text-muted" aria-live="polite">
      {hint || <>
        <kbd className={kbdClass}>Esc</kbd> avbryter{onUnbind && <> · <kbd className={kbdClass}>⌫</kbd> fjerner</>}
      </>}
    </p>
  </div>;
}

function WhenSelect({ value, label, disabled, onChange }: {
  value: string; label: string; disabled?: boolean; onChange: (value: string) => void;
}) {
  const options = WHEN_OPTIONS.includes(value) ? WHEN_OPTIONS : [...WHEN_OPTIONS, value];
  return <span className="relative inline-flex min-w-0 items-center">
    <select aria-label={`Når-kontekst for ${label}`} value={value} disabled={disabled} onChange={event => onChange(event.target.value)}
      className="max-w-full cursor-pointer appearance-none truncate rounded bg-transparent [field-sizing:content] py-0.5 pl-1 pr-5 font-mono text-[0.6875rem] text-foreground hover:bg-raised disabled:cursor-default disabled:opacity-60">
      {options.map(option => <option key={option} value={option}>{option}</option>)}
    </select>
    <ChevronDown size={12} aria-hidden="true" className="pointer-events-none absolute right-1 text-muted" />
  </span>;
}

function conflictText(chord: string, rows: readonly KeybindingRowV2[]) {
  const names = [...new Set(rows.map(row => `«${row.command.label}»`))].join(", ");
  return `${chordText(chord)} brukes allerede av ${names} i en overlappende Når-kontekst.`;
}

const NO_OVERRIDES: Keybindings = {};

export function KeybindingsSettingsV2({ overrides = NO_OVERRIDES, busy, save }: KeybindingsSettingsV2Props) {
  const outerQuery = useContext(SettingsSearchContext);
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState<string | null>(null);
  const [pending, setPending] = useState<{ key: string; chord: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [jsonOpen, setJsonOpen] = useState(false);
  const [status, setStatus] = useState("");
  const rows = useMemo(() => resolveRowsV2(overrides), [overrides]);
  const conflicts = useMemo(() => allConflicts(rows), [rows]);
  const conflicted = useMemo(() => new Set(conflicts.flatMap(conflict => conflict.rows.map(row => row.key))), [conflicts]);
  const visible = rows.filter(row => rowMatches(row, query));
  const searchId = useId();

  async function persist(next: Keybindings, done?: string) {
    const saved = await save({ keybindings: next });
    if (saved) {
      setRecording(null);
      setPending(null);
      if (done) setStatus(done);
    }
    return saved;
  }

  function captured(row: KeybindingRowV2, chord: string) {
    if (chord === row.chord) { setRecording(null); return; }
    if (conflictsFor({ key: row.key, chord, when: row.when }, rows).length) {
      setRecording(null);
      setPending({ key: row.key, chord });
      return;
    }
    void persist(withRowChange(overrides, row, { chord }), `${row.command.label}: ${chordText(chord)}`);
  }

  return <SettingsSearchContext.Provider value={query || outerQuery}>
    <div className="t3-settings-stack">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
        Gjelder for
        <span className="relative inline-flex items-center">
          <select aria-label="Prosjekter snarveiene gjelder for" className={chipSelectClass} value="all" onChange={() => undefined}
            title="Tastatursnarveier gjelder for alle prosjekter.">
            <option value="all">Alle prosjekter</option>
          </select>
          <ChevronDown size={13} aria-hidden="true" className="pointer-events-none absolute right-1.5 text-muted" />
        </span>
        på tvers av
        <span className="relative inline-flex items-center">
          <select aria-label="Miljøer snarveiene gjelder for" className={chipSelectClass} value="all" onChange={() => undefined}
            title="Tastatursnarveier gjelder for alle miljøer.">
            <option value="all">Alle miljøer</option>
          </select>
          <ChevronDown size={13} aria-hidden="true" className="pointer-events-none absolute right-1.5 text-muted" />
        </span>
      </p>

      <h3 className="text-base font-semibold">Tastatursnarveier</h3>
      <div className="t3-settings-card">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={searchId} className="sr-only">Søk i tastatursnarveier</label>
          <span className="relative flex min-w-[12rem] flex-1 items-center">
            <Search size={15} aria-hidden="true" className="pointer-events-none absolute left-2.5 text-muted" />
            <input id={searchId} type="search" placeholder="Søk i tastatursnarveier" className={`${inputClass} pl-8`}
              value={query} onChange={event => setQuery(event.target.value)} />
          </span>
          <button type="button" className={outlineButtonClass} aria-expanded={adding} disabled={busy}
            onClick={() => { setAdding(value => !value); setRecording(null); setPending(null); }}>
            <Plus size={15} aria-hidden="true" />Legg til snarvei
          </button>
          <button type="button" className={`${outlineButtonClass} px-2`} aria-label="Vis JSON" title="Vis JSON" aria-haspopup="dialog"
            onClick={() => setJsonOpen(true)}>
            <FileJson size={16} aria-hidden="true" />
          </button>
        </div>
        {adding && <AddKeybindingForm rows={rows} busy={busy} onCancel={() => setAdding(false)}
          onAdd={(commandId, chord, when) => void persist(withAlias(overrides, commandId, chord, when),
            `La til ${chordText(chord)} for ${commandV2(commandId)?.label ?? commandId}`).then(saved => { if (saved) setAdding(false); })} />}
      </div>

      {conflicts.length > 0 && <div role="alert" className="grid gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm [color:light-dark(#92400e,#fcd34d)]">
        <p className="flex items-center gap-2 font-medium">
          <AlertTriangle size={15} aria-hidden="true" />
          {conflicts.length === 1 ? "Én tastekombinasjon er i konflikt" : `${conflicts.length} tastekombinasjoner er i konflikt`}
        </p>
        <ul className="grid gap-0.5 pl-6 text-xs">
          {conflicts.map(conflict => <li key={conflict.rows.map(row => row.key).join("|")}>
            <span className="font-medium">{chordText(conflict.chord)}</span>: {conflict.rows.map(row => `${row.command.label} (${row.when})`).join(", ")}
          </li>)}
        </ul>
      </div>}

      {status && <p role="status" className="t3-save-state">{status}</p>}

      {KEYBINDING_GROUPS_V2.map((group, groupIndex) => {
        const groupRows = visible.filter(row => row.command.group === group);
        if (!groupRows.length) return null;
        return <section key={group} className="grid gap-2" data-setting={group} aria-labelledby={`${searchId}-group-${groupIndex}`}>
          <h3 id={`${searchId}-group-${groupIndex}`} className="mt-2 text-base font-semibold"><Highlight text={group} /></h3>
          <div className="overflow-hidden rounded-lg border border-border bg-background">
            {groupRows.map((row, index) => <KeybindingRow key={row.key} row={row} first={index === 0} busy={busy}
              recording={recording === row.key} pending={pending?.key === row.key ? pending.chord : undefined}
              conflicted={conflicted.has(row.key)} rows={rows}
              onRecord={() => { setRecording(row.key); setPending(null); setStatus(""); }}
              onStopRecording={() => setRecording(current => current === row.key ? null : current)}
              onDismiss={() => setPending(current => current?.key === row.key ? null : current)}
              onCaptured={chord => captured(row, chord)}
              onUnbind={() => void persist(withRowChange(overrides, row, { chord: "" }),
                row.custom ? `Fjernet ekstra snarvei for ${row.command.label}` : `${row.command.label}: ikke tilordnet`)}
              onConfirm={chord => void persist(withRowChange(overrides, row, { chord }), `${row.command.label}: ${chordText(chord)}`)}
              onWhen={when => void persist(withRowChange(overrides, row, { when }))}
              onReset={() => void persist(withRowReset(overrides, row.key), `${row.command.label} er tilbakestilt`)} />)}
          </div>
        </section>;
      })}
      {!visible.length && <p className="text-sm text-muted">Ingen snarveier samsvarer med «{query}».</p>}

      {jsonOpen && <KeybindingsJsonDialog overrides={overrides} busy={busy} onClose={() => setJsonOpen(false)}
        onApply={next => persist(next, "Snarveiene fra JSON er lagret")} />}
    </div>
  </SettingsSearchContext.Provider>;
}

function KeybindingRow({ row, first, busy, recording, pending, conflicted, rows, onRecord, onStopRecording, onDismiss, onCaptured, onUnbind, onConfirm, onWhen, onReset }: {
  row: KeybindingRowV2;
  first: boolean;
  busy: boolean;
  recording: boolean;
  pending?: string;
  conflicted: boolean;
  rows: readonly KeybindingRowV2[];
  onRecord: () => void;
  onStopRecording: () => void;
  onDismiss: () => void;
  onCaptured: (chord: string) => void;
  onUnbind: () => void;
  onConfirm: (chord: string) => void;
  onWhen: (when: string) => void;
  onReset: () => void;
}) {
  const label = row.command.label;
  const clashes = pending ? conflictsFor({ key: row.key, chord: pending, when: row.when }, rows) : [];
  const capsRef = useRef<HTMLButtonElement>(null);
  const wasRecording = useRef(recording);
  useEffect(() => {
    // Return focus to the key caps after recording, unless a conflict question took its place.
    if (wasRecording.current && !recording && !pending && document.activeElement === document.body) capsRef.current?.focus();
    wasRecording.current = recording;
  }, [recording, pending]);
  return <div className={`grid gap-2 px-4 py-3 ${first ? "" : "border-t border-border"}`} data-setting={label} data-keybinding={row.key}>
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="grid min-w-0 gap-1">
        <strong className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-foreground">
          <span className="min-w-0 truncate"><Highlight text={label} /></span>
          {row.custom && <span className="t3-tag">Egendefinert</span>}
          {conflicted && <AlertTriangle size={14} className="shrink-0 text-amber-500" aria-label="I konflikt med en annen snarvei" />}
        </strong>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
          Når <WhenSelect value={row.when} label={label} disabled={busy} onChange={onWhen} />
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {row.overridden && !row.custom && !recording && <button type="button" className="t3-icon-button" disabled={busy}
          aria-label={`Tilbakestill snarvei for ${label}`} title="Tilbakestill til standard" onClick={onReset}>
          <RotateCcw size={14} aria-hidden="true" />
        </button>}
        {row.custom && !recording && <button type="button" className="t3-icon-button" disabled={busy}
          aria-label={`Fjern ekstra snarvei for ${label}`} title="Fjern snarvei" onClick={onUnbind}>
          <Trash2 size={14} aria-hidden="true" />
        </button>}
        {recording
          ? <KeyRecorder label={`Ny snarvei for ${label}`} onChord={onCaptured} onCancel={onStopRecording} onUnbind={onUnbind} />
          : <button ref={capsRef} type="button" disabled={busy} onClick={onRecord} title="Klikk for å endre"
            aria-label={`Endre snarvei for ${label}: ${row.chord ? chordText(row.chord) : "ikke tilordnet"}`}
            className="rounded-md px-1 py-1 hover:bg-raised disabled:cursor-not-allowed disabled:opacity-60">
            <KeyCaps chord={row.chord} />
          </button>}
      </div>
    </div>
    {pending && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs [color:light-dark(#92400e,#fcd34d)]">
      <span className="flex min-w-0 items-center gap-2"><AlertTriangle size={14} aria-hidden="true" className="shrink-0" />{conflictText(pending, clashes)}</span>
      <span className="flex gap-1">
        <button type="button" className={outlineButtonClass} disabled={busy} onClick={() => onConfirm(pending)}>Bruk likevel</button>
        <button type="button" className={buttonClass} onClick={onRecord}>Velg en annen</button>
        <button type="button" className={buttonClass} autoFocus onClick={onDismiss}>Avbryt</button>
      </span>
    </div>}
  </div>;
}

function AddKeybindingForm({ rows, busy, onAdd, onCancel }: {
  rows: readonly KeybindingRowV2[];
  busy: boolean;
  onAdd: (commandId: string, chord: string, when: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [commandId, setCommandId] = useState(KEYBINDING_COMMANDS_V2[0].id);
  const command = commandV2(commandId)!;
  const [when, setWhen] = useState(command.when);
  const [chord, setChord] = useState("");
  const [recording, setRecording] = useState(false);
  const clashes = chord ? conflictsFor({ key: "", chord, when }, rows) : [];

  return <div className="grid gap-3 border-t border-border pt-3">
    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
      <label htmlFor={`${id}-command`} className="grid gap-1 text-xs text-muted">Kommando
        <select id={`${id}-command`} className={inputClass} value={commandId}
          onChange={event => { setCommandId(event.target.value); setWhen(commandV2(event.target.value)!.when); }}>
          {KEYBINDING_GROUPS_V2.map(group => <optgroup key={group} label={group}>
            {KEYBINDING_COMMANDS_V2.filter(entry => entry.group === group).map(entry =>
              <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </optgroup>)}
        </select>
      </label>
      <div className="grid gap-1 text-xs text-muted">
        <span id={`${id}-keys`}>Tastekombinasjon</span>
        {recording
          ? <KeyRecorder label={`Tastekombinasjon for ${command.label}`} cancelOnBlur={false}
            onChord={value => { setChord(value); setRecording(false); }} onCancel={() => setRecording(false)} />
          : <button type="button" aria-describedby={`${id}-keys`} onClick={() => setRecording(true)}
            className="inline-flex h-9 items-center justify-between gap-3 rounded-md border border-control-border/60 bg-background px-2.5 text-sm text-foreground hover:bg-raised">
            {chord ? <KeyCaps chord={chord} /> : <span className="text-muted">Klikk og trykk taster</span>}
          </button>}
      </div>
    </div>
    <span className="flex items-center gap-1.5 text-xs text-muted">Når <WhenSelect value={when} label="den nye snarveien" onChange={setWhen} /></span>
    {clashes.length > 0 && <p role="status" className="flex items-center gap-2 text-xs [color:light-dark(#92400e,#fcd34d)]">
      <AlertTriangle size={14} aria-hidden="true" />{conflictText(chord, clashes)}
    </p>}
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" className={buttonClass} onClick={onCancel}>Avbryt</button>
      <button type="button" className={primaryButtonClass} disabled={busy || !chord}
        onClick={() => onAdd(commandId, chord, when)}>{clashes.length ? "Legg til likevel" : "Legg til"}</button>
    </div>
  </div>;
}

function KeybindingsJsonDialog({ overrides, busy, onClose, onApply }: {
  overrides: Keybindings;
  busy: boolean;
  onClose: () => void;
  onApply: (next: Keybindings) => Promise<boolean>;
}) {
  const id = useId();
  const initial = useMemo(() => toKeybindingsJson(overrides), [overrides]);
  const [draft, setDraft] = useState(initial);
  const [copied, setCopied] = useState("");
  const parsed = useMemo(() => parseKeybindingsJson(draft, overrides), [draft, overrides]);
  const errors = parsed.ok ? [] : parsed.errors;

  async function copy() {
    try {
      await navigator.clipboard.writeText(draft);
      setCopied("Kopiert");
    } catch {
      setCopied("Kunne ikke kopiere. Marker teksten og kopier den manuelt.");
    }
  }

  return <ModalFrame title="Tastatursnarveier som JSON" onClose={onClose} widthClass="max-w-2xl">
    <div className="grid gap-3 p-5 sm:p-6">
      <p id={`${id}-help`} className="text-sm text-muted">
        Hver oppføring har <code>command</code>, <code>key</code> og <code>when</code>. Første oppføring for en kommando erstatter
        standarden, flere blir ekstra snarveier. Tom <code>key</code> fjerner tilordningen. Kommandoer som mangler, får standarden.
      </p>
      <textarea aria-label="Snarveier som JSON" aria-describedby={`${id}-help`} aria-invalid={!parsed.ok} spellCheck={false}
        data-modal-initial="" rows={18} value={draft} onChange={event => { setDraft(event.target.value); setCopied(""); }}
        className={`${inputClass} font-mono text-xs leading-5`} />
      {errors.length > 0 && <div role="alert" className={errorClass}>
        <ul className="grid gap-0.5">{errors.slice(0, 8).map(error => <li key={error}>{error}</li>)}</ul>
        {errors.length > 8 && <p>… og {errors.length - 8} til.</p>}
      </div>}
      {parsed.ok && draft !== initial && <p role="status" className="flex items-center gap-1.5 text-xs text-muted">
        <Check size={13} aria-hidden="true" />Gyldig JSON – klar til å lagres.
      </p>}
      {copied && <p role="status" className="text-xs text-muted">{copied}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex gap-1">
          <button type="button" className={buttonClass} onClick={() => void copy()}><Copy size={14} aria-hidden="true" />Kopier</button>
          <button type="button" className={buttonClass} disabled={draft === initial} onClick={() => setDraft(initial)}>Angre endringer</button>
          <button type="button" className={buttonClass} onClick={() => setDraft(toKeybindingsJson({}))}>Standardverdier</button>
        </span>
        <span className="flex gap-2">
          <button type="button" className={buttonClass} onClick={onClose}>Lukk</button>
          <button type="button" className={primaryButtonClass} disabled={busy || !parsed.ok || draft === initial}
            onClick={() => { if (parsed.ok) void onApply(parsed.overrides).then(saved => { if (saved) onClose(); }); }}>Lagre</button>
        </span>
      </div>
    </div>
  </ModalFrame>;
}
