import { IconButton, Text, VStack } from "@chakra-ui/react";
import {
  mapTranscriptionStatus,
  TranscriptionJobStatus as Status,
} from "model";
import { type FunctionComponent, useRef, useState } from "react";
import { ApiError } from "../../client/fetchers";
import { useDeleteTranscription } from "../../hooks/useDeleteTranscription";
import {
  type UseTranscriptionProps,
  useTranscription,
} from "../../hooks/useTranscription";
import { decodeFilename } from "../../utils/filename";
import { MappedIcon } from "../mappedIcon";
import { Alert } from "../ui/alert";
import { Button } from "../ui/button";
import {
  DialogActionTrigger,
  DialogBody,
  DialogCloseTrigger,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Tooltip } from "../ui/tooltip";

export interface DeleteTranscriptionProps extends UseTranscriptionProps {
  /**
   * Called once the dialog has closed, to remove the job from the list. The
   * filename is the one shown to the user.
   */
  onDeleted?: (jobId: string, filename: string) => void;
  /**
   * Where focus goes when the dialog closes after a deletion, since the button
   * that opened it goes with the job.
   */
  finalFocusEl?: () => HTMLElement | null;
}

const FINISHED_STATUSES = [Status.COMPLETED, Status.FAILED];

// The API explains why it refused, which is worth showing. Other failures
// carry nothing the user can act on.
const errorMessage = (error: Error) =>
  error instanceof ApiError && error.status === 409
    ? error.message
    : "Something went wrong. Please try again.";

const DeleteTranscription: FunctionComponent<DeleteTranscriptionProps> = ({
  jobId,
  initialTranscription,
  onDeleted,
  finalFocusEl,
}) => {
  const [open, setOpen] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const { transcription } = useTranscription({ jobId, initialTranscription });
  const {
    deleteTranscription,
    isDeleting,
    isDeleted,
    error,
    reset,
    forgetTranscription,
  } = useDeleteTranscription({ jobId });

  if (!transcription) return null;

  const filename = decodeFilename(transcription.metadata.filename);
  const label = `Delete ${filename}`;

  // Transcribe can't delete a job it's still working on, so the API refuses.
  if (!FINISHED_STATUSES.includes(mapTranscriptionStatus(transcription))) {
    return (
      <Tooltip
        content="You can delete this transcription once it has finished transcribing."
        positioning={{ placement: "left" }}
        portalled
      >
        <IconButton
          aria-label={label}
          aria-disabled
          variant={"outline"}
          colorPalette={"red"}
        >
          <MappedIcon icon={"trash"} />
        </IconButton>
      </Tooltip>
    );
  }

  return (
    <DialogRoot
      role={"alertdialog"}
      open={open && !isDeleted}
      initialFocusEl={() => cancelRef.current}
      finalFocusEl={isDeleted ? finalFocusEl : undefined}
      // Removing the job before the dialog has closed would take the focus
      // with it.
      onExitComplete={() => {
        if (isDeleted) {
          onDeleted?.(jobId, filename);
          forgetTranscription();
        }
      }}
      onOpenChange={(details) => {
        if (isDeleting && !details.open) return;
        setOpen(details.open);
        if (!details.open) reset();
      }}
    >
      <Tooltip content={"Delete"} portalled>
        <DialogTrigger asChild>
          <IconButton
            aria-label={label}
            variant={"outline"}
            colorPalette={"red"}
          >
            <MappedIcon icon={"trash"} />
          </IconButton>
        </DialogTrigger>
      </Tooltip>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete transcription?</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <VStack align={"stretch"} gap={4}>
            <Text>
              This permanently deletes{" "}
              <Text
                as={"span"}
                fontWeight={"semibold"}
                overflowWrap={"anywhere"}
              >
                {filename}
              </Text>{" "}
              and its transcript, along with any summary or translation. You
              can't undo this.
            </Text>
            {error && (
              <Alert
                status={"error"}
                title={"The transcription couldn't be deleted"}
              >
                {errorMessage(error)}
              </Alert>
            )}
          </VStack>
        </DialogBody>
        <DialogFooter>
          <DialogActionTrigger asChild>
            <Button ref={cancelRef} variant={"outline"} disabled={isDeleting}>
              Cancel
            </Button>
          </DialogActionTrigger>
          <Button
            colorPalette={"red"}
            loading={isDeleting}
            loadingText={"Deleting..."}
            onClick={deleteTranscription}
          >
            Delete
          </Button>
        </DialogFooter>
        <DialogCloseTrigger disabled={isDeleting} />
      </DialogContent>
    </DialogRoot>
  );
};

export default DeleteTranscription;
