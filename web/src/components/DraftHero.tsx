import { ArrowRight } from "lucide-react";
import { useAppStore } from "../state/store.tsx";

interface DraftHeroProps {
  onOpenSetup: (agentId?: string) => void;
  /** Opens the keyboard-driven project picker («Velg prosjekt»). */
  onOpenProjectPicker: () => void;
}

/** True when at least one real agent (not the local demo) can take a turn. */
export function hasRealReadyAgent(agents: readonly { id: string }[]) {
  return agents.some(({ id }) => id !== "demo");
}

/**
 * The calm new-thread hero: «Hva skal vi jobbe med?» with the project as a quiet underlined link that opens the
 * project picker, directly above the composer. A compact setup link shows only while no real agent is ready.
 */
export function DraftHero({ onOpenSetup, onOpenProjectPicker }: DraftHeroProps) {
  const store = useAppStore();
  const { project, readyAgents, loading, data, error, refresh } = store;

  if (loading) {
    return <div role="status" className="grid min-h-36 place-items-center text-sm text-muted">Laster arbeidsområdet …</div>;
  }

  if (!data && error) {
    return <div className="grid min-h-36 place-content-center justify-items-center gap-2 px-4 text-center text-sm">
      <p role="alert">Kunne ikke laste arbeidsområdet. {error}</p>
      <button type="button" className="rounded-md border border-border px-2.5 py-1 text-muted hover:bg-hover hover:text-foreground"
        onClick={() => { void refresh(); }}>Prøv igjen</button>
    </div>;
  }

  return (
    <section aria-labelledby="draft-heading" className="mx-auto mb-5 grid w-full max-w-3xl justify-items-center gap-2.5 px-5 text-center">
      <h1 id="draft-heading" className="text-[1.65rem] font-normal tracking-tight text-foreground sm:text-[1.875rem]">
        Hva skal vi jobbe med?
      </h1>
      <button type="button" data-project-picker onClick={onOpenProjectPicker}
        title={project ? `${project.path} · bytt prosjekt` : "Velg prosjekt"} aria-haspopup="dialog"
        className="max-w-[min(32rem,100%)] truncate rounded-sm text-[0.875rem] text-foreground/90 underline decoration-foreground/45 underline-offset-[5px] hover:text-foreground hover:decoration-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        {project?.name ?? "Velg prosjekt"}
      </button>
      {!hasRealReadyAgent(readyAgents) && (
        <button type="button" onClick={() => onOpenSetup()}
          className="mt-1 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[0.78125rem] text-muted hover:bg-hover hover:text-foreground">
          Sett opp en agent for å komme i gang <ArrowRight size={13} aria-hidden="true" />
        </button>
      )}
    </section>
  );
}
