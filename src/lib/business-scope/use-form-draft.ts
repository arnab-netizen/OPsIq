"use client";
import { useCallback, useRef } from "react";
import type { FormEvent } from "react";

/**
 * Keeps an UNCONTROLLED form's typed values across an unmount/remount of the form (the owner pages replace their whole body with a
 * loading skeleton while the newly selected business loads; without this the owner's draft would be silently emptied). The draft lives
 * in the page component (which stays mounted), never in storage, and is only re-applied to the same form; it carries no business data
 * and never changes which business the form is bound to (that stays useBusinessBinding's job).
 */
export function useFormDraft() {
  const draft = useRef<Record<string, string>>({});
  const formRef = useCallback((form: HTMLFormElement | null) => {
    if (!form) return;
    for (const [name, value] of Object.entries(draft.current)) {
      const el = form.elements.namedItem(name);
      if ((el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) && !el.value) el.value = value;
    }
  }, []);
  const onInput = useCallback((e: FormEvent<HTMLFormElement>) => {
    const next: Record<string, string> = {};
    new FormData(e.currentTarget).forEach((v, k) => { if (typeof v === "string") next[k] = v; });
    draft.current = next;
  }, []);
  const clear = useCallback(() => { draft.current = {}; }, []);
  return { formRef, onInput, clear };
}
