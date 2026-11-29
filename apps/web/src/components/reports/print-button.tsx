'use client';
import { Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** Uses the browser's print dialog: choose "Save as PDF" for a PDF copy (print styles hide the app chrome). */
export function PrintButton() {
  return (
    <Button onClick={() => window.print()}>
      <Printer /> Print / PDF
    </Button>
  );
}
