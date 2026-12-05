import { useState } from "react";
import { bindingFor, COMMANDS, conflictFor, eventChord, keyLabel, type CommandId, type Keybindings } from "../lib/keybindings.ts";
import { textMatches, type SettingsPatch } from "../lib/settings-compat.ts";
import { buttonClass, inputClass, outlineButtonClass, SettingRow, SettingsCard } from "./SettingsPrimitives.tsx";

export function KeybindingsSettings({ overrides = {}, busy, save }: {
  overrides?: Keybindings; busy: boolean; save: (patch: SettingsPatch) => Promise<boolean>;
}) {
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState<CommandId | null>(null);
  const [chord, setChord] = useState<string | undefined>();
  const [feedback, setFeedback] = useState("");
  const conflict = recording && chord && conflictFor(recording, chord, overrides);
  const groups = [...new Set(COMMANDS.map(command => command.group))];
  const visible = COMMANDS.filter(command => !query.trim() || textMatches(`${command.label} ${command.group} ${keyLabel(bindingFor(command, overrides))}`, query));

  async function update(id: CommandId, value?: string) {
    const keybindings = { ...overrides };
    if (value === undefined) {
      const command = COMMANDS.find(entry => entry.id === id)!;
      const conflict = conflictFor(id, command.keys, overrides);
      if (conflict) {
        setRecording(id);
        setChord(command.keys);
        setFeedback("");
        return;
      }
      delete keybindings[id];
    }
    else keybindings[id] = value;
    if (await save({ keybindings })) setRecording(null);
  }

  return <div className="t3-settings-stack">
    <div className="flex flex-wrap gap-2">
      <input aria-label="Søk etter tastekombinasjoner" placeholder="Søk etter tastekombinasjoner" className={inputClass}
        value={query} onChange={event => setQuery(event.target.value)} />
      <button type="button" className={outlineButtonClass} disabled={busy || !Object.keys(overrides).length}
        onClick={() => void save({ keybindings: {} }).then(saved => { if (saved) setRecording(null); })}>Tilbakestill snarveier</button>
    </div>
    {groups.map(group => {
      const commands = visible.filter(command => command.group === group);
      if (!commands.length) return null;
      return <SettingsCard key={group} title={group}>
        {commands.map(command => {
          const binding = bindingFor(command, overrides);
          return <SettingRow key={command.id} label={command.label}>
            {recording === command.id ? <div className="grid gap-2" data-escape-scope="">
              <input autoFocus readOnly className={inputClass} aria-label={`Ta opp snarvei for ${command.label}`}
                placeholder="Trykk en tastekombinasjon" value={chord ? keyLabel(chord) : ""}
                onKeyDown={event => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setRecording(null);
                    return;
                  }
                  if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) return;
                  event.preventDefault();
                  const value = eventChord(event.nativeEvent);
                  if (value) { setChord(value); setFeedback(""); }
                  else if (!["Control", "Meta", "Alt", "Shift"].includes(event.key)) setFeedback("Bruk en valgtast eller en funksjonstast.");
                }} />
              {(conflict || feedback) && <p role="status" className="text-xs text-warning">{conflict ? `Brukes allerede av «${conflict.label}».` : feedback}</p>}
              <div className="flex flex-wrap gap-1">
                <button type="button" className={outlineButtonClass} disabled={busy || !chord || !!conflict}
                  onClick={() => void update(command.id, chord)}>Lagre</button>
                <button type="button" className={buttonClass} onClick={() => setRecording(null)}>Avbryt</button>
                <button type="button" className={buttonClass} disabled={busy} onClick={() => void update(command.id, "")}>Fjern tilordning</button>
              </div>
            </div> : <>
              <button type="button" className={outlineButtonClass} aria-label={`Endre snarvei for ${command.label}`} disabled={busy}
                onClick={() => { setRecording(command.id); setChord(undefined); setFeedback(""); }}>
                {binding ? <kbd>{keyLabel(binding)}</kbd> : "Ikke tilordnet"}
              </button>
              {Object.hasOwn(overrides, command.id) && <button type="button" className={buttonClass} disabled={busy}
                aria-label={`Tilbakestill snarvei for ${command.label}`} onClick={() => void update(command.id)}>Tilbakestill</button>}
            </>}
          </SettingRow>;
        })}
      </SettingsCard>;
    })}
    {!visible.length && <p className="text-sm text-muted">Ingen snarveier samsvarer med søket.</p>}
  </div>;
}
