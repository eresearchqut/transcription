import { Text, VisuallyHidden, VStack } from "@chakra-ui/react";
import type { OpenChangeDetails } from "@zag-js/dialog";
import { uploadData } from "aws-amplify/storage";
import { pick } from "lodash";
import { useRef, useState } from "react";
import { v4 as uuid } from "uuid";
import { MediaPlayerDrawer } from "@/components/mediaPlayerDrawer";
import type { MediaPlayerDrawerProps } from "@/components/mediaPlayerDrawer/mediaPlayerDrawer";
import { MediaUpload, type TranscribeProps } from "@/components/mediaUpload";
import { TranscriptionProgress } from "@/components/transcriptionProgress";
import type { NextPageWithLayout } from "@/pages/_app";
import { putter } from "../client/fetchers";
import { useAnalytics } from "../context/analytics-context";
import { useAuth } from "../context/auth-context";
import AuthenticatedLayout from "../layout/authenticatedLayout";
import { encodeFilename } from "../utils/filename";

const API_ENDPOINT =
  process.env.NEXT_PUBLIC_API_ENDPOINT || "http://localhost:3001";

interface UploadProps {
  filename: string;
  uploadProgressPercent: number;
  isPreparingUpload: boolean;
  uploaded: boolean;
  uploadFailed?: boolean;
  transcriptionProgress: any;
  deleted?: boolean;
}

const Upload: NextPageWithLayout = () => {
  const { user, getCurrentSession } = useAuth();

  const [play, setPlay] = useState<
    Pick<
      MediaPlayerDrawerProps,
      "mediaUrl" | "transcriptUrl" | "summary" | "languages" | "speakers"
    >
  >({} as MediaPlayerDrawerProps);
  const [open, setOpen] = useState(false);
  const { track } = useAnalytics();
  const onMediaPlayerOpenChange = (e: OpenChangeDetails) => setOpen(e.open);
  const onPlayClick = (
    mediaUrl: string,
    transcriptUrl: string,
    summary?: string,
    languages?: (string | undefined)[],
    speakers?: string[],
  ) => {
    setPlay({
      mediaUrl,
      transcriptUrl,
      summary,
      languages,
      speakers,
    });
    setOpen(true);
    track("open-player");
  };

  const [uploadProps, setUploadProps] = useState<Record<string, UploadProps>>(
    {},
  );

  const uploadFiles = (transcribeProps: TranscribeProps, files: File[]) => {
    // While the usage log is on, the upload handler rejects uploads from an
    // identity whose username this hasn't recorded.
    const userRecorded = putter({ apiUrl: API_ENDPOINT, resource: "user" });
    const uploadFile = (
      file: File,
      {
        languages,
        enablePiiRedaction,
        generateSummary,
        targetLanguage,
        rpid,
      }: TranscribeProps,
    ) => {
      const id = uuid();
      const key = `users/${user!.id}/${id}.upload`;
      const metadata = {
        filename: encodeFilename(file.name),
        mimetype: file.type,
        filetype: "userUploadedFile",
        languages: languages.join(","),
        enablePiiRedaction: JSON.stringify(enablePiiRedaction),
        generateSummary: JSON.stringify(generateSummary),
        targetLanguage: targetLanguage ?? "",
        rpid: rpid ?? "",
      };

      track(
        "upload-file",
        pick(metadata, [
          "mimetype",
          "languages",
          "enablePiiRedaction",
          "generateSummary",
          "targetLanguage",
          "rpid",
        ]),
      );

      setUploadProps((current) => {
        return {
          ...current,
          [id]: {
            filename: file.name,
            uploadProgressPercent: 0,
            isPreparingUpload: true,
            uploaded: false,
            transcriptionProgress: undefined,
          },
        };
      });

      userRecorded
        .then(() => getCurrentSession())
        .then(() =>
          uploadData({
            path: key,
            data: file,
            options: {
              contentDisposition: `attachment; filename = ${metadata.filename}`,
              metadata,
              onProgress: ({ transferredBytes, totalBytes }) => {
                const progressPercent =
                  (transferredBytes / (totalBytes ?? 1)) * 100;

                setUploadProps((current) => {
                  // Amplify keeps uploading a multipart upload's other parts
                  // after one fails, and they report progress after the
                  // failure, or after the user has cleared the entry.
                  if (!current[id] || current[id].uploadFailed) return current;
                  return {
                    ...current,
                    [id]: {
                      ...current[id],
                      uploadProgressPercent: progressPercent,
                      isPreparingUpload: false,
                      uploaded: false,
                    },
                  };
                });
              },
            },
          }).result.then(() => {
            setUploadProps((current) => {
              if (!current[id]) return current;
              return {
                ...current,
                [id]: {
                  ...current[id],
                  uploadProgressPercent: 100,
                  isPreparingUpload: false,
                  uploaded: true,
                },
              };
            });
          }),
        )
        .catch((error) => {
          console.error("Upload failed", error);
          setUploadProps((current) => {
            if (!current[id]) return current;
            return {
              ...current,
              [id]: {
                ...current[id],
                isPreparingUpload: false,
                uploaded: false,
                uploadFailed: true,
              },
            };
          });
        });
    };

    files.forEach((file) => {
      void uploadFile(file, transcribeProps);
    });
  };

  const uploadsRef = useRef<HTMLDivElement>(null);
  const [announcement, setAnnouncement] = useState("");

  // A deleted upload is kept, hidden, so the batch it was part of still counts
  // as complete.
  const onDeleted = (jobId: string, filename: string) => {
    setUploadProps((current) => {
      if (!current[jobId]) return current;
      return { ...current, [jobId]: { ...current[jobId], deleted: true } };
    });
    setAnnouncement(`Deleted ${filename}`);
  };

  const uploadEntries = Object.entries(uploadProps);
  const uploadsComplete =
    uploadEntries.length > 0 &&
    uploadEntries.every(([, p]) => p.uploaded || p.uploadFailed);
  const shownEntries = uploadEntries.filter(([, p]) => !p.deleted);

  return (
    <>
      <VStack gap={4} align="stretch">
        <MediaUpload
          onSubmit={uploadFiles}
          identityId={user?.id}
          uploadsComplete={uploadsComplete}
          onClearUploads={() => setUploadProps({})}
        >
          <VStack ref={uploadsRef} tabIndex={-1} align={"stretch"} gap={4}>
            {shownEntries.length > 0 ? (
              shownEntries.map(
                ([
                  key,
                  {
                    filename,
                    uploadProgressPercent,
                    isPreparingUpload,
                    uploadFailed,
                  },
                ]) => (
                  <TranscriptionProgress
                    key={key}
                    jobId={key}
                    filename={filename}
                    uploadProgress={uploadProgressPercent}
                    isPreparingUpload={isPreparingUpload}
                    uploadFailed={uploadFailed}
                    onPlayClick={onPlayClick}
                    onDeleted={onDeleted}
                    deletedFocusEl={() => uploadsRef.current}
                  />
                ),
              )
            ) : uploadEntries.length > 0 ? (
              <Text>You have deleted the files you uploaded.</Text>
            ) : (
              <Text>
                Your files are uploading. Their progress will appear here.
              </Text>
            )}
          </VStack>
        </MediaUpload>
        <VisuallyHidden role={"status"}>{announcement}</VisuallyHidden>
      </VStack>
      <MediaPlayerDrawer
        mediaUrl={play?.mediaUrl}
        transcriptUrl={play?.transcriptUrl}
        summary={play?.summary}
        languages={play?.languages}
        speakers={play?.speakers}
        open={open}
        onOpenChange={onMediaPlayerOpenChange}
      />
    </>
  );
};

Upload.getLayout = (page) => {
  return (
    <AuthenticatedLayout isLanding={false} pageTitle={"Upload Media"}>
      {page}
    </AuthenticatedLayout>
  );
};

export default Upload;
