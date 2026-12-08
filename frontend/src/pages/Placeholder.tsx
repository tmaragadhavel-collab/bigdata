/**
 * pages/Placeholder.tsx
 *
 * Routes that exist in navigation but are built in Phase 3. Each says plainly
 * what it will contain, so nothing on screen pretends to be finished.
 */

import { Link } from 'react-router-dom';
import { Construction } from 'lucide-react';

import { Panel } from '@/components/common';

export function Placeholder({
  title,
  phase,
  contents,
}: {
  title: string;
  phase: string;
  contents: readonly string[];
}): JSX.Element {
  return (
    <Panel label={title}>
      <div className="flex flex-col gap-3">
        <p className="flex items-center gap-2 text-sm">
          <Construction size={16} style={{ color: 'var(--accent-warm)' }} aria-hidden />
          Arrives in {phase}.
        </p>
        <div>
          <p className="micro-label mb-1.5">Planned contents</p>
          <ul className="space-y-1">
            {contents.map((item) => (
              <li key={item} className="text-[11px]" style={{ color: 'var(--ink-dim)' }}>
                · {item}
              </li>
            ))}
          </ul>
        </div>
        <Link
          to="/"
          className="text-[11px] underline-offset-2 hover:underline"
          style={{ color: 'var(--accent)' }}
        >
          Back to Dashboard
        </Link>
      </div>
    </Panel>
  );
}

export function NotFoundPage(): JSX.Element {
  return (
    <Panel label="404">
      <p className="text-sm">That page does not exist.</p>
      <Link
        to="/"
        className="mt-2 inline-block text-[11px] underline-offset-2 hover:underline"
        style={{ color: 'var(--accent)' }}
      >
        Back to Dashboard
      </Link>
    </Panel>
  );
}
