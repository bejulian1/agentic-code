import { useId, useState, type FormEvent } from "react";
import type { Project, Thread } from "../../../shared/protocol.ts";
import { api } from "../lib/api.ts";
import type { ExtendedSettings, SettingsPatch } from "../lib/settings-compat.ts";
import { formatTimestamp } from "../lib/themes.ts";
import { ProjectIcon } from "./ProjectIcon.tsx";
import { actionError, buttonClass, dangerButtonClass, inputClass, ModalFrame, outlineButtonClass, SettingRow, SettingsCard } from "./SettingsPrimitives.tsx";

export function ThreadPreferences({ settings, busy, save }: {
  settings: ExtendedSettings; busy: boolean; save: (patch: SettingsPatch) => Promise<boolean>;
}) {
  const [name, setName] = useState("");
  const [duration, setDuration] = useState("60");
  const id = useId();
  const tags = settings.threadTagsCatalog ?? [];
  const presets = settings.snoozePresets ?? [60, 240, 1440];
  const minutes = Number(duration);
  const valid = Number.isInteger(minutes) && minutes > 0 && minutes <= 525_600 && !presets.includes(minutes);
  const tag = name.trim();
  return <>
    <SettingsCard title="Tagger" >
      <SettingRow label="Taggkatalog" stacked>
        <ul className="flex flex-wrap gap-2">{tags.map(tag => <li key={tag} className="rounded bg-raised px-2 text-sm">
          {tag} <button type="button" className={buttonClass} aria-label={`Fjern taggen ${tag}`} disabled={busy}
            onClick={() => void save({ threadTagsCatalog: tags.filter(value => value !== tag) })}>×</button>
        </li>)}</ul>
        <form className="flex flex-wrap gap-2" onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (tag && !tags.includes(tag)) void save({ threadTagsCatalog: [...tags, tag] }).then(ok => { if (ok) setName(""); });
        }}>
          <input className={inputClass} aria-label="Ny tagg" placeholder="Ny tagg" value={name} maxLength={128} onChange={event => setName(event.target.value)} />
          <button className={outlineButtonClass} disabled={busy || !tag || tags.includes(tag)}>Legg til tagg</button>
        </form>
      </SettingRow>
    </SettingsCard>
    <SettingsCard title="Slumrealternativer">
      <div data-setting="Slumrealternativer" className="grid gap-2">
        <ul>{[...presets].sort((a, b) => a - b).map(value => <li key={value} className="flex flex-wrap items-center gap-2 border-b border-border py-2 text-sm">
          <span className="flex-1">{new Intl.NumberFormat("nb-NO").format(value)} min</span>
          <span className="text-xs text-muted">{formatTimestamp(Date.now() + value * 60_000, settings.timestampFormat, true)}</span>
          <button type="button" className={buttonClass} disabled={busy} aria-label={`Fjern ${value} minutter`}
            onClick={() => void save({ snoozePresets: presets.filter(preset => preset !== value) })}>Fjern</button>
        </li>)}</ul>
        <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
          event.preventDefault();
          if (valid) void save({ snoozePresets: [...presets, minutes] });
        }}>
          <label htmlFor={id} className="t3-field">Minutter til tråden våkner
            <input id={id} type="number" min={1} max={525_600} required className={inputClass} value={duration} onChange={event => setDuration(event.target.value)} />
          </label>
          <button className={outlineButtonClass} disabled={busy || !valid}>Legg til alternativ</button>
        </form>
      </div>
    </SettingsCard>
  </>;
}

export function ArchiveSettings({ threads, projects, timestampFormat, onDataChanged }: {
  threads: readonly Thread[]; projects: readonly Project[]; timestampFormat: ExtendedSettings["timestampFormat"]; onDataChanged?: () => unknown;
}) {
  const [remove, setRemove] = useState<Thread>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const archived = threads.filter(thread => thread.archived && !hidden.has(thread.id));

  async function act(thread: Thread, deleting: boolean) {
    setPending(true);
    setError("");
    try {
      if (deleting) await api.deleteThread(thread.id);
      else await api.updateThread(thread.id, { archived: false });
      setHidden(current => new Set([...current, thread.id]));
      setRemove(undefined);
      await onDataChanged?.();
    } catch (failure) { setError(actionError(failure)); }
    finally { setPending(false); }
  }

  return <div className="t3-settings-stack" data-setting="Arkiverte tråder">
    {error && <p role="alert" className="text-danger">{error}</p>}
    {!archived.length && <p className="t3-muted">Ingen arkiverte tråder.</p>}
    {[...new Set(archived.map(thread => thread.projectId))].map(projectId => {
      const project = projects.find(({ id }) => id === projectId);
      return <SettingsCard key={projectId} title={project?.name ?? "Prosjekt"} actions={<ProjectIcon project={project} size={20} />}>
        {archived.filter(thread => thread.projectId === projectId).map(thread => <SettingRow key={thread.id} label={thread.title}
          detail={`Opprettet ${formatTimestamp(thread.createdAt, timestampFormat, true)}`}>
          <button className={outlineButtonClass} disabled={pending} onClick={() => void act(thread, false)}>Gjenopprett</button>
          <button className={buttonClass} disabled={pending || thread.running} onClick={() => setRemove(thread)}>Slett</button>
        </SettingRow>)}
      </SettingsCard>;
    })}
    {remove && <ModalFrame title="Slett arkivert tråd?" widthClass="max-w-md" onClose={() => { if (!pending) setRemove(undefined); }}>
      <div className="grid gap-3 p-5">
        <p>Tråden «{remove.title}» og meldingene slettes permanent.</p>
        {error && <p role="alert" className="text-danger">{error}</p>}
        <div className="t3-panel-actions">
          <button className={outlineButtonClass} disabled={pending} onClick={() => setRemove(undefined)}>Avbryt</button>
          <button className={dangerButtonClass} disabled={pending} onClick={() => void act(remove, true)}>Slett tråden</button>
        </div>
      </div>
    </ModalFrame>}
  </div>;
}
