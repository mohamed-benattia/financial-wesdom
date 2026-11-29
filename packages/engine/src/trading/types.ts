import type { Dec } from '../core/decimal';
import type { Quality } from '../core/quality';

export type Direction = 'BUY' | 'SELL';
export type Bias = 'LONG' | 'SHORT' | 'NEUTRAL';
export type CloseReason = 'TP' | 'SL' | 'MANUAL' | 'STOP_OUT' | 'OTHER';
export type SignalSource = 'SIGNAL' | 'SELF';

/** One execution against a position (opening or partial/total close). */
export interface FillInput {
  id: string;
  side: 'OPEN' | 'CLOSE';
  at: Date;
  /** Lots/units, positive. */
  volume: Dec;
  price: Dec;
  /** CLOSE fills: realised P&L reported by the broker, gross of commission and swap, account currency. */
  pnl?: Dec | null;
  /** Signed as on the statement (MT4/MT5: commission −3.50). */
  commission?: Dec | null;
  /** Signed (debit negative, credit positive). */
  swap?: Dec | null;
}

/** A broker position (ticket). Several positions can belong to one trade idea. */
export interface PositionInput {
  id: string;
  ideaId: string | null;
  accountId: string;
  instrument: string;
  direction: Direction;
  /** Account currency of the P&L. */
  currency: string;
  stopLoss?: Dec | null;
  takeProfit?: Dec | null;
  closeReason?: CloseReason | null;
  fills: FillInput[];
  tags?: string[];
}

/** The decision: why you traded, what you planned, how you executed. */
export interface IdeaInput {
  id: string;
  instrument?: string | null;
  direction?: Direction | null;
  /** Directional bias you had before entering (e.g. daily bias). */
  bias?: Bias | null;
  plannedEntry?: Dec | null;
  plannedStop?: Dec | null;
  plannedTarget?: Dec | null;
  /** Money you planned to risk (account currency). */
  plannedRisk?: Dec | null;
  signalSource?: SignalSource | null;
  signalProvider?: string | null;
  strategy?: string | null;
  session?: string | null;
  tags?: string[];
  followedPlan?: boolean | null;
  executionRating?: number | null;
}

export type Outcome = 'WIN' | 'LOSS' | 'BREAKEVEN' | 'OPEN';

/** Unit of analysis: a trade idea (all its positions) or a single execution. */
export interface TradeUnit {
  key: string;
  ideaId: string | null;
  positionIds: string[];
  accountIds: string[];
  instrument: string;
  direction: Direction | 'MIXED';
  currency: string;
  openedAt: Date;
  /** Time of the last closing fill once everything is closed; null while open. */
  closedAt: Date | null;
  status: 'OPEN' | 'CLOSED';
  volumeOpened: Dec;
  volumeClosed: Dec;
  /** Volume-weighted entry / exit prices (null when not computable). */
  avgEntry: Dec | null;
  avgExit: Dec | null;
  grossPnl: Dec;
  commission: Dec;
  swap: Dec;
  netPnl: Dec;
  outcome: Outcome;
  plannedEntry: Dec | null;
  stopLoss: Dec | null;
  takeProfit: Dec | null;
  plannedRisk: Dec | null;
  /** netPnl / plannedRisk. */
  rMultiple: Dec | null;
  holdingMinutes: number | null;
  closeFills: number;
  closeReasons: CloseReason[];
  bias: Bias | null;
  signalSource: SignalSource | null;
  signalProvider: string | null;
  strategy: string | null;
  session: string | null;
  tags: string[];
  followedPlan: boolean | null;
  quality: Quality;
}
