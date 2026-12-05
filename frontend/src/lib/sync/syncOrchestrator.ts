export type SyncPhase = "critical" | "masters" | "documents" | "derived";

export type SyncTrigger = "boot" | "online" | "focus" | "notice" | "interval" | "manual";

/**
 * SYNC-105: phase 1 gates billing; the rest run beside it, never before it.
 * ONL-004 / T5.0: there is no push phase — a document reaches the store server
 * on the save that created it, so a run here only pulls.
 */
export const PHASE_ORDER: SyncPhase[] = ["critical", "masters", "documents", "derived"];

export interface SyncOrchestratorDeps {
  runPhase(phase: SyncPhase, trigger: SyncTrigger): Promise<void>;
  /** SYNC-110: the badge hears every run's outcome, boot and notice alike. */
  onResult?(result: SyncRunResult): void;
  /** The badge shows a run in flight only while the pipeline is actually walking phases. */
  onRunStart?(trigger: SyncTrigger): void;
}

export interface SyncFailure {
  phase: SyncPhase;
  error: string;
}

export interface SyncRunResult {
  trigger: SyncTrigger;
  failures: SyncFailure[];
}

/**
 * One pipeline at a time. A trigger that arrives while the pipeline runs is
 * coalesced into that run instead of starting a second, overlapping one.
 */
export class SyncOrchestrator {
  private running: Promise<SyncRunResult> | null = null;
  private trigger: SyncTrigger | null = null;
  private phase: SyncPhase | null = null;
  private billReady!: Promise<void>;
  private resolveBill!: () => void;

  constructor(private readonly deps: SyncOrchestratorDeps) {
    this.resetBillingGate();
  }

  boot(): Promise<SyncRunResult> {
    return this.run("boot");
  }

  run(trigger: SyncTrigger): Promise<SyncRunResult> {
    if (this.running) {
      return this.running;
    }

    this.trigger = trigger;
    this.resetBillingGate();
    this.deps.onRunStart?.(trigger);
    this.running = this.pipeline(trigger).finally(() => {
      this.running = null;
      this.phase = null;
    });
    return this.running;
  }

  /** Resolves when phase 1 is done; the POS may bill from local from then on. */
  billingReady(): Promise<void> {
    return this.billReady;
  }

  currentPhase(): SyncPhase | null {
    return this.phase;
  }

  lastTrigger(): SyncTrigger | null {
    return this.trigger;
  }

  isRunning(): boolean {
    return this.running !== null;
  }

  private async pipeline(trigger: SyncTrigger): Promise<SyncRunResult> {
    const failures: SyncFailure[] = [];

    for (const phase of PHASE_ORDER) {
      this.phase = phase;
      try {
        await this.deps.runPhase(phase, trigger);
      } catch (error: any) {
        // A phase that cannot be reached (an offline server, a slow documents
        // pull) must not keep the cashier from billing on the data that did load.
        failures.push({ phase, error: String(error?.message ?? error) });
      } finally {
        if (phase === "critical") this.resolveBill();
      }
    }

    const result = { trigger, failures };
    this.deps.onResult?.(result);
    return result;
  }

  private resetBillingGate(): void {
    this.billReady = new Promise<void>((resolve) => {
      this.resolveBill = resolve;
    });
  }
}