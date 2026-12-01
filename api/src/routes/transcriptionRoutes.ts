import express from "express";

import { deleteTranscription } from "../service/deletionService";
import {
  getTranscription,
  getTranscriptions,
} from "../service/transcriptionService";
import { getIdentityId } from "../util/requestUtils";

const router = express.Router();

router.get("/", (request, response) => {
  const identityId = getIdentityId(request);
  getTranscriptions(identityId).then((transcriptions) =>
    response.json(transcriptions),
  );
});

router.get("/:jobId", (request, response) => {
  const identityId = getIdentityId(request);
  const jobId = request.params.jobId;
  getTranscription(identityId, jobId).then((transcription) =>
    response.json(transcription),
  );
});

// Every key the deletion touches is under the caller's identity id, so a job
// id belonging to someone else finds no record and is not found.
router.delete("/:jobId", (request, response, next) => {
  const identityId = getIdentityId(request);
  deleteTranscription(identityId, request.params.jobId)
    .then((result) => {
      switch (result) {
        case "deleted":
          response.sendStatus(204);
          break;
        case "notFound":
          response.status(404).json({ message: "Transcription not found" });
          break;
        case "inProgress":
          response.status(409).json({
            message:
              "This transcription can't be deleted until it has finished transcribing.",
          });
          break;
      }
    })
    .catch(next);
});

export default router;
