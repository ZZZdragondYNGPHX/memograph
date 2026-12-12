import { useEffect, useMemo, useState } from 'preact/hooks';
import type { MemoGraphController, MemoGraphRuntimeState } from '../types';
import { hasOpenFocusDrawer } from './components/FocusDrawer';
import type { GraphSelection } from './components/GraphCanvas';
import { GraphSearchModal } from './components/GraphSearchModal';
import { GeneralDomainView } from './domains/general/GeneralDomainView';
import { MemoryDomainView } from './domains/memory/MemoryDomainView';
import { SimulationDomainView } from './domains/simulation/SimulationDomainView';
import { getSimulationRunAvailability, reportControllerError } from './runtimeGuards';
import { FloatingStatusLayer } from './shell/FloatingStatusLayer';
import { WorkbenchShell } from './shell/WorkbenchShell';

interface AppProps {
  controller: MemoGraphController;
}

export function App({ controller }: AppProps) {
  const [state, setState] = useState<MemoGraphRuntimeState>(() => controller.getState());
  const [selection, setSelection] = useState<GraphSelection>(null);
  const [scrubberFloor, setScrubberFloor] = useState<number | null>(null);
  const [xrayOverlay, setXrayOverlay] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  useEffect(() => {
    setState(controller.getState());
    return controller.subscribe((next) => {
      setState(next);
    });
  }, [controller]);

  // Sync theme attribute to #memograph-root so scoped CSS variables switch instantaneously
  useEffect(() => {
    const root = document.getElementById('memograph-root');
    if (root) {
      root.setAttribute('data-mg-theme', state.settings.theme);
    }
  }, [state.settings.theme]);

  // Sync workbench open state to #memograph-root so modal stacks above host floating FABs while open
  useEffect(() => {
    const root = document.getElementById('memograph-root');
    if (root) {
      root.setAttribute('data-mg-open', state.workbenchOpen ? 'true' : 'false');
    }
    return () => {
      const cleanupRoot = document.getElementById('memograph-root');
      if (cleanupRoot) {
        cleanupRoot.setAttribute('data-mg-open', 'false');
      }
    };
  }, [state.workbenchOpen]);

  // Reset local graph selection, scrubber & search modal when chat switches
  useEffect(() => {
    setSelection(null);
    setScrubberFloor(null);
    setXrayOverlay(false);
    setSearchOpen(false);
  }, [state.chatId]);

  // Reset search modal when workbench closes
  useEffect(() => {
    if (!state.workbenchOpen) {
      setSearchOpen(false);
    }
  }, [state.workbenchOpen]);

  // Keyboard shortcuts while workbench modal is open
  useEffect(() => {
    if (!state.workbenchOpen) return;
    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (target.isContentEditable) return true;
      return Boolean(target.closest('[contenteditable="true"]'));
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (e.isComposing) return;
        if (searchOpen) {
          e.preventDefault();
          setSearchOpen(false);
        } else if (
          hasOpenFocusDrawer() ||
          document.querySelector('#memograph-root [data-mg-focus-drawer="true"]')
        ) {
          // FocusDrawer captures Escape and closes itself; never close the workbench
          return;
        } else if (selection) {
          e.preventDefault();
          setSelection(null);
        } else {
          controller.closeWorkbench();
        }
        return;
      }

      if (!isEditableTarget(e.target)) {
        if (
          (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) ||
          ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')
        ) {
          e.preventDefault();
          setSearchOpen(true);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [state.workbenchOpen, searchOpen, selection, controller]);

  const latestExtractableFloor = useMemo(() => {
    for (let i = state.chronicle.length - 1; i >= 0; i -= 1) {
      const item = state.chronicle[i];
      if (
        (item.role !== 'user' || state.settings.trigger.extractUserFloors) &&
        (item.floorId !== 0 || state.settings.truncation.includeFloor0InGraph)
      ) {
        return item.floorId;
      }
    }
    return null;
  }, [
    state.chronicle,
    state.settings.trigger.extractUserFloors,
    state.settings.truncation.includeFloor0InGraph,
  ]);

  const hasExtractPreset = Boolean(
    state.settings.activeExtractPresetId &&
      state.settings.llmPresets.some((p) => p.id === state.settings.activeExtractPresetId),
  );

  const devLogAlerts = useMemo(() => {
    let errors = 0;
    let warns = 0;
    for (const entry of state.devLogs) {
      if (entry.level === 'error') errors += 1;
      else if (entry.level === 'warn') warns += 1;
    }
    return { errors, warns, total: errors + warns };
  }, [state.devLogs]);

  const handleExtractLatest = () => {
    if (!state.settings.enabled || latestExtractableFloor === null) return;
    void controller.extractFloor(latestExtractableFloor).catch((err) => {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      reportControllerError(controller, err);
    });
  };

  const handleRunSimulationStep = () => {
    if (!getSimulationRunAvailability(state).canRunSim) return;
    void controller.runSimulationStep({ mode: 'ripple' }).catch((err) => {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      reportControllerError(controller, err);
    });
  };

  const handleToggleTheme = () => {
    void controller.updateSettings((prev) => ({
      ...prev,
      theme: prev.theme === 'warm_parchment' ? 'night_study' : 'warm_parchment',
    }));
  };

  const handleInspectRecallInAtlas = () => {
    setXrayOverlay(true);
    setScrubberFloor(null);
    controller.setMemoryTab('atlas');
  };

  const handleSelectSearchResult = (sel: GraphSelection) => {
    if (!sel) return;
    controller.setMemoryTab('atlas');
    if (scrubberFloor !== null && state.projectedGraph) {
      if (sel.kind === 'event') {
        const ev = state.projectedGraph.events.get(sel.id);
        if (ev && ev.floorId > scrubberFloor) {
          setScrubberFloor(null);
        }
      } else if (sel.kind === 'entity') {
        const ent = state.projectedGraph.entities.get(sel.id);
        if (ent && ent.firstFloor > scrubberFloor) {
          setScrubberFloor(null);
        }
      }
    }
    setSelection(sel);
    setSearchOpen(false);
  };

  return (
    <>
      <FloatingStatusLayer
        workbenchOpen={state.workbenchOpen}
        activeJobs={state.activeJobs}
        simulationJob={state.simulationJob}
        toasts={state.toasts}
        controller={controller}
      />

      {state.workbenchOpen && (
        <WorkbenchShell
          state={state}
          controller={controller}
          latestExtractableFloor={latestExtractableFloor}
          searchOpen={searchOpen}
          devLogAlerts={devLogAlerts}
          onExtractLatest={handleExtractLatest}
          onRunSimulationStep={handleRunSimulationStep}
          onToggleSearch={() => setSearchOpen((prev) => !prev)}
          onToggleTheme={handleToggleTheme}
          onOpenLogs={() => controller.setGeneralTab('logs')}
        >
          {state.activeDomain === 'memory' && (
            <MemoryDomainView
              state={state}
              controller={controller}
              selection={selection}
              onSelect={setSelection}
              scrubberFloor={scrubberFloor}
              onScrubberFloorChange={setScrubberFloor}
              xrayOverlay={xrayOverlay}
              onToggleXrayOverlay={() => setXrayOverlay((v) => !v)}
              onInspectRecallInAtlas={handleInspectRecallInAtlas}
              hasExtractPreset={hasExtractPreset}
              onExtractLatest={handleExtractLatest}
            />
          )}

          {state.activeDomain === 'simulation' && (
            <SimulationDomainView state={state} controller={controller} />
          )}

          {state.activeDomain === 'general' && (
            <GeneralDomainView state={state} controller={controller} />
          )}

          <GraphSearchModal
            open={searchOpen}
            chatId={state.chatId}
            graph={state.projectedGraph}
            controller={controller}
            onSelect={handleSelectSearchResult}
            onClose={() => setSearchOpen(false)}
          />
        </WorkbenchShell>
      )}
    </>
  );
}
