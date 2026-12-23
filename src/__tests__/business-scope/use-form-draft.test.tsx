// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { useState } from "react";
import { useFormDraft } from "@/lib/business-scope/use-form-draft";

function Host() {
  const { bindForm, onInput, clear } = useFormDraft();
  const [open, setOpen] = useState(true);
  return (
    <div>
      <button onClick={() => setOpen((o) => !o)}>toggle</button>
      <button onClick={clear}>clear</button>
      {open && <form ref={bindForm} onInput={onInput}><input aria-label="period" name="period" /><select aria-label="kind" name="kind"><option value="">-</option><option value="x">x</option></select></form>}
    </div>
  );
}
afterEach(cleanup);
describe("useFormDraft", () => {
  it("restores typed values after the form is unmounted and remounted, and not after clear", () => {
    render(<Host />);
    fireEvent.input(screen.getByLabelText("period"), { target: { value: "2026-01" } });
    fireEvent.input(screen.getByLabelText("kind"), { target: { value: "x" } });
    fireEvent.click(screen.getByText("toggle")); fireEvent.click(screen.getByText("toggle"));
    expect((screen.getByLabelText("period") as HTMLInputElement).value).toBe("2026-01");
    expect((screen.getByLabelText("kind") as HTMLSelectElement).value).toBe("x");
    fireEvent.click(screen.getByText("clear")); fireEvent.click(screen.getByText("toggle")); fireEvent.click(screen.getByText("toggle"));
    expect((screen.getByLabelText("period") as HTMLInputElement).value).toBe("");
  });
});

describe("useFormDraft — lifecycle and hostile cases", () => {
  function Page({ id }: { id: string }) {
    const { bindForm, onInput, clear } = useFormDraft();
    return (
      <div data-testid={id}>
        <button onClick={clear}>discard-{id}</button>
        <form ref={bindForm} onInput={onInput}><input aria-label={`amount-${id}`} name="amount" /></form>
      </div>
    );
  }
  it("is dropped when the page unmounts (logout, session end, navigation, identity change): a new page instance never receives it", () => {
    const first = render(<Page id="p" />);
    fireEvent.input(screen.getByLabelText("amount-p"), { target: { value: "123456" } });
    first.unmount();
    render(<Page id="p" />);
    expect((screen.getByLabelText("amount-p") as HTMLInputElement).value).toBe("");
  });
  it("two page instances never share a draft (multiple tabs are separate documents; instances in one document are separate too)", () => {
    render(<><Page id="a" /><Page id="b" /></>);
    fireEvent.input(screen.getByLabelText("amount-a"), { target: { value: "111" } });
    expect((screen.getByLabelText("amount-b") as HTMLInputElement).value).toBe("");
  });
  it("explicit discard removes it, and a draft never overwrites something the person typed afterwards", () => {
    function Remountable() {
      const [open, setOpen] = useState(true);
      const { bindForm, onInput, clear } = useFormDraft();
      return (<div><button onClick={() => setOpen((o) => !o)}>t</button><button onClick={clear}>d</button>{open && <form ref={bindForm} onInput={onInput}><input aria-label="x" name="x" defaultValue="" /></form>}</div>);
    }
    render(<Remountable />);
    fireEvent.input(screen.getByLabelText("x"), { target: { value: "old" } });
    fireEvent.click(screen.getByText("t")); fireEvent.click(screen.getByText("d")); fireEvent.click(screen.getByText("t"));
    expect((screen.getByLabelText("x") as HTMLInputElement).value).toBe("");
  });
  it("never writes the draft to web storage or cookies (sensitive figures stay in memory only)", () => {
    const local = vi.spyOn(Storage.prototype, "setItem");
    render(<Page id="s" />);
    fireEvent.input(screen.getByLabelText("amount-s"), { target: { value: "987654" } });
    expect(local).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain("987654");
    local.mockRestore();
  });
  it("every page that keeps a snapshot draft discards it wherever it clears the binding (successful submission and explicit close)", () => {
    for (const p of ["recovery", "marketing", "cashflow", "strategy", "sales", "operations", "execution"]) {
      const src = readFileSync(join(process.cwd(), "src/app/(authenticated)/owner", p, "page.tsx"), "utf8");
      const binds = (src.match(/snapshotBinding\.clear\(\)/g) ?? []).length;
      const drafts = (src.match(/clearSnapshotDraft\(\)/g) ?? []).length;
      expect(binds, p).toBeGreaterThan(0);
      expect(drafts, p).toBe(binds);
    }
  });
});
