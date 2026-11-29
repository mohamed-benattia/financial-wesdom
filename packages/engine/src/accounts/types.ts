import type { Dec } from '../core/decimal';
import type { CostMethod } from '../investments/lots';

export type AccountType =
  | 'BANK'
  | 'CASH_SAVINGS' // Livret A, LDDS, LEP, savings accounts
  | 'EMPLOYEE_SAVINGS' // PEE / PEG
  | 'RETIREMENT' // PERCOL / PER
  | 'PEA'
  | 'SECURITIES' // compte-titres ordinaire (CTO)
  | 'CRYPTO_EXCHANGE'
  | 'CRYPTO_WALLET'
  | 'CFD_BROKER'
  | 'STOCK_BROKER'
  | 'CASH'
  | 'REAL_ESTATE'
  | 'OTHER_ASSET'
  | 'LIABILITY';

/** Reporting bucket — the three activities you asked never to mix, plus liquidity and other. */
export type ReportingClass = 'LIQUIDITY' | 'SAVINGS' | 'LONG_TERM' | 'TRADING' | 'OTHER';

/**
 * How an account's value is determined:
 *  LEDGER   – cash balance from the ledger (bank, Livret A, CFD balance + unrealised from snapshots)
 *  HOLDINGS – cash + Σ quantity × price × FX (PEA, crypto, CTO)
 *  SNAPSHOT – last reported total value rolled forward with later flows (PEG/PERCOL statements)
 */
export type ValuationMode = 'LEDGER' | 'HOLDINGS' | 'SNAPSHOT';

export interface AccountInfo {
  id: string;
  name: string;
  type: AccountType;
  currency: string;
  reportingClass: ReportingClass;
  valuationMode: ValuationMode;
  includeInNetWorth: boolean;
  costMethod: CostMethod;
  /** CFD/margin account with trades and possibly broker credit. */
  isTrading: boolean;
  institutionId?: string | null;
  archivedAt?: Date | null;
}

/** Figures reported by a bank/broker statement at a point in time (all optional). */
export interface AccountSnapshot {
  accountId: string;
  at: Date;
  currency: string;
  balance?: Dec | null;
  equity?: Dec | null;
  credit?: Dec | null;
  unrealized?: Dec | null;
  /** Total market value (for SNAPSHOT-mode accounts such as a PEG statement). */
  marketValue?: Dec | null;
  margin?: Dec | null;
  freeMargin?: Dec | null;
  withdrawable?: Dec | null;
}

export const DEFAULT_REPORTING_CLASS: Record<AccountType, ReportingClass> = {
  BANK: 'LIQUIDITY',
  CASH: 'LIQUIDITY',
  CASH_SAVINGS: 'SAVINGS',
  EMPLOYEE_SAVINGS: 'LONG_TERM',
  RETIREMENT: 'LONG_TERM',
  PEA: 'LONG_TERM',
  SECURITIES: 'LONG_TERM',
  CRYPTO_EXCHANGE: 'LONG_TERM',
  CRYPTO_WALLET: 'LONG_TERM',
  STOCK_BROKER: 'LONG_TERM',
  CFD_BROKER: 'TRADING',
  REAL_ESTATE: 'OTHER',
  OTHER_ASSET: 'OTHER',
  LIABILITY: 'OTHER',
};

export const DEFAULT_VALUATION_MODE: Record<AccountType, ValuationMode> = {
  BANK: 'LEDGER',
  CASH: 'LEDGER',
  CASH_SAVINGS: 'LEDGER',
  EMPLOYEE_SAVINGS: 'SNAPSHOT',
  RETIREMENT: 'SNAPSHOT',
  PEA: 'HOLDINGS',
  SECURITIES: 'HOLDINGS',
  CRYPTO_EXCHANGE: 'HOLDINGS',
  CRYPTO_WALLET: 'HOLDINGS',
  STOCK_BROKER: 'HOLDINGS',
  CFD_BROKER: 'LEDGER',
  REAL_ESTATE: 'SNAPSHOT',
  OTHER_ASSET: 'SNAPSHOT',
  LIABILITY: 'LEDGER',
};
