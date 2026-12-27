/**
 * The one owner-facing message shown when a write is attempted while no business is resolved yet
 * (the business list is still loading, or none is selected). A write must never be a silent no-op:
 * the owner is told why nothing was saved. Used by every owner page that submits against a bound business.
 */
export const UNRESOLVED_BUSINESS_MESSAGE = "Select a business before you add this. Your list is still loading or no business is selected.";
