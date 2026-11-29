'use client';
import { Archive, ArchiveRestore, Trash2 } from 'lucide-react';
import { useTransition } from 'react';
import { toast } from 'sonner';
import { archiveAccountAction, deleteSnapshotAction } from '@/app/(app)/accounts/actions';
import { Button } from '@/components/ui/button';

export function ArchiveButton({ id, archived }: { id: string; archived: boolean }) {
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await archiveAccountAction(id, !archived);
          if (r.ok) toast.success(r.message ?? 'Done');
          else toast.error(r.error ?? 'Failed');
        })
      }
    >
      {archived ? <ArchiveRestore /> : <Archive />} {archived ? 'Restore' : 'Archive'}
    </Button>
  );
}

export function DeleteSnapshotButton({ id }: { id: string }) {
  const [pending, start] = useTransition();
  return (
    <Button
      size="icon"
      variant="ghost"
      aria-label="Delete snapshot"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await deleteSnapshotAction(id);
          if (r.ok) toast.success(r.message ?? 'Removed');
          else toast.error(r.error ?? 'Failed');
        })
      }
    >
      <Trash2 />
    </Button>
  );
}
