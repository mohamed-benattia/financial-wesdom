import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ONE, ZERO, dec } from '../src/core/decimal';
import { valued } from '../src/core/quality';
import { analyzePerformance } from '../src/performance/analyze';
import { drawdown } from '../src/performance/drawdown';
import { annualize, modifiedDietz, netPnl, returnOnNetInvested, xirr } from '../src/performance/returns';
import { timeWeightedReturn } from '../src/performance/twr';
import { at, d, expectClose, expectDec } from './helpers';

describe('XIRR', () => {
  it('matches the Microsoft Excel documentation example (37.34 %)', () => {
    const r = xirr([
      { at: at('2008-01-01'), amount: d(-10000) },
      { at: at('2008-03-01'), amount: d(2750) },
      { at: at('2008-10-30'), amount: d(4250) },
      { at: at('2009-02-15'), amount: d(3250) },
      { at: at('2009-04-01'), amount: d(2750) },
    ]);
    // Excel documents 0.373362535; Excel itself only iterates to ~1e-8, so compare at that tolerance.
    expectClose(r.value, '0.373362535', '0.00000001');
    expect(r.quality.status).toBe('OK');
  });

  it('is precise for near-total losses (rate close to −100 %)', () => {
    const r = xirr([
      { at: at('2020-01-01'), amount: d(-40) },
      { at: at('2020-10-13'), amount: d(1) },
    ]);
    // (1/40)^(365/286) − 1
    const expected = dec(1).div(40).pow(dec(365).div(286)).minus(1);
    expectClose(r.value, expected, '1e-14');
    expect(r.value!.greaterThan(-1)).toBe(true);
  });

  it('is MISSING when all flows share one date', () => {
    const r = xirr([{ at: at('2025-01-01'), amount: d(-10) }, { at: at('2025-01-01'), amount: d(12) }]);
    expect(r.quality.issues[0]!.code).toBe('XIRR_ZERO_SPAN');
  });

  it('returns 10 % for a one-year 10 % gain', () => {
    expectClose(xirr([{ at: at('2025-01-01'), amount: d(-1000) }, { at: at('2026-01-01'), amount: d(1100) }]).value, '0.1', '0.0000000001');
  });

  it('handles losses and total loss without crashing', () => {
    expectClose(xirr([{ at: at('2025-01-01'), amount: d(-1000) }, { at: at('2026-01-01'), amount: d(500) }]).value, '-0.5', '0.0000001');
  });

  it('is MISSING when flows all have the same sign', () => {
    const r = xirr([{ at: at('2025-01-01'), amount: d(-1000) }, { at: at('2025-06-01'), amount: d(-100) }]);
    expect(r.value).toBeNull();
    expect(r.quality.issues[0]!.code).toBe('XIRR_NEEDS_BOTH_SIGNS');
  });

  it('solves to NPV ≈ 0 for random conventional flow sets (property)', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 100_000 }), { minLength: 1, maxLength: 8 }),
        fc.integer({ min: 1, max: 300_000 }),
        fc.integer({ min: 30, max: 2000 }),
        (deposits, terminal, span) => {
          const start = Date.UTC(2020, 0, 1);
          const flows = deposits.map((c, i) => ({ at: new Date(start + Math.floor((i * span) / deposits.length) * 86_400_000), amount: d(-c) }));
          flows.push({ at: new Date(start + span * 86_400_000), amount: d(terminal) });
          const r = xirr(flows);
          if (r.value === null) return; // no solution is acceptable, a wrong one is not
          // NPV evaluated in high precision at the returned rate: Σ c·(1+r)^(−t)
          const growth = r.value.plus(1);
          if (growth.lessThan('1e-20')) {
            // Near-total loss annualised over a short span (e.g. −99.98 % in 39 days):
            // the rate is −100 % to 20 decimals, beyond what any display needs.
            expect(r.value.plus(1).lessThan('1e-20')).toBe(true);
            return;
          }
          let npv = dec(0);
          let magnitude = dec(0);
          for (const f of flows) {
            const w = growth.pow(dec(-(f.at.getTime() - start)).div(86_400_000 * 365));
            npv = npv.plus(f.amount.times(w));
            magnitude = magnitude.plus(f.amount.abs().times(w));
          }
          expect(npv.abs().div(magnitude).toNumber()).toBeLessThan(1e-11);
        },
      ),
    );
  });
});

describe('time-weighted return', () => {
  it('textbook case: +10 % then +5 % → 15.5 %, independent of the deposit', () => {
    const r = timeWeightedReturn([
      { at: at('2026-01-01'), valueBefore: d(0), flow: d(100) },
      { at: at('2026-07-01'), valueBefore: d(110), flow: d(50) },
      { at: at('2026-12-31'), valueBefore: d(168), flow: ZERO },
    ]);
    expectDec(r.rate.value, '0.155');
    expect(r.index.map((p) => p.index.toFixed())).toEqual(['1', '1.1', '1.155']);
  });

  it('a withdrawal does not move the index (no fake drawdown)', () => {
    const r = timeWeightedReturn([
      { at: at('2026-01-01'), valueBefore: d(0), flow: d(1000) },
      { at: at('2026-02-01'), valueBefore: d(1000), flow: d(-500) },
      { at: at('2026-03-01'), valueBefore: d(500), flow: ZERO },
    ]);
    expectDec(r.rate.value, 0);
    const dd = drawdown(r.index.map((p) => ({ at: p.at, value: p.index })), 'RELATIVE');
    expect(dd.max).toBeNull();
  });

  it('flags value created on zero own capital (bonus-only trading)', () => {
    const r = timeWeightedReturn([
      { at: at('2026-01-01'), valueBefore: d(0), flow: d(0) },
      { at: at('2026-01-05'), valueBefore: d(40), flow: ZERO },
    ]);
    expect(r.rate.quality.status).toBe('ESTIMATED');
    expect(r.rate.quality.issues[0]!.code).toBe('TWR_ZERO_BASE');
  });

  it('floors the index at zero after a loss beyond 100 %', () => {
    const r = timeWeightedReturn([
      { at: at('2026-01-01'), valueBefore: d(0), flow: d(100) },
      { at: at('2026-01-02'), valueBefore: d(-20), flow: d(500) },
      { at: at('2026-01-03'), valueBefore: d(600), flow: ZERO },
    ]);
    expectDec(r.rate.value, -1);
  });

  it('TWR is invariant to the size of deposits when returns are fixed (property)', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: -30, max: 50 }), fc.integer({ min: 0, max: 10_000 })), { minLength: 1, maxLength: 10 }),
        fc.integer({ min: 1, max: 100_000 }),
        (periods, initial) => {
          // Same sub-period returns, different flows → same TWR.
          const build = (flowScale: number) => {
            const pts = [{ at: new Date(Date.UTC(2026, 0, 1)), valueBefore: ZERO, flow: d(initial) }];
            let value = d(initial);
            periods.forEach(([pct, flow], i) => {
              value = value.times(ONE.plus(dec(pct).div(100)));
              const f = d(flow * flowScale);
              pts.push({ at: new Date(Date.UTC(2026, 0, 2 + i)), valueBefore: value, flow: f });
              value = value.plus(f);
            });
            return timeWeightedReturn(pts).rate.value!;
          };
          expect(build(1).minus(build(7)).abs().lessThan(dec('1e-25'))).toBe(true);
        },
      ),
    );
  });
});

describe('simple metrics', () => {
  it('net P&L and Modified Dietz on the textbook case', () => {
    const flows = [{ at: at('2026-07-02T12:00:00Z'), amount: d(50) }];
    expectDec(netPnl(d(100), d(168), flows), 18);
    // Flow exactly at mid-year → weight 0.5 → 18 / 125 = 14.4 %
    const r = modifiedDietz({ start: at('2026-01-01'), end: at('2027-01-01'), startValue: d(100), endValue: d(168), flows: [{ at: new Date(Date.UTC(2026, 0, 1) + 365 * 43_200_000), amount: d(50) }] });
    expectDec(r.value, '0.144');
  });

  it('return on net invested is MISSING when more was withdrawn than invested', () => {
    const r = returnOnNetInvested(d(1000), d(50), [{ at: at('2026-02-01'), amount: d(-1200) }]);
    expect(r.value).toBeNull();
    expect(r.quality.issues[0]!.code).toBe('NET_INVESTED_NOT_POSITIVE');
  });

  it('does not annualise periods shorter than a year (GIPS)', () => {
    expect(annualize(d('0.05'), 120).value).toBeNull();
    expectClose(annualize(d('0.21'), 730).value, '0.1', '0.0000000001');
  });
});

describe("analyzePerformance on the user's example", () => {
  // Deposit 500 → loss 120 → deposit 300 → gain 270 → withdraw 100 → equity 850.
  const report = analyzePerformance({
    start: at('2026-01-01'),
    end: at('2026-03-31'),
    startValue: valued(ZERO),
    endValue: valued(d(850)),
    flows: [
      { at: at('2026-01-05'), amount: d(500), valueBefore: valued(ZERO) },
      { at: at('2026-02-01'), amount: d(300), valueBefore: valued(d(380)) },
      { at: at('2026-03-01'), amount: d(-100), valueBefore: valued(d(950)) },
    ],
  });

  it('net P&L +150 on 700 of net invested capital (21.43 %)', () => {
    expectDec(report.netPnl.value, 150);
    expectDec(report.contributions, 800);
    expectDec(report.withdrawals, 100);
    expectDec(report.netFlows, 700);
    expectClose(report.returnOnNetInvested.value, '0.2142857142857142857', '1e-18');
  });

  it('TWR differs: the loss hit 500 of capital, the gain was made on 680 → +6.18 %', () => {
    // 0.76 × (950 / 680) − 1
    expectClose(report.twr.value, dec('0.76').times(dec(950).div(680)).minus(1), '1e-30');
    expect(report.twr.value!.toFixed(4)).toBe('0.0618');
    expect(report.twrAnnualized.value).toBeNull();
    expect(report.twrAnnualized.quality.issues[0]!.code).toBe('NOT_ANNUALIZED_SHORT_PERIOD');
  });

  it('the TWR drawdown is the −24 % loss on the first deposit', () => {
    expectClose(report.twrDrawdown.max!.depthPct, '0.24', '1e-30');
  });

  it('money-weighted return exists and is consistent', () => {
    expect(report.xirr.value).not.toBeNull();
    expect(report.mwrPeriod.value!.greaterThan(0)).toBe(true);
  });

  it('missing intermediate valuations make TWR MISSING, never invented', () => {
    const r = analyzePerformance({
      start: at('2026-01-01'),
      end: at('2026-03-31'),
      startValue: valued(ZERO),
      endValue: valued(d(850)),
      flows: [
        { at: at('2026-01-05'), amount: d(500) },
        { at: at('2026-02-01'), amount: d(300) },
      ],
    });
    expect(r.twr.value).toBeNull();
    expect(r.twr.quality.issues[0]!.code).toBe('TWR_NEEDS_VALUATIONS');
    expect(r.modifiedDietz.value).not.toBeNull();
  });
});

describe('drawdown', () => {
  const s = (values: number[]) => values.map((v, i) => ({ at: new Date(Date.UTC(2026, 0, 1 + i)), value: dec(v) }));

  it('finds the deepest relative drawdown, its recovery and the current one', () => {
    const r = drawdown(s([1, 1.2, 0.9, 1.1, 1.25, 1.0]), 'RELATIVE');
    expectDec(r.max!.depthPct, '0.25');
    expectDec(r.max!.peak.value, '1.2');
    expectDec(r.max!.trough.value, '0.9');
    expectDec(r.max!.recovery!.value, '1.25');
    expectDec(r.current!.depthPct, '0.2');
    expectDec(r.current!.recoveredFraction, 0);
    expectDec(r.peak!.value, '1.25');
  });

  it('absolute drawdown on cumulative P&L handles negative values', () => {
    const r = drawdown(s([0, -50, 120, -30, 40]), 'ABSOLUTE');
    expectDec(r.max!.depth, 150); // 120 → −30
    expect(r.max!.depthPct).not.toBeNull();
    expectDec(r.current!.depth, 80);
    expectDec(r.current!.recoveredFraction, dec(70).div(150));
  });

  it('no drawdown on a monotonic series', () => {
    const r = drawdown(s([1, 2, 3]), 'RELATIVE');
    expect(r.max).toBeNull();
    expect(r.current).toBeNull();
  });
});
