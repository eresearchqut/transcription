import { GetItemCommand } from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";

import type { Transcription, UsageRecord } from "model";

import dynamoDBClient from "../../src/repository/dynamoDBClient";
import { getResource } from "../../src/repository/repository";
import { putUsageRecord } from "../../src/repository/usageRepository";
import { toUsageRecord } from "../../src/service/usageService";

const usageTableName = process.env.USAGE_TABLE_NAME || "transcription-usage";

export const getUsageRecord = (identityId: string, jobId: string) =>
  dynamoDBClient
    .send(
      new GetItemCommand({
        TableName: usageTableName,
        Key: marshall({ pk: `USER#${identityId}`, sk: `JOB#${jobId}` }),
      }),
    )
    .then(({ Item }) => Item && (unmarshall(Item) as UsageRecord));

/** Gives the job a usage record, as the projection does for a logged job. */
export const logUsage = async (identityId: string, jobId: string) =>
  putUsageRecord(
    toUsageRecord((await getResource(identityId, jobId)) as Transcription),
  );
