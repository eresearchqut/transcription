/**
 * The objects a job can leave in the bucket, which the 14-day lifecycle rule
 * would otherwise remove. Transcribe prefixes its output with "redacted-" when
 * PII redaction is on, and the copy keeps the name.
 */
export const jobObjectKeys = (identityId: string, jobId: string) => [
  `users/${identityId}/${jobId}.upload`,
  `users/${identityId}/${jobId}.json`,
  `users/${identityId}/redacted-${jobId}.json`,
  `users/${identityId}/summary/${jobId}`,
  `transcription/${identityId}/${jobId}.json`,
  `transcription/${identityId}/redacted-${jobId}.json`,
];

/** Folders holding a job's translation, whose object names aren't fixed. */
export const translationPrefixes = (identityId: string, jobId: string) => [
  `users/${identityId}/translations/${jobId}/`,
  `translations/input/${identityId}/${jobId}/`,
  `translations/output/${identityId}/${jobId}/`,
];
