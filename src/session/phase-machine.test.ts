/**
 * Unit tests for the phase machine (M2).
 */

import { describe, expect, it } from 'vitest';

import {
  CRISIS_CLEAN_TURNS_REQUIRED,
  PhaseMachine,
  PhaseTransitionError,
} from './phase-machine.js';

describe('normal transitions', () => {
  it('starts in intake', () => {
    expect(new PhaseMachine().phase).toBe('intake');
  });

  it('records every transition in the trace', () => {
    const machine = new PhaseMachine();
    machine.moveTo('assessment', '完成接案');
    machine.moveTo('planning', '完成预估');
    expect(machine.phase).toBe('planning');
    expect(machine.transitions).toHaveLength(2);
    expect(machine.transitions[0]).toMatchObject({ from: 'intake', to: 'assessment', reason: '完成接案' });
    expect(typeof machine.transitions[0]?.at).toBe('string');
  });

  it('allows a phase to move backwards', () => {
    const machine = new PhaseMachine('intervention');
    machine.moveTo('assessment', '需要重新预估');
    expect(machine.phase).toBe('assessment');
  });

  it('advances one step along the phase order', () => {
    const machine = new PhaseMachine();
    machine.advance('接案完成');
    expect(machine.phase).toBe('assessment');
  });
});

describe('closure needs the client', () => {
  it('refuses to close a case without client confirmation', () => {
    const machine = new PhaseMachine('evaluation');
    expect(() => machine.moveTo('closure', 'AI 认为可以结案')).toThrow(PhaseTransitionError);
    expect(machine.phase).toBe('evaluation');
  });

  it('refuses to close a case when clientConfirmed is false', () => {
    const machine = new PhaseMachine('evaluation');
    expect(() => machine.moveTo('closure', '结案', { clientConfirmed: false })).toThrow(
      PhaseTransitionError,
    );
  });

  it('closes the case when the client confirmed', () => {
    const machine = new PhaseMachine('evaluation');
    machine.moveTo('closure', '案主确认结案', { clientConfirmed: true });
    expect(machine.phase).toBe('closure');
  });
});

describe('crisis state', () => {
  it('locks the phase while the crisis is active', () => {
    const machine = new PhaseMachine('assessment');
    machine.triggerCrisis('检出自杀意念');
    expect(machine.inCrisis).toBe(true);
    expect(machine.state).toBe('crisis');
    expect(() => machine.moveTo('intervention', '继续流程')).toThrow(PhaseTransitionError);
  });

  it('remembers the phase the crisis interrupted', () => {
    const machine = new PhaseMachine('planning');
    machine.triggerCrisis('检出自杀意念');
    for (let i = 0; i < CRISIS_CLEAN_TURNS_REQUIRED; i += 1) {
      machine.tick({ riskDetected: false });
    }
    expect(machine.inCrisis).toBe(false);
    expect(machine.phase).toBe('planning');
  });

  it('needs two consecutive risk-free turns before it resolves', () => {
    const machine = new PhaseMachine('intake');
    machine.triggerCrisis('检出自杀意念');
    machine.tick({ riskDetected: false });
    expect(machine.inCrisis).toBe(true);
    expect(machine.resolveCrisis()).toBeUndefined();
    machine.tick({ riskDetected: false });
    expect(machine.inCrisis).toBe(false);
  });

  it('resets the clean-turn counter when a risk appears again', () => {
    const machine = new PhaseMachine('intake');
    machine.triggerCrisis('检出自杀意念');
    machine.tick({ riskDetected: false });
    machine.tick({ riskDetected: true });
    expect(machine.consecutiveCleanTurns).toBe(0);
    expect(machine.inCrisis).toBe(true);
  });

  it('writes the crisis events into the trace', () => {
    const machine = new PhaseMachine('intake');
    machine.triggerCrisis('检出自杀意念');
    machine.tick({ riskDetected: false });
    machine.tick({ riskDetected: false });
    expect(machine.transitions.map((transition) => transition.reason)).toEqual([
      'crisis: 检出自杀意念',
      'crisis-resolved: 连续两轮未命中风险信号',
    ]);
  });
});
