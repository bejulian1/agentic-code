import { useState } from "react";
import { ArrowRight, ArrowUpRight, ChevronRight, Folder, SquareTerminal } from "lucide-react";
import { splitAgentsByTier } from "../../../shared/agents.ts";
import type { Project } from "../../../shared/protocol.ts";
import { useAppStore } from "../state/store.tsx";
import { AgentBrandIcon } from "./BrandIcons.tsx";
import { ProjectIcon } from "./ProjectIcon.tsx";

interface DraftHeroProps {
  onOpenSetup: (agentId?: string) => void;
  onOpenProjectSettings?: (project: Project) => void;
  onOpenProjects?: () => void;
}

export const QUICK_PROMPTS = [
  "Forklar hvordan prosjektet er bygd opp",
  "Finn og rett feilene i testene",
  "Gå gjennom de siste endringene mine",
  "Foreslå en liten forbedring jeg kan gjøre i dag",
] as const;

const quiet = "inline-flex min-h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-[0.78125rem] text-muted hover:bg-hover hover:text-foreground";

export function DraftHero({ onOpenSetup, onOpenProjectSettings, onOpenProjects }: DraftHeroProps) {
  const store = useAppStore();
  const { project, readyAgents, agents, catalog, agentId, chooseModel, draftText, setDraftText, loading, data, error, refresh } = store;
  const [showMore, setShowMore] = useState(false);
  const hasReady = readyAgents.length > 0;
  const { primary, extra } = splitAgentsByTier(catalog.filter(({ id }) => id !== "demo"));

  function applyPrompt(text: string) {
    setDraftText(draftText.trim() ? `${draftText.trimEnd()}\n\n${text}` : text);
    requestAnimationFrame(() => {
      const input = document.querySelector<HTMLTextAreaElement>("[data-composer-input]");
      input?.focus({ preventScroll: true });
      input?.setSelectionRange(input.value.length, input.value.length);
    });
  }

  function agentSetupRows(rows: typeof primary) {
    return rows.map((agent) => {
      const status = agents.find(({ id }) => id === agent.id);
      const setup = status?.authenticated ? "Må aktiveres" : status?.installed ? "Krever innlogging" : "Ikke installert";
      return (
        <button key={agent.id} type="button" onClick={() => onOpenSetup(agent.id)}
          className="flex min-w-0 items-center gap-2.5 rounded-lg px-3 py-2 text-left hover:bg-hover">
          <AgentBrandIcon brand={agent.brand} size={17} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[0.8125rem] font-medium">{agent.name}</span>
            <span className="block truncate text-[0.71875rem] text-faint">{setup}</span>
          </span>
          <ChevronRight size={13} aria-hidden="true" className="shrink-0 text-faint" />
        </button>
      );
    });
  }

  if (loading) {
    return <div role="status" className="grid min-h-36 place-items-center text-sm text-muted">Laster arbeidsområdet …</div>;
  }

  if (!data && error) {
    return <div className="grid min-h-36 place-content-center justify-items-center gap-2 px-4 text-center text-sm">
      <p role="alert">Kunne ikke laste arbeidsområdet. {error}</p>
      <button type="button" className={`${quiet} border border-border`} onClick={() => { void refresh(); }}>Prøv igjen</button>
    </div>;
  }

  return (
    <section aria-labelledby="draft-heading" className="mx-auto mb-6 w-full max-w-3xl px-5">
      <div className="mb-5 flex flex-wrap items-center justify-center gap-1">
        {project ? (onOpenProjectSettings
          ? <button type="button" title={`Innstillinger for ${project.name}`} onClick={() => onOpenProjectSettings(project)}
            className={`${quiet} max-w-56`}><ProjectIcon project={project} size={15} /><span className="truncate">{project.name}</span></button>
          : <span title={project.name} className={`${quiet} max-w-56`}><ProjectIcon project={project} size={15} /><span className="truncate">{project.name}</span></span>
        ) : onOpenProjects ? (
          <button type="button" onClick={onOpenProjects} className={quiet}><Folder size={14} aria-hidden="true" /> Velg prosjekt</button>
        ) : null}
        {hasReady && <>
          <span aria-hidden="true" className="text-faint">·</span>
          <div role="group" aria-label="Klare agenter" className="flex min-w-0 items-center gap-0.5">
            {readyAgents.map((agent) => (
              <button key={agent.id} type="button" aria-pressed={agent.id === agentId} title={agent.name} aria-label={agent.name}
                onClick={() => { if (agent.id !== agentId) void chooseModel(agent.id, null).catch(store.reportError); }}
                className="inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 text-[0.78125rem] text-muted opacity-60 hover:bg-hover hover:opacity-100 aria-pressed:text-foreground aria-pressed:opacity-100">
                <AgentBrandIcon brand={agent.brand} size={15} />
                {agent.id === agentId && <span>{agent.name}</span>}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => onOpenSetup()} className={quiet}>Flere…</button>
        </>}
      </div>
      <h1 id="draft-heading" className="mb-6 text-center text-[1.65rem] font-semibold tracking-tight text-foreground sm:text-3xl">
        {hasReady ? "Hva skal vi bygge?" : "Sett opp en agent"}
      </h1>
      {hasReady ? (
        project && (
          <ul aria-label="Forslag" className="mx-auto grid max-w-xl gap-px sm:grid-cols-2">
            {QUICK_PROMPTS.map((prompt) => (
              <li key={prompt}>
                <button type="button" onClick={() => applyPrompt(prompt)}
                  className="group flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[0.8125rem] text-muted hover:bg-hover hover:text-foreground">
                  <span className="min-w-0 flex-1 truncate">{prompt}</span>
                  <ArrowUpRight size={13} aria-hidden="true" className="shrink-0 opacity-0 transition-opacity group-hover:opacity-70" />
                </button>
              </li>
            ))}
          </ul>
        )
      ) : (
        <div className="mx-auto w-full max-w-lg">
          <div className="grid grid-cols-2 gap-1 sm:grid-cols-3">{agentSetupRows(primary)}</div>
          {extra.length > 0 && (
            <>
              <button type="button" aria-expanded={showMore} aria-controls="draft-extra-agents" onClick={() => setShowMore(!showMore)}
                className={`${quiet} my-2`}>
                <ChevronRight size={13} aria-hidden="true" className={showMore ? "rotate-90" : ""} /> Flere agenter ({extra.length})
              </button>
              {showMore && <div id="draft-extra-agents" className="mb-4 grid grid-cols-2 gap-1 sm:grid-cols-3">
                {agentSetupRows(extra)}
              </div>}
            </>
          )}
          <div className="mt-3 flex justify-center">
            <button type="button" onClick={() => onOpenSetup()}
              className="inline-flex items-center gap-2 rounded-full bg-primary px-4 py-2 text-[0.8125rem] font-medium text-on-accent hover:bg-primary-hover">
              <SquareTerminal size={14} aria-hidden="true" /> Åpne oppsettveiviseren <ArrowRight size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
