"use client";
import { useCallback, useEffect, useId } from "react";
import type { FormEvent } from "react";

/**
 * Keeps an UNCONTROLLED form's typed values across an unmount/remount of the form (the owner pages replace their whole body with a
 * loading skeleton while the newly selected business loads; without this the owner's draft would be silently emptied). The draft is held
 * in memory per hook instance (module map keyed by useId, dropped when the page unmounts), never in storage, only re-applied to the same
 * form, and carries no business data; which business the form is bound to stays useBusinessBinding's job.
 */
const drafts = new Map<string, Record<string, string>>();

export function useFormDraft() {
  const key = useId();
  useEffect(() => () => { drafts.delete(key); }, [key]);
  const bindForm = useCallback((form: HTMLFormElement | null) => {
    const saved = drafts.get(key);
    if (!form || !saved) return;
    for (const [name, value] of Object.entries(saved)) {
      const el = form.elements.namedItem(name);
      if ((el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) && !el.value) el.value = value;
    }
  }, [key]);
  const onInput = useCallback((e: FormEvent<HTMLFormElement>) => {
    const next: Record<string, string> = {};
    new FormData(e.currentTarget).forEach((v, k) => { if (typeof v === "string") next[k] = v; });
    drafts.set(key, next);
  }, [key]);
  const clear = useCallback(() => { drafts.delete(key); }, [key]);
  return { bindForm, onInput, clear };
}
