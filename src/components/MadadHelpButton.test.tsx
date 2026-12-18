import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MadadHelpButton } from "./MadadHelpButton";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { functions: { invoke } },
}));

describe("Madad help calls", () => {
  it("does not initiate a call through pointer or keyboard activation", () => {
    render(<MadadHelpButton />);
    const button = screen.getByRole("button", { name: "Madad help call" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.keyDown(button, { key: " " });
    expect(invoke).not.toHaveBeenCalled();
  });
});