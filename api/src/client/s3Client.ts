import {
  DeleteObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";

/**
 * Shared S3 client.
 *
 * The SDK addresses S3 virtual-host style by default, so a handler resolves
 * `<bucket>.<endpoint-host>`. A local emulator has no wildcard DNS entry for
 * that, so local deploys force path-style addressing instead. Real deployments
 * keep virtual-host addressing.
 *
 * X-Ray instrumentation is left to the importing handler.
 */
const s3Client = new S3Client({
  region: process.env.AWS_REGION || "ap-southeast-2",
  ...(process.env.S3_FORCE_PATH_STYLE === "true" && { forcePathStyle: true }),
});

/** S3 answers a delete of a key that doesn't exist with success. */
export const deleteObjects = (bucket: string, keys: string[]) =>
  Promise.all(
    keys.map((key) =>
      s3Client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })),
    ),
  );

export const deletePrefixes = async (bucket: string, prefixes: string[]) => {
  for (const prefix of prefixes) {
    let continuationToken: string | undefined;
    do {
      const { Contents, NextContinuationToken } = await s3Client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        }),
      );
      await deleteObjects(
        bucket,
        (Contents ?? []).flatMap(({ Key }) => (Key ? [Key] : [])),
      );
      continuationToken = NextContinuationToken;
    } while (continuationToken);
  }
};

export default s3Client;
