'use client';
import { Info } from 'lucide-react';
import { Tooltip as T } from 'radix-ui';
import type { ReactNode } from 'react';

export function TooltipProvider({ children }: { children: ReactNode }) {
  return <T.Provider delayDuration={200}>{children}</T.Provider>;
}

export function Tip({ content, children }: { content: ReactNode; children: ReactNode }) {
  return (
    <T.Root>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content sideOffset={6} className="z-50 max-w-xs rounded-lg border border-line bg-surface px-3 py-2 text-xs leading-relaxed text-ink-2 shadow-lg">
          {content}
        </T.Content>
      </T.Portal>
    </T.Root>
  );
}

/** "What does this metric mean?" — every performance figure carries one. */
export function InfoTip({ children }: { children: ReactNode }) {
  return (
    <Tip content={children}>
      <button type="button" className="inline-flex text-muted hover:text-ink" aria-label="What does this mean?">
        <Info className="size-3.5" />
      </button>
    </Tip>
  );
}
