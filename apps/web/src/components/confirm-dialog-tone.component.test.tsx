import { render, screen } from "@testing-library/react";
import { ConfirmDialog } from "@acropora/ui";
import { describe, expect, it, vi } from "vitest";

/*
  A MEGERŐSÍTŐ DIALÓGUS JELLEGE (Balázs 2026-11-30, acrobot 63809): a piros gomb a romboló műveleté; egy olyan megerősítés, ami nem veszít el
  semmit („Mégis kiküldöm", „Mégis csatolom"), akcentus színű gombot kap. MI PIROSIT: ha az alapérték nem piros (egy romboló hívóhely, amely nem
  ad meg tone-t, észrevétlenül szelíd lenne); ha az `accent` gomb piros marad; ha az `accent` dialógus rózsaszín keretet kap; ha a Mégsem gomb
  vagy a felirat változik.
*/
const base = {
  open: true,
  title: "Kérdés",
  consequence: "Mi történik.",
  recovery: "Honnan szerezhető vissza.",
  confirmLabel: "Megerősítem",
  onConfirm: vi.fn(),
  onCancel: vi.fn(),
};

describe("ConfirmDialog tone", () => {
  it("by default the confirm button and the frame are red (destructive callers keep their look)", () => {
    render(<ConfirmDialog {...base} />);
    const dialog = screen.getByRole("dialog");
    expect(dialog.className).toMatch(/border-rose-200/);
    expect(
      screen.getByRole("button", { name: "Megerősítem" }).className,
    ).toMatch(/bg-rose-600/);
  });

  it('with tone="accent" the confirm button is the accent colour and the frame is neutral', () => {
    render(<ConfirmDialog {...base} tone="accent" />);
    const dialog = screen.getByRole("dialog");
    expect(dialog.className).not.toMatch(/rose/);
    const confirm = screen.getByRole("button", { name: "Megerősítem" });
    expect(confirm.className).toMatch(/bg-action/);
    expect(confirm.className).not.toMatch(/rose/);
    expect(screen.getByRole("button", { name: "Mégsem" })).toBeTruthy();
  });
});
