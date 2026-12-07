import { useEffect, useState } from 'react';
import type { CqzDeskApi, CqzDeskState } from '../../../shared/cqz/desk';
export function useDesk(api: CqzDeskApi | undefined): CqzDeskState | null {
  const [state, set] = useState<CqzDeskState | null>(null);
  useEffect(() => {
    if (!api) return;
    let live = true, pushed = false;
    const off = api.onState((value) => {
      pushed = true;
      if (live) set(value);
    });
    void api.state().then((value) => { if (live && !pushed) set(value); }).catch(() => {});
    return () => { live = false; off(); };
  }, [api]);
  return state;
}
