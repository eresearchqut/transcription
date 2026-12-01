# Transcription CDK app

`bin/deployment.ts` picks an environment, loads its parameters and creates the stacks. `cdk.json` runs it through ts-node, so a deploy needs no compile step here. Workspace packages the handlers import still need `pnpm build` at the repo root.

## Commands

Run these from `deployment/`:

- `pnpm test` runs the Jest tests for the stacks.
- `pnpm build` compiles the app with tsc, and `pnpm watch` recompiles on change.
- `pnpm cdk synth`, `pnpm cdk diff` and `pnpm cdk deploy` run the CDK CLI installed with this package.

## Environments

The environment is the current git branch: `dev`, `qa` or `prod`. Its parameters, including the account and region to deploy to, are read from SSM at `/app/<env>/transcription/env`. On any other branch the lookup fails, so set `DEV_DEPLOY_OVERRIDE=true` to use `dev`. `LOCAL_DEPLOY=true` targets the local emulator instead, described below.

## Feature flags

Some features can be turned on and off while the service runs, without a deploy. Their flags are a JSON object in the SSM parameter `/app/<env>/transcription/features`, such as `{"rpid": true, "usageLog": false}`.

| Flag | Turns on |
| --- | --- |
| `rpid` | Requiring each upload to be assigned an RPID, which the upload handler checks with the DMP. Set `DmpApiUrl`, `DmpTokenUrl` and `DmpCredentialsParameter` in the environment's parameters before turning it on, or every upload is rejected. |
| `usageLog` | Recording jobs in the permanent usage table, and the landing page's "Usage information" section that tells users so. The upload handler decides this once for each job. A job uploaded while it is on is recorded until it expires or its user deletes it, even if it is turned off before then. A job uploaded while it is off is never recorded, even if it is turned on before the job finishes or expires. While it is on, the upload handler rejects uploads from anyone without a usage profile (see [Usage log](#usage-log)), so a page opened before the frontend that writes profiles was deployed fails its uploads until it is reloaded. |

A flag is off unless it is `true`, and every flag is off while the parameter doesn't exist. No stack creates the parameter, so a deploy never changes a flag. To change them:

```sh
aws ssm put-parameter --name /app/dev/transcription/features --type String --overwrite --value '{"rpid": true, "usageLog": true}'
```

Each Lambda container reads the parameter at most once a minute. The frontend fetches the flags from `GET /features`, which needs no token so the landing page can use it, and fetches them again once they are a minute old. A change therefore reaches everyone within a couple of minutes. Until then a page opened earlier can disagree with the handlers: an upload sent from it without an RPID after `rpid` is turned on fails, with the reason shown in My Transcriptions.

Locally, `bin/seed-local-parameters.ts` turns on every flag the parameter doesn't have yet. The Compose bootstrap container runs it when it starts, and `pnpm ministack:deploy` runs it before each deploy, so a flag added since the emulator started is turned on too. To change a flag, run the command above with `--endpoint-url http://localhost:20005 --region ap-southeast-2`, `AWS_ACCESS_KEY_ID=test`, `AWS_SECRET_ACCESS_KEY=test` and the name `/app/local/transcription/features`. The value you set lasts until the emulator restarts.

## Usage log

`UsageProjectionFunction` reads the job table's stream and writes each change to a recorded job into the usage table. Every stream record holds the whole job, so the usage record is written from the latest one. An attribute the latest record lacks keeps its earlier value, except `failureReason` and `translationFailureReason`, which are removed so a translation that failed and was started again doesn't keep its old error. The job record keeps its own `startedAt`, which gives the usage record its `startedAt` and `usageMonth` whichever stream record arrives first.

The usage table also holds a profile for each uploader, keyed `USER#{identityId}` and `PROFILE`, with the `custom:uid` claim from their ID token as `username`. The upload handler only has the identity id from the S3 key, and Cognito can't look a user up by `custom:qutIdentityId`, so the frontend calls `PUT /user` before each batch of uploads and the API writes the profile from the token. The upload handler copies the username onto the job record, and the projection copies it to the usage record. `PUT /user` writes nothing while `usageLog` is off. The profile has no `rpid` or `usageMonth`, so neither index includes it.

A job's record leaves the job table when it expires, which TTL does, or when its user deletes it with `DELETE /transcription/{jobId}`. Both reach the stream as a `REMOVE`, and only TTL's carries DynamoDB as its `userIdentity`, so the projection sets `expiredAt` for an expiry and `deletedAt` for a deletion. The API marks the job record with `deletedAt` before removing it, and the usage record takes the time from there. A handler still measuring a job when it is deleted can't add the audio duration, summary tokens or translated characters to the job's record, so it adds them to the usage record directly, if the job has one. Either way the usage record stays.

Stream records that still fail after three retries are skipped, and a message naming their shard and sequence numbers goes to `UsageProjectionDlq`. The message holds no job data. It points at records the stream keeps for 24 hours, after which they can't be read back.

A skipped record seldom needs replaying. The job's next change brings its usage record up to date, and if there is none, its expiry does. The exceptions are a skipped completion, after which `completedAt` is the time of the job's next change, and a skipped expiry, after which the usage record has no `expiredAt`. A deletion reaches the stream twice, as the mark and then the removal, so a single skipped record doesn't lose it. To replay a record, read it from the stream and invoke the function with it. Check first that the job hasn't changed since, because an older record applied after a newer one puts back the older status.

## Stacks

| Stack | Contents | Created for |
| --- | --- | --- |
| `TranscriptionStack` | The API, the Lambda handlers, the job and usage DynamoDB tables, the data bucket and the EventBridge rules, in `lib/api-stack.ts` | Every environment |
| `TranscriptionFrontEndStack` | The S3 bucket and CloudFront distribution serving `frontend/out`, in us-east-1 | Deployed environments |
| `TranscriptionGitHubStack`, `TranscriptionFrontEndGitHubStack` | The asset bucket and the role GitHub Actions assumes to deploy each of the two stacks above | Deployed environments |
| `TranscriptionUserPoolStack` | A Cognito user pool standing in for the externally managed one | Local deploys |

## Deploying to dev from your machine

```sh
pnpm clean && pnpm install && pnpm build
cd deployment
AWS_PROFILE=dev DEV_DEPLOY_OVERRIDE=true pnpm cdk deploy TranscriptionStack
```

`TranscriptionFrontEndStack` uploads `frontend/out`, so build the frontend against the `FrontEndEnvironment` output of `TranscriptionStack` before deploying it. The root README's manual deployment section has those steps. `.github/workflows/deploy.yaml` runs the same sequence after a successful build on `dev`, `qa` or `prod`.

## Deploying against the local emulator

`LOCAL_DEPLOY=true` makes `bin/deployment.ts` deploy to MiniStack instead of AWS. You rarely set it yourself, because `docker compose up` deploys from the bootstrap container with it already set. See the local development section of the root README.

A local deploy differs from a deployed environment in five ways.

**Parameters come from a file.** `config/local.json` replaces the SSM parameter, because the emulator starts empty and would need the parameter written on every start before it could be read.

**Some parameters are blank.** `ApiDomainName`, `HostedZoneName`, `RegionalCertificateArn`, `RegionalWafArn` and `VpcId` are empty, and `ApiStack` skips the custom domain, DNS record, WAF and VPC that use them. A deployed environment with any of them blank fails the synth in `assertDeployedParameters`.

**The DMP is a stand-in.** `DmpApiUrl` and `DmpTokenUrl` point at the WireMock container, and `bin/seed-local-parameters.ts` writes its client credentials to `DmpCredentialsParameter` before each deploy. The `DMP_*` variables in the root README point a local deploy at a real DMP instead.

**The stacks differ.** `TranscriptionUserPoolStack` is added under the export names the externally managed pool uses. The GitHub stacks and `TranscriptionFrontEndStack` are skipped, having no local counterpart. The asset bucket those GitHub stacks would create is made by the Compose bootstrap command instead.

**`ApiStack` adjusts for the emulator.** Each difference is resolved from `props.emulator` at the top of the constructor, so the rest of the stack reads as the AWS version:

- Handlers address S3 path-style, because the emulator has no wildcard DNS for `<bucket>.<host>`.
- An aspect tolerates the missing X-Ray daemon.
- The REST API id is pinned, so the execute-api URL survives a redeploy and `frontend/.env.development.local` stays valid.
- The Cognito callback URL and allowed origin use `http`, because `next dev` serves the frontend over plain HTTP.
- The frontend is given the emulator endpoint, which `frontend/pages/_app.tsx` points Amplify Storage at.
- The summarise function calls Claude Haiku 5.5 by its foundation model id rather than the `au.` inference profile. MiniStack 1.5.39 authorises `InvokeModel` against `foundation-model/<model id>`, so it denies the profile id that AWS requires, while AWS rejects the foundation model id because Haiku 5.5 is only offered through inference profiles. Remove this once MiniStack checks the inference profile.

Sign-in goes through the Cognito hosted UI in both cases. A deployed pool federates to QUT SSO, so the hosted UI redirects there. The local pool has no federation and shows its own username and password form. Amplify hardcodes `https` into the hosted UI URL, so Compose runs a TLS proxy in front of the gateway for it.
