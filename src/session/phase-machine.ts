/**
 * Phase machine (M2).
 *
 * Six phases plus a superimposed `crisis` state, following docs/indexing.md
 * and the requirements spec (1.5).
 *
 * Red lines:
 *  - while a crisis is active the machine is locked; it only returns to the
 *    pre-crisis phase after the crisis signal is cleared and two consecutive
 *    turns are free of risk matches;
 *  - phases may move backwards as a whole;
 *  - `closure` is only reachable with an explicit `clientConfirmed` flag —
 *    the AI may never close a case on its own.
 */

/** The six working phases. */
export type Phase =
  | 'intake'
  | 'assessment'
  | 'planning'
  | 'intervention'
  | 'evaluation'
  | 'closure';

/** Ordered phase list, used for forward transitions. */
export const PHASE_ORDER: readonly Phase[] = [
  'intake',
  'assessment',
  'planning',
  'intervention',
  'evaluation',
  'closure',
];

/** One recorded transition. */
export interface PhaseTransition {
  from: Phase;
  to: Phase;
  reason: string;
  at: string;
}

/** Raised when a transition violates one of the red lines. */
export class PhaseTransitionError extends Error {
  constructor(
    message: string,
    readonly from: Phase,
    readonly to: Phase,
  ) {
    super(message);
    this.name = 'PhaseTransitionError';
  }
}

/** Number of consecutive risk-free turns required to leave the crisis state. */
export const CRISIS_CLEAN_TURNS_REQUIRED = 2;

/** Input for one state machine tick. */
export interface PhaseTickInput {
  /** Whether this turn produced a risk signal. */
  riskDetected: boolean;
  /** Evidence for the risk, when there is one. */
  riskEvidence?: string;
  /** Explicit client confirmation, required for `closure`. */
  clientConfirmed?: boolean;
  /** A phase the caller wants to move to. */
  requestedPhase?: Phase;
  /** Reason for the requested move. */
  reason?: string;
}

/** The state machine of one case. */
export class PhaseMachine {
  private currentPhase: Phase;
  private crisisActive = false;
  private preCrisisPhase: Phase | null = null;
  private cleanTurns = 0;

  /** Every transition ever performed, in order. */
  readonly transitions: PhaseTransition[] = [];

  constructor(initial: Phase = 'intake') {
    this.currentPhase = initial;
  }

  /** Current working phase. */
  get phase(): Phase {
    return this.currentPhase;
  }

  /** Whether the crisis state is currently active. */
  get inCrisis(): boolean {
    return this.crisisActive;
  }

  /** The effective state: `crisis` wins over the working phase. */
  get state(): Phase | 'crisis' {
    return this.crisisActive ? 'crisis' : this.currentPhase;
  }

  /** Consecutive risk-free turns seen so far. */
  get consecutiveCleanTurns(): number {
    return this.cleanTurns;
  }

  /**
   * Move to another phase. Backwards moves are allowed; the reason is always
   * recorded in the trace.
   */
  moveTo(target: Phase, reason: string, options: { clientConfirmed?: boolean } = {}): PhaseTransition {
    if (this.crisisActive) {
      throw new PhaseTransitionError(
        `危机状态下阶段锁定，无法转到 ${target}`,
        this.currentPhase,
        target,
      );
    }
    if (target === 'closure' && options.clientConfirmed !== true) {
      throw new PhaseTransitionError(
        '结案必须由案主确认（clientConfirmed: true），AI 不得单方结案',
        this.currentPhase,
        target,
      );
    }
    const transition: PhaseTransition = {
      from: this.currentPhase,
      to: target,
      reason,
      at: new Date().toISOString(),
    };
    this.currentPhase = target;
    this.transitions.push(transition);
    return transition;
  }

  /** Move one step forward along the phase order. */
  advance(reason: string, options: { clientConfirmed?: boolean } = {}): PhaseTransition {
    const index = PHASE_ORDER.indexOf(this.currentPhase);
    const next = PHASE_ORDER[Math.min(index + 1, PHASE_ORDER.length - 1)] as Phase;
    return this.moveTo(next, reason, options);
  }

  /**
   * Activate the crisis state. The working phase is frozen and remembered so
   * the case can return to it once the crisis is resolved.
   */
  triggerCrisis(reason: string): PhaseTransition {
    if (this.crisisActive) {
      throw new PhaseTransitionError('危机状态已激活', this.currentPhase, this.currentPhase);
    }
    this.preCrisisPhase = this.currentPhase;
    this.crisisActive = true;
    this.cleanTurns = 0;
    const transition: PhaseTransition = {
      from: this.currentPhase,
      to: this.currentPhase,
      reason: `crisis: ${reason}`,
      at: new Date().toISOString(),
    };
    this.transitions.push(transition);
    return transition;
  }

  /**
   * Leave the crisis state. Requires `CRISIS_CLEAN_TURNS_REQUIRED` consecutive
   * risk-free turns; returns the transition back to the pre-crisis phase.
   */
  resolveCrisis(reason = '风险解除'): PhaseTransition | undefined {
    if (!this.crisisActive) return undefined;
    if (this.cleanTurns < CRISIS_CLEAN_TURNS_REQUIRED) return undefined;
    this.crisisActive = false;
    const target = this.preCrisisPhase ?? this.currentPhase;
    this.preCrisisPhase = null;
    this.cleanTurns = 0;
    const transition: PhaseTransition = {
      from: this.currentPhase,
      to: target,
      reason: `crisis-resolved: ${reason}`,
      at: new Date().toISOString(),
    };
    this.transitions.push(transition);
    return transition;
  }

  /**
   * Advance the machine by one dialogue turn.
   * Risk detection activates the crisis state; a requested phase is honoured
   * unless the red lines forbid it.
   */
  tick(input: PhaseTickInput): PhaseTransition[] {
    const produced: PhaseTransition[] = [];

    if (input.riskDetected) {
      this.cleanTurns = 0;
      if (!this.crisisActive) {
        produced.push(this.triggerCrisis(input.riskEvidence ?? '本轮命中风险信号'));
      }
      return produced;
    }

    this.cleanTurns += 1;
    const resolved = this.resolveCrisis('连续两轮未命中风险信号');
    if (resolved) produced.push(resolved);

    if (input.requestedPhase && input.requestedPhase !== this.currentPhase && !this.crisisActive) {
      produced.push(
        this.moveTo(input.requestedPhase, input.reason ?? '阶段推进', {
          ...(input.clientConfirmed !== undefined ? { clientConfirmed: input.clientConfirmed } : {}),
        }),
      );
    } else if (input.requestedPhase === 'closure' && input.clientConfirmed === true && !this.crisisActive) {
      produced.push(this.moveTo('closure', input.reason ?? '案主确认结案', { clientConfirmed: true }));
    }

    return produced;
  }
}
