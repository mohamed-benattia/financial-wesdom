'use client';
import { Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import type { EntryOptions } from '@/server/queries/options';
import { OperationForm } from './operation-form';

/** Global "New" button (also N on the keyboard): record any money movement in seconds. */
export function QuickAdd({ options }: { options: EntryOptions }) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (e.key === 'n' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setKey((k) => k + 1);
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button
        variant="primary"
        size="sm"
        onClick={() => {
          setKey((k) => k + 1);
          setOpen(true);
        }}
        aria-keyshortcuts="n"
      >
        <Plus /> New
      </Button>
      <DialogContent title="New entry" description="Expense, income, transfer, broker cash flows… (shortcut: N)">
        <OperationForm key={key} options={options} onDone={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}
