import type { Transcription } from "model";
import { TranscriptionJobStatus } from "model";

import { toUsageRecord } from "../../src/service/usageService";

const IDENTITY_ID = "76c65a59-1c57-489b-be96-020ceaa9675a";
const JOB_ID = "2e9b38b5-1df0-4841-8308-f174fb88aac7";

const transcription = (overrides: Partial<Transcription> = {}) =>
  ({
    pk: IDENTITY_ID,
    sk: JOB_ID,
    date: "2026-08-06T01:02:03.000Z",
    metadata: {
      filename: "Confidential%20interview.wav",
      filetype: "userUploadedFile",
      mimetype: "audio/wav",
      languages: "en-AU,fr-FR",
      enablepiiredaction: "false",
      generatesummary: "true",
      targetlanguage: "es",
      rpid: "RPID-1234",
    },
    uploadEvent: { object: { key: "users/x/y.upload", size: 1292288 } },
    ...overrides,
  }) as unknown as Transcription;

describe("usageService", () => {
  it("maps the metered units and dimensions of a job", () => {
    const record = toUsageRecord(
      transcription({
        rpid: "RPID-1234",
        username: "testuid",
        mediaFormat: "wav",
        audioSeconds: 128.4,
        summaryUsage: { inputTokens: 900, outputTokens: 120 },
        summaryJob: {
          status: "COMPLETED",
          modelId: "au.anthropic.claude-haiku-5-5",
        },
        translationCharacters: 4321,
        translationJob: {
          jobId: "tjid",
          status: "COMPLETED",
          startedAt: "2026-08-06T01:10:00.000Z",
          completedAt: "2026-08-06T01:25:00.000Z",
        },
      }),
    );

    expect(record).toEqual(
      expect.objectContaining({
        pk: `USER#${IDENTITY_ID}`,
        sk: `JOB#${JOB_ID}`,
        identityId: IDENTITY_ID,
        jobId: JOB_ID,
        rpid: "RPID-1234",
        username: "testuid",
        sourceLanguages: ["en-AU", "fr-FR"],
        targetLanguage: "es",
        mimeType: "audio/wav",
        mediaFormat: "wav",
        piiRedaction: false,
        summaryRequested: true,
        translationRequested: true,
        bytesUploaded: 1292288,
        audioSeconds: 128.4,
        summaryModel: "au.anthropic.claude-haiku-5-5",
        summaryInputTokens: 900,
        summaryOutputTokens: 120,
        summaryStatus: "COMPLETED",
        translationCharacters: 4321,
        translationStatus: "COMPLETED",
        translationStartedAt: "2026-08-06T01:10:00.000Z",
        translationCompletedAt: "2026-08-06T01:25:00.000Z",
        usageMonth: "2026-08",
        startedAt: "2026-08-06T01:02:03.000Z",
        updatedAt: "2026-08-06T01:02:03.000Z",
      }),
    );
  });

  it("keys byRpid only on an RPID the DMP confirmed", () => {
    const record = toUsageRecord(
      transcription({
        jobStatusUpdated: {
          detail: {
            TranscriptionJobStatus: "FAILED",
            FailureReason:
              "The Research Plan ID (RPID) RPID-1234 can't be used with QUT Transcribe.",
          },
        },
      }),
    );

    expect(record.rpid).toBeUndefined();
  });

  it("retains no content, filename, or storage keys", () => {
    const record = toUsageRecord(
      transcription({
        downloadKey: `users/${IDENTITY_ID}/${JOB_ID}.json`,
        summaryKey: `users/${IDENTITY_ID}/summary/${JOB_ID}`,
        translationKey: `users/${IDENTITY_ID}/translations/${JOB_ID}/es`,
      }),
    );

    const serialised = JSON.stringify(record);
    expect(serialised).not.toContain("Confidential");
    expect(serialised).not.toContain("filename");
    expect(serialised).not.toContain("downloadKey");
    expect(serialised).not.toContain("summaryKey");
    expect(serialised).not.toContain("translationKey");
    expect(serialised).not.toContain("users/");
  });

  it("leaves a multi-language job's language until Transcribe identifies it", () => {
    const started = transcription({
      transcriptionResponse: {
        TranscriptionJob: {
          TranscriptionJobStatus: TranscriptionJobStatus.IN_PROGRESS,
          LanguageOptions: ["en-AU", "fr-FR"],
        },
      },
    });

    const record = toUsageRecord(started);
    expect(record.resolvedLanguage).toBeUndefined();
    expect(record.status).toEqual(TranscriptionJobStatus.IN_PROGRESS);
    expect(record.completedAt).toBeUndefined();

    expect(
      toUsageRecord({ ...started, identifiedLanguage: "fr-FR" })
        .resolvedLanguage,
    ).toEqual("fr-FR");
  });

  it("records the language a single-language job was started with", () => {
    const record = toUsageRecord(
      transcription({
        transcriptionResponse: {
          TranscriptionJob: {
            TranscriptionJobStatus: TranscriptionJobStatus.IN_PROGRESS,
            LanguageCode: "en-AU",
            LanguageOptions: [],
          },
        },
      }),
    );

    expect(record.resolvedLanguage).toEqual("en-AU");
  });

  it("stamps completedAt and the failure reason for a terminal job", () => {
    const record = toUsageRecord(
      transcription({
        jobStatusUpdated: {
          detail: {
            TranscriptionJobStatus: "FAILED",
            FailureReason:
              "A Research Plan ID (RPID) is required to start a transcription.",
          },
        },
      }),
    );

    expect(record.status).toEqual("FAILED");
    expect(record.failureReason).toEqual(
      "A Research Plan ID (RPID) is required to start a transcription.",
    );
    expect(record.completedAt).toEqual("2026-08-06T01:02:03.000Z");
  });

  it("treats a job with no target language as untranslated", () => {
    const record = toUsageRecord(
      transcription({
        metadata: {
          ...transcription().metadata,
          targetlanguage: "",
          generatesummary: "false",
        },
      }),
    );

    expect(record.translationRequested).toBe(false);
    expect(record.targetLanguage).toBeUndefined();
    expect(record.summaryRequested).toBe(false);
  });

  it("carries the summary and translation failure messages", () => {
    const record = toUsageRecord(
      transcription({
        summaryJob: {
          status: "FAILED",
          modelId: "au.anthropic.claude-haiku-5-5",
          message: "Model access is denied",
        },
        translationJob: {
          jobId: "tjid",
          status: "FAILED",
          message: "UnsupportedLanguagePairException",
        },
      }),
    );

    expect(record.summaryStatus).toEqual("FAILED");
    expect(record.summaryFailureReason).toEqual("Model access is denied");
    expect(record.translationStatus).toEqual("FAILED");
    expect(record.translationFailureReason).toEqual(
      "UnsupportedLanguagePairException",
    );
  });
});
