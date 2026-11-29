export type Kind =
  | 'EXPENSE'
  | 'INCOME'
  | 'REFUND'
  | 'TRANSFER'
  | 'EXTERNAL_IN'
  | 'EXTERNAL_OUT'
  | 'BONUS_CREDIT'
  | 'BONUS_REMOVAL'
  | 'BONUS_CONVERSION'
  | 'COMMISSION'
  | 'SWAP'
  | 'INTEREST'
  | 'DIVIDEND'
  | 'INVESTMENT_FEE'
  | 'EMPLOYER_CONTRIBUTION'
  | 'ADJUSTMENT';

export const KIND_GROUPS: Array<{ label: string; kinds: Array<{ kind: Kind; label: string; help: string }> }> = [
  {
    label: 'Everyday',
    kinds: [
      { kind: 'EXPENSE', label: 'Expense', help: 'Money spent (rent, groceries…).' },
      { kind: 'INCOME', label: 'Income', help: 'Salary, Airbnb, other income.' },
      { kind: 'TRANSFER', label: 'Transfer', help: 'Between two of your accounts (incl. broker deposits/withdrawals). Never income or expense.' },
      { kind: 'REFUND', label: 'Refund', help: 'Reduces an expense category — it is not income.' },
    ],
  },
  {
    label: 'Trading account',
    kinds: [
      { kind: 'EXTERNAL_IN', label: 'Deposit (from untracked account)', help: 'Money you put in from an account not tracked here (card, other bank).' },
      { kind: 'EXTERNAL_OUT', label: 'Withdrawal (to untracked account)', help: 'Money you took out to an account not tracked here.' },
      { kind: 'BONUS_CREDIT', label: 'Bonus credited', help: 'Broker credit/bonus. Kept separate: never your money, never performance.' },
      { kind: 'BONUS_REMOVAL', label: 'Bonus removed', help: 'Broker removed bonus credit. Not a trading loss.' },
      { kind: 'BONUS_CONVERSION', label: 'Bonus → withdrawable cash', help: 'Bonus credit turned into real balance (third-party money, excluded from performance).' },
      { kind: 'COMMISSION', label: 'Commission', help: 'Signed as on the statement (usually negative).' },
      { kind: 'SWAP', label: 'Swap / overnight fee', help: 'Signed as on the statement (negative debit, positive credit).' },
    ],
  },
  {
    label: 'Savings & investments',
    kinds: [
      { kind: 'INTEREST', label: 'Interest', help: 'e.g. Livret A interest — investment income.' },
      { kind: 'DIVIDEND', label: 'Dividend', help: 'Cash dividend, optional withholding tax.' },
      { kind: 'INVESTMENT_FEE', label: 'Account / custody fee', help: 'Fees not tied to a trade.' },
      { kind: 'EMPLOYER_CONTRIBUTION', label: 'Employer contribution', help: 'Abondement, intéressement, participation — income for you, a contribution for the plan.' },
    ],
  },
  {
    label: 'Corrections',
    kinds: [{ kind: 'ADJUSTMENT', label: 'Reconciliation adjustment', help: 'Align a balance with a statement — you must say what the difference is.' }],
  },
];

export const KIND_LABEL: Record<Kind, string> = Object.fromEntries(KIND_GROUPS.flatMap((g) => g.kinds.map((k) => [k.kind, k.label]))) as Record<Kind, string>;

export const CATEGORY_NATURES: Partial<Record<Kind, string[]>> = {
  EXPENSE: ['EXPENSE', 'TAX'],
  INCOME: ['INCOME', 'EMPLOYER_CONTRIBUTION'],
  REFUND: ['EXPENSE'],
};
