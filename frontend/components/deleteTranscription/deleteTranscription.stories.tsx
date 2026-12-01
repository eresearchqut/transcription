import { Heading, VisuallyHidden, VStack } from "@chakra-ui/react";
import type { Meta, StoryObj } from "@storybook/nextjs";
import type { Transcription } from "model";
import { useRef, useState } from "react";
import { expect, fn, mocked, screen, waitFor } from "storybook/test";
import { ApiError } from "../../client/fetchers";
import {
  type UseDeleteTranscriptionState,
  useDeleteTranscription,
} from "../../hooks/useDeleteTranscription";
import { decodeFilename } from "../../utils/filename";
import { DeleteTranscription } from "./";

const JOB_ID = "2e9b38b5-1df0-4841-8308-f174fb88aac7";

const transcription = (
  status: string,
  jobId = JOB_ID,
  filename = "Interview%20with%20participant%2012.mp3",
): Transcription => ({
  pk: "identity",
  sk: jobId,
  metadata: {
    filetype: "userUploadedFile",
    languagecode: "en-AU",
    mimetype: "audio/mpeg",
    filename,
    generatesummary: "false",
    enablepiiredaction: "false",
  },
  date: "2026-12-01T01:00:00.000Z",
  downloadKey: `users/identity/${jobId}.json`,
  ttl: 1_800_000_000,
  jobStatusUpdated: { detail: { TranscriptionJobStatus: status } },
  uploadEvent: {
    object: { size: 1_292_288, key: `users/identity/${jobId}.upload` },
  },
});

const deleteTranscription = fn();

const hookState = (
  state: Partial<UseDeleteTranscriptionState>,
): UseDeleteTranscriptionState => ({
  deleteTranscription,
  isDeleting: false,
  isDeleted: false,
  error: null,
  reset: fn(),
  forgetTranscription: fn(),
  ...state,
});

const meta = {
  title: "Components/DeleteTranscription",
  component: DeleteTranscription,
  args: {
    jobId: JOB_ID,
    initialTranscription: transcription("COMPLETED"),
    onDeleted: fn(),
  },
  beforeEach: () => {
    mocked(useDeleteTranscription).mockReturnValue(hookState({}));
  },
} satisfies Meta<typeof DeleteTranscription>;

export default meta;

type Story = StoryObj<typeof meta>;

const openDialog = async (
  { canvas, userEvent }: Parameters<NonNullable<Story["play"]>>[0],
  filename = "Interview with participant 12.mp3",
) => {
  await userEvent.click(
    canvas.getByRole("button", { name: `Delete ${filename}` }),
  );
  return screen.findByRole("alertdialog");
};

export const Primary: Story = {
  play: async (context) => {
    const dialog = await openDialog(context);
    await expect(dialog).toHaveTextContent("Interview with participant 12.mp3");
    await context.userEvent.click(
      screen.getByRole("button", { name: "Delete" }),
    );
    await expect(deleteTranscription).toHaveBeenCalled();
  },
};

export const Transcribing: Story = {
  args: { initialTranscription: transcription("IN_PROGRESS") },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("button", {
        name: "Delete Interview with participant 12.mp3",
      }),
    ).toHaveAttribute("aria-disabled", "true");
  },
};

export const Deleting: Story = {
  beforeEach: () => {
    mocked(useDeleteTranscription).mockReturnValue(
      hookState({ isDeleting: true }),
    );
  },
  play: async (context) => {
    await openDialog(context);
    await expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  },
};

export const Failed: Story = {
  beforeEach: () => {
    mocked(useDeleteTranscription).mockReturnValue(
      hookState({
        error: new ApiError(
          "This transcription can't be deleted until it has finished transcribing.",
          409,
        ),
      }),
    );
  },
  play: async (context) => {
    const dialog = await openDialog(context);
    await expect(dialog).toHaveTextContent(
      "The transcription couldn't be deleted",
    );
  },
};

const LIST = [
  transcription("COMPLETED", JOB_ID, "First%20interview.mp3"),
  transcription(
    "FAILED",
    "6f1d2c3b-4a5e-4f60-8b7a-9c0d1e2f3a4b",
    "Second%20interview.mp3",
  ),
];

/** Removes a deleted job from a list, as both pages do. */
const DeletableList = () => {
  const [transcriptions, setTranscriptions] = useState(LIST);
  const [announcement, setAnnouncement] = useState("");
  const headingRef = useRef<HTMLHeadingElement>(null);
  return (
    <VStack align={"flex-start"}>
      <Heading ref={headingRef} tabIndex={-1}>
        Transcriptions
      </Heading>
      {transcriptions.map((item) => (
        <VStack key={item.sk} align={"flex-start"}>
          {decodeFilename(item.metadata.filename)}
          <DeleteTranscription
            jobId={item.sk}
            initialTranscription={item}
            finalFocusEl={() => headingRef.current}
            onDeleted={(jobId, filename) => {
              setTranscriptions((current) =>
                current.filter(({ sk }) => sk !== jobId),
              );
              setAnnouncement(`Deleted ${filename}`);
            }}
          />
        </VStack>
      ))}
      <VisuallyHidden role={"status"}>{announcement}</VisuallyHidden>
    </VStack>
  );
};

export const DeletedFromAList: Story = {
  render: () => <DeletableList />,
  beforeEach: () => {
    // Deletes as soon as it is asked to, keeping each row's own state.
    mocked(useDeleteTranscription).mockImplementation(() => {
      const [isDeleted, setIsDeleted] = useState(false);
      return hookState({
        deleteTranscription: () => setIsDeleted(true),
        isDeleted,
      });
    });
  },
  play: async (context) => {
    await openDialog(context, "First interview.mp3");
    await context.userEvent.click(
      screen.getByRole("button", { name: "Delete" }),
    );

    await waitFor(() =>
      expect(
        context.canvas.queryByRole("button", {
          name: "Delete First interview.mp3",
        }),
      ).not.toBeInTheDocument(),
    );
    await expect(
      context.canvas.getByRole("heading", { name: "Transcriptions" }),
    ).toHaveFocus();
    await expect(context.canvas.getByRole("status")).toHaveTextContent(
      "Deleted First interview.mp3",
    );
    await expect(
      context.canvas.getByRole("button", {
        name: "Delete Second interview.mp3",
      }),
    ).toBeInTheDocument();
  },
};
