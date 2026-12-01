import {
  getTranscriptions,
  jobAccepted,
  jobStarted,
} from "../../src/service/transcriptionService";

const IDENTITY_ID = "76c65a59-1c57-489b-be96-020ceaa9675a";
const JOB_ID = "95edf479-b991-4d0c-9e9e-d34474880b65";

describe("transcription service test", () =>
  it("job started event is returned as resource", async () => {
    await jobAccepted(
      IDENTITY_ID,
      JOB_ID,
      `transcription/${IDENTITY_ID}/${JOB_ID}.json`,
      {
        s3SchemaVersion: "1.0",
        configurationId: "eebad215-feed-40d2-8b97-7c9717881172",
        bucket: {
          name: "transcription-ap-southeast-2-854640616043",
          ownerIdentity: [Object],
          arn: "arn:aws:s3:::transcription-ap-southeast-2-854640616043",
        },
        object: {
          key: "users/76c65a59-1c57-489b-be96-020ceaa9675a/95edf479-b991-4d0c-9e9e-d34474880b65.upload",
          size: 1292288,
          eTag: "c2ee56cbea8c6d3d694042bd4f5439fe",
          sequencer: "00606FAC27C252D5E2",
        },
      },
      {
        languagecode: "en-AU",
        filename: "Welcome.wav",
        filetype: "userUploadedFile",
      },
      false,
    );
    await jobStarted(IDENTITY_ID, JOB_ID, {
      TranscriptionJob: {
        CompletionTime: undefined,
        ContentRedaction: undefined,
        CreationTime: new Date("2021-04-09T01:21:45.830Z"),
        FailureReason: undefined,
        IdentifiedLanguageScore: undefined,
        IdentifyLanguage: undefined,
        JobExecutionSettings: undefined,
        LanguageCode: "en-AU",
        LanguageOptions: undefined,
        MediaFormat: undefined,
        MediaSampleRateHertz: undefined,
        ModelSettings: undefined,
        Settings: undefined,
        StartTime: new Date("2021-04-09T01:21:45.860Z"),
        Transcript: undefined,
        TranscriptionJobName:
          "76c65a59-1c57-489b-be96-020ceaa9675a|95edf479-b991-4d0c-9e9e-d34474880b65",
        TranscriptionJobStatus: "IN_PROGRESS",
      },
    });
    expect(
      await getTranscriptions("76c65a59-1c57-489b-be96-020ceaa9675a"),
    ).toEqual([
      expect.objectContaining({
        accepted: true,
        outputKey:
          "transcription/76c65a59-1c57-489b-be96-020ceaa9675a/95edf479-b991-4d0c-9e9e-d34474880b65.json",
        pk: "76c65a59-1c57-489b-be96-020ceaa9675a",
        sk: "95edf479-b991-4d0c-9e9e-d34474880b65",
        transcriptionResponse: {
          TranscriptionJob: {
            CreationTime: "2021-04-09T01:21:45.830Z",
            LanguageCode: "en-AU",
            StartTime: "2021-04-09T01:21:45.860Z",
            TranscriptionJobName:
              "76c65a59-1c57-489b-be96-020ceaa9675a|95edf479-b991-4d0c-9e9e-d34474880b65",
            TranscriptionJobStatus: "IN_PROGRESS",
          },
        },
        uploadEvent: {
          bucket: {
            arn: "arn:aws:s3:::transcription-ap-southeast-2-854640616043",
            name: "transcription-ap-southeast-2-854640616043",
            ownerIdentity: [null],
          },
          configurationId: "eebad215-feed-40d2-8b97-7c9717881172",
          object: {
            eTag: "c2ee56cbea8c6d3d694042bd4f5439fe",
            key: "users/76c65a59-1c57-489b-be96-020ceaa9675a/95edf479-b991-4d0c-9e9e-d34474880b65.upload",
            sequencer: "00606FAC27C252D5E2",
            size: 1292288,
          },
          s3SchemaVersion: "1.0",
        },
      }),
    ]);
  }));
