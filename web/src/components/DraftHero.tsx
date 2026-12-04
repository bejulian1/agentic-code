import { useState } from "react";
import { ArrowRight, ChevronRight, Folder, GitBranch, HardDrive, SquareTerminal } from "lucide-react";
import { splitAgentsByTier } from "../../../shared/agents.ts";
import type { Project } from "../../../shared/protocol.ts";
import { useAppStore } from "../state/store.tsx";
import { AgentBrandIcon } from "./BrandIcons.tsx";

interface DraftHeroProps {
  onOpenSetup: (agentId?: string) => void;
  onOpenProjectSettings?: (project: Project) => void;
  onOpenProjects?: () => void;
}

const chip = "inline-flex min-h-8 items-center gap-1.5 whitespace-nowrap rounded-full border border-border px-2.5 text-xs font-medium text-muted hover:bg-raised hover:text-foreground aria-pressed:border-accent/50 aria-pressed:bg-accent/10 aria-pressed:text-foreground";

export function DraftHero({ onOpenSetup, onOpenProjectSettings, onOpenProjects }: DraftHeroProps) {
  const store = useAppStore();
  const { project, readyAgents, agents, catalog, agentId, workspaceMode, draftOptions, patchDraft, chooseModel, loading, data, error, refresh } = store;
  const [showMore, setShowMore] = useState(false);
  const hasReady = readyAgents.length > 0;
  const { primary, extra } = splitAgentsByTier(catalog.filter(({ id }) => id !== "demo"));

  function agentSetupRows(rows: typeof primary) {
    return rows.map((agent) => {
      const status = agents.find(({ id }) => id === agent.id);
      const setup = status?.authenticated ? "Må aktiveres" : status?.installed ? "Krever innlogging" : "Ikke installert";
      return (
        <button key={agent.id} type="button" onClick={() => onOpenSetup(agent.id)}
          className="flex min-w-0 items-center gap-2 rounded-lg border border-border px-3 py-2 text-left hover:bg-raised">
          <AgentBrandIcon brand={agent.brand} size={17} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-medium">{agent.name}</span>
            <span className="block truncate text-[11px] text-muted">{setup}</span>
          </span>
          <ChevronRight size={13} aria-hidden="true" className="shrink-0 text-muted" />
        </button>
      );
    });
  }

  const projectPill = project && (
    <>
      <Folder size={14} aria-hidden="true" className="shrink-0" />
      <span className="truncate">{project.name}</span>
    </>
  );

  if (loading) {
    return <div role="status" className="grid min-h-36 place-items-center text-sm text-muted">Laster arbeidsområdet …</div>;
  }

  if (!data && error) {
    return <div className="grid min-h-36 place-content-center justify-items-center gap-2 px-4 text-center text-sm">
      <p role="alert">Kunne ikke laste arbeidsområdet. {error}</p>
      <button type="button" className={chip} onClick={() => { void refresh(); }}>Prøv igjen</button>
    </div>;
  }

  return (
    <section aria-labelledby="draft-heading" className="mx-auto mb-4 w-full max-w-3xl px-5">
      <h1 id="draft-heading" className="mb-4 text-center text-2xl font-semibold tracking-tight sm:text-3xl">
        {hasReady ? "Hva vil du jobbe med?" : "Sett opp en agent"}
      </h1>
      {hasReady ? (
        <div className="grid gap-2">
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            {project ? (onOpenProjectSettings
              ? <button type="button" title={`Innstillinger for ${project.name}`} onClick={() => onOpenProjectSettings(project)}
                className={`${chip} min-w-0 max-w-44`}>{projectPill}</button>
              : <span title={project.name} className={`${chip} min-w-0 max-w-44 bg-raised`}>{projectPill}</span>
            ) : onOpenProjects ? (
              <button type="button" onClick={onOpenProjects} className={chip}><Folder size={14} aria-hidden="true" /> Velg prosjekt</button>
            ) : <p className="text-sm text-muted">Legg til et prosjekt for å starte en tråd.</p>}
            <div role="group" aria-label="Arbeidsområde" className="inline-flex gap-0.5 rounded-lg bg-raised p-0.5">
              <button type="button" aria-pressed={workspaceMode === "local"}
                onClick={() => patchDraft({ workspaceMode: "local" })}
                className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs text-muted hover:text-foreground aria-pressed:bg-surface aria-pressed:text-foreground">
                <HardDrive size={13} aria-hidden="true" /> Lokalt
              </button>
              <button type="button" aria-pressed={workspaceMode === "worktree"}
                onClick={() => patchDraft({ workspaceMode: "worktree" })}
                className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs text-muted hover:text-foreground aria-pressed:bg-surface aria-pressed:text-foreground">
                <GitBranch size={13} aria-hidden="true" /> Arbeidstre
              </button>
            </div>
            {workspaceMode === "worktree" && (
              <input value={draftOptions.branch} onChange={(event) => patchDraft({ branch: event.target.value })}
                aria-label="Grennavn (valgfritt)" placeholder="f.eks. feat/min-oppgave" spellCheck={false}
                className="h-8 w-44 rounded-lg border border-border bg-surface px-2.5 font-mono text-xs placeholder:text-muted" />
            )}
          </div>
          <div className="flex min-w-0 items-center justify-center gap-2">
            <div role="group" aria-label="Klare agenter" className="flex min-w-0 gap-1.5 overflow-x-auto p-1">
              {readyAgents.map((agent) => (
                <button key={agent.id} type="button" className={`${chip} shrink-0`} aria-pressed={agent.id === agentId}
                  onClick={() => {
                    if (agent.id !== agentId) void chooseModel(agent.id, null).catch(store.reportError);
                  }}>
                  <AgentBrandIcon brand={agent.brand} size={15} /> {agent.name}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => onOpenSetup()}
              className="shrink-0 rounded px-1 py-1 text-xs text-muted underline-offset-4 hover:text-foreground hover:underline">
              Sett opp flere…
            </button>
          </div>
        </div>
      ) : (
        <div className="mx-auto w-full max-w-lg">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{agentSetupRows(primary)}</div>
          {extra.length > 0 && (
            <>
              <button type="button" aria-expanded={showMore} aria-controls="draft-extra-agents" onClick={() => setShowMore(!showMore)}
                className="my-2 inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted hover:bg-raised hover:text-foreground">
                <ChevronRight size={13} aria-hidden="true" className={showMore ? "rotate-90" : ""} /> Flere agenter ({extra.length})
              </button>
              {showMore && <div id="draft-extra-agents" className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {agentSetupRows(extra)}
              </div>}
            </>
          )}
          <div className="mt-2 flex justify-center">
            <button type="button" onClick={() => onOpenSetup()}
              className="inline-flex items-center gap-2 rounded-lg bg-accent px-3.5 py-2.5 text-sm font-semibold text-on-accent hover:opacity-90">
              <SquareTerminal size={15} aria-hidden="true" /> Åpne oppsettveiviseren <ArrowRight size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
