import type { Meta, StoryObj } from "@storybook/nextjs";
import type { Rpid } from "model";
import { useState } from "react";
import { expect, fn, mocked, waitFor } from "storybook/test";
import { useFeatures } from "../../hooks/useFeatures";
import { type UseRpidsState, useRpids } from "../../hooks/useRpids";
import { RequireResearchPlan } from "./requireResearchPlan";

const RPIDS: Rpid[] = [
  { rpid: "A1B2C3D4", title: "Oral histories of Queensland flood recovery" },
];

const STEPS = "The upload steps appear here.";
const NO_PLANS = "You have no active data management plans.";
const FAILED = "Your data management plans could not be retrieved.";

type State = Omit<UseRpidsState, "refetch">;

const answer = (rpids: Rpid[] | undefined, isError = false): State => ({
  rpids,
  isError,
  isLoading: false,
  isFetched: true,
});

const PLANS = answer(RPIDS);
const NONE = answer([]);
const FAILURE = answer(undefined, true);
const LOADING: State = {
  rpids: undefined,
  isError: false,
  isLoading: true,
  isFetched: false,
};

/**
 * Starts with the first state and moves to the next at each refetch. A
 * refetch with no state left never settles, and shows what react-query
 * reports while it runs.
 */
const mockStates = (first: State, ...next: State[]) => {
  let state = first;
  let rerender = () => {};
  const refetch = fn(() => {
    const settled = next.shift();
    if (settled) {
      state = settled;
      rerender();
      return Promise.resolve(settled);
    }
    if (!state.rpids) {
      state = { ...state, isError: false, isLoading: true };
      rerender();
    }
    return new Promise<State>(() => {});
  });
  mocked(useRpids).mockImplementation(() => {
    const [, setRenders] = useState(0);
    rerender = () => setRenders((renders) => renders + 1);
    return { ...state, refetch };
  });
};

/** Refetches as react-query does in the background, such as on window focus. */
const backgroundRefetch = () =>
  mocked(useRpids).mock.results.at(-1)?.value.refetch();

const meta = {
  title: "Components/RequireResearchPlan",
  component: RequireResearchPlan,
  args: { children: STEPS },
  beforeEach: () => {
    mocked(useFeatures).mockReturnValue({
      features: { rpid: true },
      isLoading: false,
      isError: false,
    });
    mockStates(PLANS);
  },
} satisfies Meta<typeof RequireResearchPlan>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Plans: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByText(STEPS)).toBeVisible();
  },
};

export const RpidFeatureOff: Story = {
  name: "RPID feature off",
  beforeEach: () => {
    mocked(useFeatures).mockReturnValue({
      features: { rpid: false },
      isLoading: false,
      isError: false,
    });
    mockStates({ ...LOADING, isLoading: false });
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(STEPS)).toBeVisible();
  },
};

export const FeaturesLoading: Story = {
  beforeEach: () => {
    mocked(useFeatures).mockReturnValue({
      features: undefined,
      isLoading: true,
      isError: false,
    });
    mockStates({ ...LOADING, isLoading: false });
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Loading...")).toBeVisible();
    await expect(canvas.queryByText(STEPS)).not.toBeInTheDocument();
  },
};

export const Loading: Story = {
  beforeEach: () => {
    mockStates(LOADING);
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Loading...")).toBeVisible();
    await expect(canvas.queryByText(STEPS)).not.toBeInTheDocument();
  },
};

export const InProgress: Story = {
  args: { inProgress: true },
  beforeEach: () => {
    mockStates(NONE);
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(STEPS)).toBeVisible();
  },
};

export const NoPlans: Story = {
  beforeEach: () => {
    mockStates(NONE, NONE);
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText(NO_PLANS)).toBeVisible();
    await expect(canvas.queryByText(STEPS)).not.toBeInTheDocument();
    await expect(
      canvas.getByRole("link", { name: /Data Management Planner/ }),
    ).toHaveAttribute("target", "_blank");

    const button = canvas.getByRole("button", { name: "Check again" });
    await userEvent.click(button);
    await waitFor(() =>
      expect(canvas.getByRole("status")).toHaveTextContent(NO_PLANS),
    );
    await expect(button).toHaveFocus();
    await expect(button).toHaveAttribute("aria-busy", "false");
  },
};

export const NoPlansChecking: Story = {
  beforeEach: () => {
    mockStates(NONE);
  },
  play: async ({ canvas, userEvent }) => {
    const button = canvas.getByRole("button", { name: "Check again" });
    await userEvent.click(button);
    await expect(button).toHaveAccessibleName("Checking...");
    await expect(button).toHaveFocus();
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAttribute("aria-busy", "true");

    await userEvent.click(button);
    await expect(
      mocked(useRpids).mock.results.at(-1)?.value.refetch,
    ).toHaveBeenCalledTimes(1);
    await expect(canvas.getByRole("status")).toBeEmptyDOMElement();
  },
};

export const NoPlansThenFailed: Story = {
  beforeEach: () => {
    mockStates(NONE, FAILURE);
  },
  play: async ({ canvas, userEvent }) => {
    const button = canvas.getByRole("button", { name: "Check again" });
    await userEvent.click(button);
    await waitFor(() =>
      expect(canvas.getByRole("alert")).toHaveTextContent(FAILED),
    );
    await expect(
      canvas.getByText(FAILED, { ignore: "[role=alert]" }),
    ).toBeVisible();
    await expect(button).toHaveFocus();
  },
};

export const Failed: Story = {
  beforeEach: () => {
    mockStates(FAILURE, FAILURE);
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText(FAILED)).toBeVisible();
    await expect(canvas.queryByText(STEPS)).not.toBeInTheDocument();
    await expect(
      canvas.getByRole("link", { name: "eresearch@qut.edu.au" }),
    ).toHaveAttribute("href", "mailto:eresearch@qut.edu.au");
    await expect(
      canvas.getByRole("link", { name: /Data Management Planner/ }),
    ).toHaveAttribute("target", "_blank");

    const button = canvas.getByRole("button", { name: "Check again" });
    await userEvent.click(button);
    await waitFor(() =>
      expect(canvas.getByRole("alert")).toHaveTextContent(FAILED),
    );
    await expect(button).toHaveFocus();
  },
};

export const FailedChecking: Story = {
  beforeEach: () => {
    mockStates(FAILURE);
  },
  play: async ({ canvas, userEvent }) => {
    const button = canvas.getByRole("button", { name: "Check again" });
    await userEvent.click(button);
    await expect(canvas.getByText(FAILED)).toBeVisible();
    await expect(button).toHaveAccessibleName("Checking...");
    await expect(button).toHaveFocus();
    await expect(button).toHaveAttribute("aria-busy", "true");
  },
};

export const PlanFound: Story = {
  beforeEach: () => {
    mockStates(NONE, PLANS);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(canvas.getByText(STEPS)).toHaveFocus());
  },
};

export const CachedPlansGone: Story = {
  beforeEach: () => {
    mockStates(PLANS, NONE, PLANS);
  },
  play: async ({ canvas, step }) => {
    await expect(canvas.getByText(STEPS)).toBeVisible();

    await step("A background refetch finds no plans", async () => {
      backgroundRefetch();
      await expect(await canvas.findByText(NO_PLANS)).toBeVisible();
      await expect(canvas.queryByText(STEPS)).not.toBeInTheDocument();
      await expect(canvas.getByRole("status")).toBeEmptyDOMElement();
      await expect(
        canvas.getByRole("button", { name: "Check again" }),
      ).not.toHaveFocus();
    });

    await step("A background refetch finds a plan", async () => {
      backgroundRefetch();
      await expect(await canvas.findByText(STEPS)).toBeVisible();
      await expect(canvas.getByText(STEPS)).not.toHaveFocus();
    });
  },
};
