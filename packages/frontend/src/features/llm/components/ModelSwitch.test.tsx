import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const { mutate, connection, tight } = vi.hoisted(() => ({ mutate: vi.fn(), connection: { data: {} as object }, tight: { on: true } }));
vi.mock("../lib/llmApi", () => ({
  useLlmConnection: () => connection,
  useLlmProfiles: () => ({ isPending: false, mutate }),
  useProfileModels: () => ({ data: { models: ["small", "large"] } }),
}));
vi.mock("@/components/ui/Toasts", () => ({ useToast: () => ({ push: () => {} }) }));
vi.mock("@/hooks/useUndrawn", () => ({ useUndrawn: () => [tight.on, () => {}] }));
import { ModelSwitch } from "./ModelSwitch";

const profiles = [
  { id: "a", name: "Desk", provider: "openai", model: "small" },
  { id: "b", name: "Shelf", provider: "openai", model: "" },
];
beforeEach(() => { mutate.mockClear(); tight.on = true; connection.data = { in_use: "a", in_use_model: "", profiles }; });
afterEach(cleanup);
const pick = (name: RegExp) => {
  fireEvent.click(screen.getByRole("button", { name: /^Model/ }));
  fireEvent.mouseDown(screen.getByRole("option", { name }));
  return mutate.mock.calls[0]?.[0];
};

it("without room for the provider, picks a model of the connection in use", () => {
  render(<ModelSwitch />);
  expect(pick(/large/)).toEqual({ op: "use", id: "a", model: "large" });
});

it("without room for the provider, switches to another connection", () => {
  render(<ModelSwitch />);
  expect(pick(/Shelf/)).toEqual({ op: "use", id: "b", model: "" });
});

it("without room for the provider, offers the connections with none in use", () => {
  connection.data = { in_use: "", in_use_model: "", profiles };
  render(<ModelSwitch />);
  expect(screen.getByRole("button", { name: /^Model/ })).toHaveTextContent("No provider");
  expect(pick(/Desk/)).toEqual({ op: "use", id: "a", model: "" });
});

it("with room for the provider, the model's menu has only its models", () => {
  tight.on = false;
  render(<ModelSwitch />);
  fireEvent.click(screen.getByRole("button", { name: /^Model/ }));
  expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["smallDefault", "large"]);
});
