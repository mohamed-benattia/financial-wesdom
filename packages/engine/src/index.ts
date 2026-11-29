/**
 * @fcc/engine — pure, decimal-safe financial accounting & analytics.
 * No I/O, no framework: every function is deterministic and unit-tested.
 * See DEVELOPMENT_PLAN.md §3 for the accounting model.
 */
export * from './core/decimal';
export * from './core/dates';
export * from './core/errors';
export * from './core/quality';
export * from './core/aggregate';
export * from './core/money-bag';

export * from './fx/fx-table';

export * from './ledger/types';
export * from './ledger/validate';
export * from './ledger/balances';
export * from './ledger/flows';
export * as tx from './ledger/factories';

export * from './accounts/types';

export * from './performance/returns';
export * from './performance/twr';
export * from './performance/drawdown';
export * from './performance/analyze';

export * from './investments/lots';
export * from './investments/valuation';

export * from './trading/types';
export * from './trading/units';
export * from './trading/stats';
export * from './trading/behavior';
export * from './trading/calendar';
export * from './trading/capital';

export * from './budget/recurring';
export * from './budget/budget';

export * from './goals/goals';

export * from './networth/networth';
