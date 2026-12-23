// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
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
