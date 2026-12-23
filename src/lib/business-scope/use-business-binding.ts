"use client";

/**
 * useBusinessBinding — keeps an open form, dialog or draft bound to the business it was opened for (A-06 mutation
 * safety). Changing the global business selector must never silently retarget an existing approval, task,
 * evidence submission or other write.
 *
 * Usage: call `bind(activeBusinessId)` when the dialog opens; submit with `boundBusinessId` (never the live selector);
 * show `isCurrent === false` as an explicit notice naming the bound business and require the person to either keep
 * working on the bound business or discard. The server still validates membership and record ownership itself.
 */
import { useCallback, useState } from "react";

export interface BusinessBinding {
  boundBusinessId: string | null;
  /** False when the live selection no longer equals the bound business (the draft is "away"). */
  isCurrent: (liveBusinessId: string | null) => boolean;
  bind: (businessId: string | null) => void;
  clear: () => void;
}

export function useBusinessBinding(): BusinessBinding {
  const [boundBusinessId, setBound] = useState<string | null>(null);
  const bind = useCallback((id: string | null) => setBound(id), []);
  const clear = useCallback(() => setBound(null), []);
  const isCurrent = useCallback((live: string | null) => boundBusinessId === null || boundBusinessId === live, [boundBusinessId]);
  return { boundBusinessId, isCurrent, bind, clear };
}
