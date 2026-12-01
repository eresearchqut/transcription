import { Box, HStack, Spinner, Stack, Text, VStack } from "@chakra-ui/react";
import { lowerCase } from "lodash";
import {
  enableGenerateSummary,
  enableTranslation,
  isTranslationFailed,
  mapTranscriptionStatus,
  SUPPORTED_TRANSLATION_LANGUAGES as supportedTranslationLanguages,
  TranscriptionJobStatus,
} from "model";
import type { FunctionComponent } from "react";
import {
  type UseTranscriptionProps,
  useTranscription,
} from "../../hooks/useTranscription";
import {
  DeleteTranscription,
  type DeleteTranscriptionProps,
} from "../deleteTranscription";
import { MappedIcon } from "../mappedIcon";
import { TranscriptionDownloadOptions } from "../transcriptionDownloadOptions/transcriptionDownloadOptions";
import { Alert } from "../ui/alert";
import { ProgressBar, ProgressLabel, ProgressRoot } from "../ui/progress";

export interface TranscriptionJobProgress {
  status?: TranscriptionJobStatus;
}

export interface FileTranscriptionProgressProps
  extends Pick<UseTranscriptionProps, "jobId"> {
  filename: string;
  uploadProgress: number;
  isPreparingUpload?: boolean;
  uploadFailed?: boolean;
  onPlayClick: (
    mediaUrl: string,
    transcriptUrl: string,
    summary?: string,
    languages?: (string | undefined)[],
    speakers?: string[],
  ) => void;
  onDeleted?: DeleteTranscriptionProps["onDeleted"];
  deletedFocusEl?: DeleteTranscriptionProps["finalFocusEl"];
}

const isUploadComplete = (progress: number) => progress === 100;
const UploadProgressStatus = ({
  isPreparingUpload,
  failed,
  progress,
  processingText,
  completedText,
}: {
  isPreparingUpload?: boolean;
  failed?: boolean;
  progress: number;
  processingText: string;
  completedText: string;
}) => {
  if (failed) {
    return (
      <Text>
        <MappedIcon icon={"exclamation-circle"} color={"red.600"} mr={2} />
        Upload failed. Please try again.
      </Text>
    );
  }

  if (isPreparingUpload) {
    return (
      <Text>
        <Spinner mr={2} size={"sm"} />
        Preparing upload...
      </Text>
    );
  }

  return progress < 100 ? (
    <ProgressRoot width={"full"} striped value={progress}>
      <ProgressLabel>{processingText}</ProgressLabel>
      <ProgressBar />
    </ProgressRoot>
  ) : (
    <Text>
      <MappedIcon icon={"check-circle"} color={"green.600"} mr={2} mb={1} />
      {completedText}
    </Text>
  );
};

const TranscriptionProgressStatus = ({ status }: TranscriptionJobProgress) => {
  const iconProps = { mr: 2, mb: 1 };
  return (
    <Text as={"div"}>
      {status === TranscriptionJobStatus.IN_PROGRESS ? (
        <Spinner mr={2} size={"sm"} />
      ) : status === TranscriptionJobStatus.COMPLETED ? (
        <MappedIcon icon={"check-circle"} {...iconProps} color={"green.600"} />
      ) : status === TranscriptionJobStatus.FAILED ? (
        <MappedIcon
          icon={"exclamation-circle"}
          {...iconProps}
          color={"red.600"}
        />
      ) : (
        <MappedIcon icon={"clock"} {...iconProps} color={"yellow.600"} />
      )}
      {`Transcription ${lowerCase((status ?? "PENDING")?.split("_").join(" "))}`}
      {![TranscriptionJobStatus.COMPLETED, TranscriptionJobStatus.FAILED].find(
        (s) => s === status,
      ) && "..."}
    </Text>
  );
};

const GenerateSummaryStatus = ({
  summaryKey,
}: {
  summaryKey: string | undefined;
}) => {
  const iconProps = { mr: 2, mb: 1 };
  return (
    <Box>
      {!summaryKey ? (
        <>
          <Spinner size={"sm"} mr={1} /> Generating summary
        </>
      ) : (
        <>
          <MappedIcon
            icon={"check-circle"}
            {...iconProps}
            color={"green.600"}
          />
          Summary generated
        </>
      )}
    </Box>
  );
};

const TranslationStatus = ({
  targetLanguage,
  translationKey,
  failed,
}: {
  targetLanguage: string | undefined;
  translationKey: string | undefined;
  failed: boolean;
}) => {
  const iconProps = { mr: 2, mb: 1 };
  const languageName =
    (supportedTranslationLanguages as Record<string, string>)[
      targetLanguage ?? ""
    ] ?? targetLanguage;
  if (failed) {
    return (
      <Box>
        <MappedIcon
          icon={"exclamation-circle"}
          {...iconProps}
          color={"red.600"}
        />
        Translation to {languageName} failed
      </Box>
    );
  }
  return (
    <Box>
      {!translationKey ? (
        <>
          <Spinner size={"sm"} mr={1} /> Translating to {languageName}
        </>
      ) : (
        <>
          <MappedIcon
            icon={"check-circle"}
            {...iconProps}
            color={"green.600"}
          />
          Translation ready
        </>
      )}
    </Box>
  );
};

export const TranscriptionProgress: FunctionComponent<
  FileTranscriptionProgressProps
> = ({
  jobId,
  filename,
  uploadProgress,
  isPreparingUpload,
  uploadFailed,
  onPlayClick,
  onDeleted,
  deletedFocusEl,
}) => {
  const { transcription, isTranscribeCompleted, isPipelineCompleted } =
    useTranscription({ jobId, enabled: !uploadFailed });
  const transcriptionStatus = mapTranscriptionStatus(transcription);
  const uploadCompleted = !uploadFailed && isUploadComplete(uploadProgress);
  const isTranscribeJobCompleted = transcriptionStatus === "COMPLETED";
  const failed =
    uploadFailed || transcriptionStatus === TranscriptionJobStatus.FAILED;

  return (
    <Alert
      key={filename}
      title={
        <Text pl={2} fontSize={"lg"} wordBreak={"break-word"}>
          {filename}
        </Text>
      }
      status={isPipelineCompleted ? "success" : failed ? "error" : "info"}
      icon={
        <MappedIcon
          boxSize={[10, 12]}
          my={"auto"}
          icon={
            isTranscribeJobCompleted
              ? "file-check"
              : failed
                ? "file-alert"
                : "file"
          }
        />
      }
    >
      <Stack
        direction={{ base: "column", sm: "row" }}
        pl={2}
        justifyContent={{ sm: "space-between" }}
      >
        <VStack align={"flex-start"} gap={0} flexGrow={2}>
          <UploadProgressStatus
            isPreparingUpload={isPreparingUpload}
            failed={uploadFailed}
            progress={uploadProgress}
            processingText={"Uploading. Please do not close your browser..."}
            completedText={"Upload successful"}
          />
          {uploadCompleted && (
            <TranscriptionProgressStatus status={transcriptionStatus} />
          )}
          {isTranscribeJobCompleted &&
            enableGenerateSummary(transcription!) && (
              <GenerateSummaryStatus summaryKey={transcription?.summaryKey} />
            )}
          {isTranscribeJobCompleted && enableTranslation(transcription!) && (
            <TranslationStatus
              targetLanguage={transcription?.metadata.targetlanguage}
              translationKey={transcription?.translationKey}
              failed={isTranslationFailed(transcription!)}
            />
          )}
        </VStack>
        <HStack gap={2} align={"flex-start"}>
          {isTranscribeCompleted && (
            <TranscriptionDownloadOptions
              initialTranscription={transcription!}
              handlePlayClick={onPlayClick}
            />
          )}
          {transcription && (
            <DeleteTranscription
              jobId={jobId}
              initialTranscription={transcription}
              onDeleted={onDeleted}
              finalFocusEl={deletedFocusEl}
            />
          )}
        </HStack>
      </Stack>
    </Alert>
  );
};

export default TranscriptionProgress;
