import express from "express";

import { getFeatureFlags } from "../client/featureFlagsClient";
import { putUsageProfile } from "../repository/usageRepository";
import {
  getIdentityId,
  getRoles,
  getUid,
  getUserName,
} from "../util/requestUtils";

const router = express.Router();

router.get("/", (request, response, _next) => {
  const identityId = getIdentityId(request);
  const username = getUserName(request);
  const roles = getRoles(request);
  response.json({ identityId, username, roles });
});

/**
 * Records the caller's username against their identity id for the usage log.
 * Both come from the ID token, so the request has no body. While the usage log
 * is on, the upload handler rejects uploads from an identity with no profile.
 */
router.put("/", (request, response, next) => {
  const identityId = getIdentityId(request);
  getFeatureFlags()
    .then(async ({ usageLog }) => {
      if (usageLog) {
        await putUsageProfile(identityId, getUid(request));
      }
      response.sendStatus(204);
    })
    .catch(next);
});

router.get("/identity", (request, response, _next) => {
  const identityId = getIdentityId(request);
  response.json({ identityId });
});

export default router;
