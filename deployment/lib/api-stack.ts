import * as cdk from "aws-cdk-lib";
import { Duration } from "aws-cdk-lib";
import * as apigateway from "aws-cdk-lib/aws-apigateway";
import * as certificatemanager from "aws-cdk-lib/aws-certificatemanager";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as ddb from "aws-cdk-lib/aws-dynamodb";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as eventsources from "aws-cdk-lib/aws-lambda-event-sources";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import * as route53 from "aws-cdk-lib/aws-route53";
import * as route53targets from "aws-cdk-lib/aws-route53-targets";
import * as s3 from "aws-cdk-lib/aws-s3";
import { HttpMethods } from "aws-cdk-lib/aws-s3";
import * as s3n from "aws-cdk-lib/aws-s3-notifications";
import * as sqs from "aws-cdk-lib/aws-sqs";
import * as ssm from "aws-cdk-lib/aws-ssm";
import * as wafv2 from "aws-cdk-lib/aws-wafv2";
import type { IConstruct } from "constructs";

/**
 * Handlers wrap their AWS clients with `xray.captureAWSv3Client` at module
 * load, which throws when no X-Ray daemon is listening.
 */
class TolerateMissingXrayDaemon implements cdk.IAspect {
  visit(node: IConstruct): void {
    if (node instanceof lambda.Function) {
      node.addEnvironment("AWS_XRAY_CONTEXT_MISSING", "LOG_ERROR");
    }
  }
}

/**
 * REST API id pinned under a local deploy, so the emulator's execute-api URL
 * does not change every time the stack is rebuilt. Must be unique within the
 * local account.
 */
const LOCAL_REST_API_ID = "transcription";

/**
 * Format environment variables for use in a shell script
 */
const envFormat = (vars: { [key: string]: string | number }): string =>
  Object.entries(vars)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");

export interface ApiStackProps extends cdk.StackProps {
  parameters: {
    ApiAliasRecordName?: string;
    ApiDomainName: string;
    ApplicationName: string;
    AwsRoute53CloudFrontHostedZoneId: string;
    DmpApiUrl?: string;
    DmpCredentialsParameter?: string;
    DmpTokenUrl?: string;
    DmpWebUrl?: string;
    Environment: string;
    FrontEndDomainName: string;
    GlobalCertificateArn: string;
    GlobalWafArn: string;
    HostedZoneName: string;
    IdentityProviderLogoutURL: string;
    LogBucketSuffix: string;
    RegionalCertificateArn: string;
    RegionalWafArn: string;
    SplunkRumAccessToken?: string;
    SubnetIds: string[];
    SupportedIdentityProviders: string[];
    UmamiWebsiteId?: string;
    UmamiUrl?: string;
    UserPoolStackName: string;
    VpcId: string;
  };
  /**
   * Set only when deploying against a local emulator rather than real AWS,
   * carrying the browser-reachable address of the emulator gateway. Every
   * concession the emulator requires is derived from this at the top of the
   * stack constructor. Resources that have no local counterpart are driven by
   * their own parameter being empty instead.
   */
  emulator?: { endpoint: string };
  /**
   * The parameter the handlers read the feature flags from at runtime. See
   * lib/feature-flags.ts.
   */
  featureFlagsParameterName: string;
}

/**
 * The DMP the handlers check RPIDs with, or undefined when none is configured,
 * in which case turning the rpid flag on rejects every upload.
 */
const dmpParameters = ({
  DmpApiUrl,
  DmpCredentialsParameter,
  DmpTokenUrl,
}: ApiStackProps["parameters"]) => {
  if (!DmpApiUrl && !DmpCredentialsParameter && !DmpTokenUrl) {
    return undefined;
  }
  if (!DmpApiUrl || !DmpCredentialsParameter || !DmpTokenUrl) {
    throw new Error(
      "Set all of DmpApiUrl, DmpCredentialsParameter and DmpTokenUrl, or none of them.",
    );
  }
  return { DmpApiUrl, DmpCredentialsParameter, DmpTokenUrl };
};

export class ApiStack extends cdk.Stack {
  constructor(scope: cdk.App, id: string, props: ApiStackProps) {
    super(scope, id, props);

    const emulator = props.emulator;

    // Everything that differs when the target is a local emulator rather than
    // AWS, collected here so the rest of the stack reads AWS-first. Only the
    // three cases that cannot be expressed as a value are branched on below:
    // the X-Ray aspect, the REST API id tag, and the API endpoint, which needs
    // the API to exist first.

    // The SDK addresses S3 virtual-host style by default, so a handler resolves
    // <bucket>.<endpoint-host>. A local emulator has no wildcard DNS entry for
    // that, so handlers force path-style addressing instead. See
    // api/src/client/s3Client.ts.
    const localHandlerEnvironment: Record<string, string> = emulator
      ? { S3_FORCE_PATH_STYLE: "true" }
      : {};

    // Real deployments are fronted by a custom domain over TLS. The emulator
    // has no domain or certificate, so the frontend is served by `next dev`
    // over http.
    const frontEndScheme = emulator ? "http" : "https";

    // The AWS SDK talks to the real AWS endpoints unless it is told otherwise,
    // which a local deploy has to override to reach the emulator.
    const emulatorFrontEndEnvironment: Record<string, string> = emulator
      ? { NEXT_PUBLIC_AWS_ENDPOINT: emulator.endpoint }
      : {};

    // MiniStack (1.5.39) authorises InvokeModel against
    // foundation-model/<model id>, so it denies the inference profile id that
    // AWS requires. Locally, summaries call the foundation model id instead,
    // which the summarise policy already allows. Remove this once MiniStack
    // checks the inference profile.
    const emulatorSummariseEnvironment: Record<string, string> = emulator
      ? { BEDROCK_MODEL_ID: "anthropic.claude-haiku-5-5" }
      : {};

    if (emulator) {
      cdk.Aspects.of(this).add(new TolerateMissingXrayDaemon());
    }

    const dataTable = new ddb.Table(this, "Table", {
      partitionKey: {
        name: "pk",
        type: ddb.AttributeType.STRING,
      },
      sortKey: {
        name: "sk",
        type: ddb.AttributeType.STRING,
      },
      billingMode: ddb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: "ttl",
      stream: ddb.StreamViewType.NEW_AND_OLD_IMAGES,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    (dataTable.node.defaultChild! as ddb.CfnTable).overrideLogicalId("Table");

    const usageTable = new ddb.Table(this, "UsageTable", {
      partitionKey: {
        name: "pk",
        type: ddb.AttributeType.STRING,
      },
      sortKey: {
        name: "sk",
        type: ddb.AttributeType.STRING,
      },
      billingMode: ddb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: {
        pointInTimeRecoveryEnabled: true,
      },
      deletionProtection: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    usageTable.addGlobalSecondaryIndex({
      indexName: "byRpid",
      partitionKey: { name: "rpid", type: ddb.AttributeType.STRING },
      sortKey: { name: "startedAt", type: ddb.AttributeType.STRING },
    });
    usageTable.addGlobalSecondaryIndex({
      indexName: "byPeriod",
      partitionKey: { name: "usageMonth", type: ddb.AttributeType.STRING },
      sortKey: { name: "startedAt", type: ddb.AttributeType.STRING },
    });

    const dataBucket = new s3.Bucket(this, "TranscriptionBucket", {
      bucketName:
        `${this.stackName}-${this.region}-${this.account}`.toLowerCase(),
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      cors: [
        {
          allowedMethods: [
            HttpMethods.HEAD,
            HttpMethods.GET,
            HttpMethods.PUT,
            HttpMethods.POST,
            HttpMethods.DELETE,
          ],
          allowedOrigins: ["*"],
          allowedHeaders: ["*"],
          exposedHeaders: [
            "x-amz-server-side-encryption",
            "x-amz-request-id",
            "x-amz-id-2",
            "ETag",
          ],
        },
      ],
    });
    (dataBucket.node.defaultChild! as s3.CfnBucket).overrideLogicalId(
      "TranscriptionBucket",
    );
    dataBucket.addLifecycleRule({
      enabled: true,
      expiration: Duration.days(14),
      // Amplify Storage keeps the parts of a failed multipart upload so it can
      // resume, and a closed browser leaves them too. They are billable and
      // invisible to ListObjects, so collect them on a timer.
      abortIncompleteMultipartUploadAfter: Duration.days(7),
    });

    // Vpc.fromLookup is a context lookup that hits real AWS at synth time and
    // ignores AWS_ENDPOINT_URL. An environment with no VpcId runs the handlers
    // outside a VPC, which is what a local deploy does.
    const vpcConfiguration = props.parameters.VpcId
      ? (() => {
          const vpc = ec2.Vpc.fromLookup(this, "Vpc", {
            vpcId: props.parameters.VpcId,
          });
          return {
            vpc,
            securityGroups: [
              new ec2.SecurityGroup(this, "ApiSecurityGroup", {
                description: `Security group for ${props.parameters.ApplicationName} api function`,
                vpc: vpc,
              }),
            ],
            vpcSubnets: {
              subnets: props.parameters.SubnetIds.map((subnetId) =>
                ec2.Subnet.fromSubnetId(this, subnetId, subnetId),
              ),
            },
          };
        })()
      : {};

    // The handlers read the DMP client credentials from Parameter Store at
    // runtime, so the secret never appears in the template. A local deploy
    // does the same, with a parameter the Compose bootstrap container writes.
    const dmp = dmpParameters(props.parameters);
    const dmpCredentials =
      dmp &&
      ssm.StringParameter.fromSecureStringParameterAttributes(
        this,
        "DmpCredentials",
        { parameterName: dmp.DmpCredentialsParameter },
      );
    const dmpEnvironment: Record<string, string> = dmp
      ? {
          DMP_API_URL: dmp.DmpApiUrl,
          DMP_TOKEN_URL: dmp.DmpTokenUrl,
          DMP_CREDENTIALS_PARAMETER: dmp.DmpCredentialsParameter,
        }
      : {};

    // Created outside any stack and read while the handlers run, so a flag
    // can change without a deploy. fromStringParameterName would add a
    // CloudFormation parameter that resolves the value, failing the deploy
    // while the parameter doesn't exist. A dynamic reference is only added to
    // the template where the value is used, which is nowhere.
    const featureFlags = ssm.StringParameter.fromStringParameterAttributes(
      this,
      "FeatureFlags",
      {
        parameterName: props.featureFlagsParameterName,
        forceDynamicReference: true,
      },
    );
    const featureFlagsEnvironment: Record<string, string> = {
      FEATURE_FLAGS_PARAMETER: featureFlags.parameterName,
    };

    const apiFunction = new NodejsFunction(this, "ApiFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      description: "Serve the HTTP API",
      timeout: cdk.Duration.seconds(30),
      memorySize: 1024,
      entry: "../api/src/api/apiHandler.ts",
      handler: "handler",
      bundling: {
        minify: true,
        sourceMap: true,
        target: "es2020",
      },
      environment: {
        TABLE_NAME: dataTable.tableName,
        USAGE_TABLE_NAME: usageTable.tableName,
        BUCKET_NAME: dataBucket.bucketName,
        APPLICATION_NAME: props.parameters.ApplicationName,
        ENVIRONMENT: props.parameters.Environment,
        ...dmpEnvironment,
        ...featureFlagsEnvironment,
        ...localHandlerEnvironment,
      },
      ...vpcConfiguration,
    });
    dataTable.grantReadWriteData(apiFunction);
    usageTable.grant(apiFunction, "dynamodb:PutItem");
    dmpCredentials?.grantRead(apiFunction);
    featureFlags.grantRead(apiFunction);
    // DELETE /transcription/{jobId} removes what the job left in the bucket,
    // including the objects outside the user's own folder, and its Transcribe
    // job. It reads the job's status first when the record hasn't caught up
    // with it, and when Transcribe refuses to delete the job.
    apiFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          "transcribe:GetTranscriptionJob",
          "transcribe:DeleteTranscriptionJob",
        ],
        resources: [
          `arn:aws:transcribe:${this.region}:${this.account}:transcription-job/*`,
        ],
      }),
    );
    apiFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["s3:DeleteObject"],
        resources: [
          `${dataBucket.bucketArn}/users/*/*.upload`,
          `${dataBucket.bucketArn}/users/*/*.json`,
          `${dataBucket.bucketArn}/users/*/summary/*`,
          `${dataBucket.bucketArn}/users/*/translations/*`,
          `${dataBucket.bucketArn}/transcription/*`,
          `${dataBucket.bucketArn}/translations/input/*`,
          `${dataBucket.bucketArn}/translations/output/*`,
        ],
      }),
    );
    apiFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["s3:ListBucket"],
        resources: [dataBucket.bucketArn],
        conditions: {
          StringLike: {
            "s3:prefix": [
              "users/*/translations/*",
              "translations/input/*",
              "translations/output/*",
            ],
          },
        },
      }),
    );

    const userPoolArn = cdk.Fn.importValue(
      `${props.parameters.UserPoolStackName}-UserPoolArn`,
    );
    const userPool = cognito.UserPool.fromUserPoolArn(
      this,
      "UserPool",
      userPoolArn,
    );
    const auth = new apigateway.CognitoUserPoolsAuthorizer(this, "Authorizer", {
      cognitoUserPools: [userPool],
    });
    // An environment with no ApiDomainName is reached on the API's own endpoint
    // rather than through a custom domain, which is what a local deploy does.
    const domainConfiguration = props.parameters.ApiDomainName
      ? {
          domainName: {
            domainName: props.parameters.ApiDomainName,
            certificate: certificatemanager.Certificate.fromCertificateArn(
              this,
              "Certificate",
              props.parameters.RegionalCertificateArn,
            ),
          },
        }
      : {};
    const api = new apigateway.RestApi(this, "Api", {
      ...domainConfiguration,
      defaultCorsPreflightOptions: {
        allowOrigins: apigateway.Cors.ALL_ORIGINS,
        allowMethods: apigateway.Cors.ALL_METHODS,
        allowHeaders: apigateway.Cors.DEFAULT_HEADERS,
        maxAge: cdk.Duration.days(10),
      },
    });

    // MiniStack assigns a random REST API id on every deploy, which changes the
    // execute-api URL the local frontend is built against. The ms-custom-id tag
    // pins it so frontend/.env.development.local stays valid across a rebuilt
    // stack.
    if (emulator) {
      cdk.Tags.of(api).add("ms-custom-id", LOCAL_REST_API_ID);
    }
    const apiFunctionIntegration = new apigateway.LambdaIntegration(
      apiFunction,
    );
    const apiResourceAuthorized = api.root.addResource("{proxy+}");
    apiResourceAuthorized.addMethod("ANY", apiFunctionIntegration, {
      authorizer: auth,
    });
    // The landing page reads the feature flags before anyone signs in. API
    // Gateway matches this resource before the authorized proxy.
    api.root.addResource("features").addMethod("GET", apiFunctionIntegration);

    if (props.parameters.RegionalWafArn) {
      new wafv2.CfnWebACLAssociation(this, "ApiWebACLAssociation", {
        webAclArn: props.parameters.RegionalWafArn,
        resourceArn: api.deploymentStage.stageArn,
      });
    }

    // HostedZone.fromLookup is a context lookup that hits real AWS at synth
    // time and ignores AWS_ENDPOINT_URL. An environment with no HostedZoneName
    // publishes no alias record, which is what a local deploy does.
    if (props.parameters.HostedZoneName) {
      const apiHostedZone = route53.HostedZone.fromLookup(
        this,
        "ApiHostedZone",
        {
          domainName: props.parameters.HostedZoneName,
          privateZone: false,
        },
      );

      const apiTarget = new route53targets.ApiGateway(api);

      new route53.ARecord(this, "ApiAliasRecord", {
        recordName:
          props.parameters.ApiAliasRecordName ?? props.parameters.ApiDomainName,
        zone: apiHostedZone,
        target: route53.RecordTarget.fromAlias(apiTarget),
      });
    }

    const jobStartFunction = new NodejsFunction(
      this,
      "TranscriptionJobStartFunction",
      {
        runtime: lambda.Runtime.NODEJS_24_X,
        description: "Starts transcription jobs when triggered by S3 events",
        timeout: cdk.Duration.seconds(60),
        memorySize: 1024,
        entry: "../api/src/event/fileUploadHandler.ts",
        handler: "handler",
        bundling: {
          minify: true,
          sourceMap: true,
          target: "es2020",
        },
        environment: {
          TABLE_NAME: dataTable.tableName,
          USAGE_TABLE_NAME: usageTable.tableName,
          BUCKET_NAME: dataBucket.bucketName,
          APPLICATION_NAME: props.parameters.ApplicationName,
          ENVIRONMENT: props.parameters.Environment,
          ...dmpEnvironment,
          ...featureFlagsEnvironment,
          ...localHandlerEnvironment,
        },
      },
    );
    jobStartFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          "transcribe:StartTranscriptionJob",
          "transcribe:GetTranscriptionJob",
        ],
        resources: ["*"],
        effect: iam.Effect.ALLOW,
      }),
    );
    dataTable.grantReadWriteData(jobStartFunction);
    usageTable.grant(jobStartFunction, "dynamodb:GetItem");
    dataBucket.grantReadWrite(jobStartFunction);
    dmpCredentials?.grantRead(jobStartFunction);
    featureFlags.grantRead(jobStartFunction);
    dataBucket.addEventNotification(
      s3.EventType.OBJECT_CREATED,
      new s3n.LambdaDestination(jobStartFunction),
      { prefix: "users/" },
      { suffix: ".upload" },
    );

    const jobStateChangeFunction = new NodejsFunction(
      this,
      "TranscriptionJobStateChangeFunction",
      {
        runtime: lambda.Runtime.NODEJS_24_X,
        description:
          "Updates transcription job state when triggered by S3 events",
        timeout: cdk.Duration.seconds(15),
        memorySize: 1024,
        entry: "../api/src/event/transcriptionJobStateChangeHandler.ts",
        handler: "handler",
        bundling: {
          minify: true,
          sourceMap: true,
          target: "es2020",
        },
        environment: {
          TABLE_NAME: dataTable.tableName,
          BUCKET_NAME: dataBucket.bucketName,
          APPLICATION_NAME: props.parameters.ApplicationName,
          ENVIRONMENT: props.parameters.Environment,
          ...localHandlerEnvironment,
        },
      },
    );
    const jobStateChangeTarget = new targets.LambdaFunction(
      jobStateChangeFunction,
    );
    const rule = new events.Rule(this, "TranscriptionJobStateChangeRule", {
      eventPattern: {
        source: ["aws.transcribe"],
        detailType: ["Transcribe Job State Change"],
        detail: {
          TranscriptionJobStatus: ["COMPLETED", "FAILED"],
        },
      },
    });
    rule.addTarget(jobStateChangeTarget);
    jobStateChangeFunction.addPermission(
      "TranscriptionJobStateChangeFunctionPermission",
      {
        action: "lambda:InvokeFunction",
        principal: new iam.ServicePrincipal("events.amazonaws.com"),
        sourceArn: rule.ruleArn,
      },
    );
    dataTable.grantReadWriteData(jobStateChangeFunction);

    const copyOutputFunction = new NodejsFunction(this, "CopyOutputFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      description:
        "Copies transcription job output to the user's readable folder",
      timeout: cdk.Duration.seconds(60),
      memorySize: 2048,
      entry: "../api/src/event/copyOutputHandler.ts",
      handler: "handler",
      bundling: {
        minify: true,
        sourceMap: true,
        target: "es2020",
      },
      environment: {
        TABLE_NAME: dataTable.tableName,
        USAGE_TABLE_NAME: usageTable.tableName,
        BUCKET_NAME: dataBucket.bucketName,
        APPLICATION_NAME: props.parameters.ApplicationName,
        ENVIRONMENT: props.parameters.Environment,
        ...localHandlerEnvironment,
      },
    });
    copyOutputFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          "s3:GetObject",
          "s3:GetObjectTagging",
          "s3:GetObjectAcl",
          "s3:PutObject",
          "s3:PutObjectTagging",
          "s3:PutObjectAcl",
        ],
        resources: [`${dataBucket.bucketArn}/*`],
        effect: iam.Effect.ALLOW,
      }),
    );
    // Removes its copy when the user deleted the job while it was copying.
    copyOutputFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["s3:DeleteObject"],
        resources: [`${dataBucket.bucketArn}/users/*/*.json`],
      }),
    );
    dataTable.grantReadWriteData(copyOutputFunction);
    // A job deleted while it was measured has its usage written directly.
    usageTable.grant(copyOutputFunction, "dynamodb:UpdateItem");
    dataBucket.addEventNotification(
      s3.EventType.OBJECT_CREATED,
      new s3n.LambdaDestination(copyOutputFunction),
      { prefix: "transcription" },
      { suffix: ".json" },
    );

    const summariseTranscriptionFunction = new NodejsFunction(
      this,
      "SummariseTranscriptionFunction",
      {
        runtime: lambda.Runtime.NODEJS_24_X,
        description: "Generates a summary of the transcription output",
        timeout: cdk.Duration.minutes(5),
        memorySize: 1024,
        entry: "../api/src/event/summariseTranscriptionHandler.ts",
        handler: "handler",
        bundling: {
          minify: true,
          sourceMap: true,
          target: "es2020",
        },
        environment: {
          TABLE_NAME: dataTable.tableName,
          USAGE_TABLE_NAME: usageTable.tableName,
          BUCKET_NAME: dataBucket.bucketName,
          APPLICATION_NAME: props.parameters.ApplicationName,
          ENVIRONMENT: props.parameters.Environment,
          ...localHandlerEnvironment,
          ...emulatorSummariseEnvironment,
        },
      },
    );

    summariseTranscriptionFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          "s3:GetObject",
          "s3:GetObjectTagging",
          "s3:GetObjectAcl",
          "s3:PutObject",
          "s3:PutObjectTagging",
          "s3:PutObjectAcl",
        ],
        resources: [`${dataBucket.bucketArn}/*`],
        effect: iam.Effect.ALLOW,
      }),
    );
    // Removes its summary when the user deleted the job while it was written.
    summariseTranscriptionFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["s3:DeleteObject"],
        resources: [`${dataBucket.bucketArn}/users/*/summary/*`],
      }),
    );
    summariseTranscriptionFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["bedrock:InvokeModel"],
        resources: [
          `arn:aws:bedrock:${this.region}:${this.account}:inference-profile/au.anthropic.claude-haiku-5-5`,
          "arn:aws:bedrock:ap-southeast-2::foundation-model/anthropic.claude-haiku-5-5",
          "arn:aws:bedrock:ap-southeast-4::foundation-model/anthropic.claude-haiku-5-5",
        ],
      }),
    );
    dataTable.grantReadWriteData(summariseTranscriptionFunction);
    usageTable.grant(summariseTranscriptionFunction, "dynamodb:UpdateItem");
    dataBucket.addEventNotification(
      s3.EventType.OBJECT_CREATED,
      new s3n.LambdaDestination(summariseTranscriptionFunction),
      { prefix: "users/" },
      { suffix: ".json" },
    );

    // IAM role assumed by Amazon Translate to read batch input and write batch
    // output in the data bucket. Trust is scoped to this account/region to avoid
    // the confused-deputy problem.
    const translateDataAccessRole = new iam.Role(
      this,
      "TranslateDataAccessRole",
      {
        description:
          "Lets Amazon Translate read batch input and write batch output",
        assumedBy: new iam.ServicePrincipal("translate.amazonaws.com", {
          conditions: {
            StringEquals: { "aws:SourceAccount": this.account },
            ArnLike: {
              "aws:SourceArn": `arn:aws:translate:${this.region}:${this.account}:*`,
            },
          },
        }),
      },
    );
    translateDataAccessRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["s3:GetObject"],
        resources: [
          `${dataBucket.bucketArn}/translations/input/*`,
          `${dataBucket.bucketArn}/translations/output/*`,
        ],
      }),
    );
    translateDataAccessRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["s3:PutObject"],
        resources: [`${dataBucket.bucketArn}/translations/output/*`],
      }),
    );
    translateDataAccessRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["s3:ListBucket"],
        resources: [dataBucket.bucketArn],
        conditions: {
          StringLike: {
            "s3:prefix": ["translations/input/*", "translations/output/*"],
          },
        },
      }),
    );

    // Starts an Amazon Translate asynchronous batch job once a transcription
    // completes. Triggered off the same Transcribe "COMPLETED" event used to
    // update job state. EventBridge (rather than an S3 notification) is used
    // because the summarise function already owns the users/*.json
    // OBJECT_CREATED filter and S3 rejects overlapping notification configs.
    const translateStartFunction = new NodejsFunction(
      this,
      "TranslateStartFunction",
      {
        runtime: lambda.Runtime.NODEJS_24_X,
        description:
          "Starts an Amazon Translate batch job for completed transcriptions",
        timeout: cdk.Duration.minutes(5),
        memorySize: 1024,
        entry: "../api/src/event/translateStartHandler.ts",
        handler: "handler",
        bundling: {
          minify: true,
          sourceMap: true,
          target: "es2020",
        },
        environment: {
          TABLE_NAME: dataTable.tableName,
          USAGE_TABLE_NAME: usageTable.tableName,
          BUCKET_NAME: dataBucket.bucketName,
          APPLICATION_NAME: props.parameters.ApplicationName,
          ENVIRONMENT: props.parameters.Environment,
          ...localHandlerEnvironment,
          TRANSLATE_DATA_ACCESS_ROLE_ARN: translateDataAccessRole.roleArn,
        },
      },
    );
    translateStartFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["translate:StartTextTranslationJob"],
        resources: ["*"],
        effect: iam.Effect.ALLOW,
      }),
    );
    translateStartFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["transcribe:GetTranscriptionJob"],
        resources: ["*"],
        effect: iam.Effect.ALLOW,
      }),
    );
    translateStartFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["iam:PassRole"],
        resources: [translateDataAccessRole.roleArn],
        effect: iam.Effect.ALLOW,
      }),
    );
    dataBucket.grantReadWrite(translateStartFunction);
    dataTable.grantReadWriteData(translateStartFunction);
    usageTable.grant(translateStartFunction, "dynamodb:UpdateItem");

    const translateStartRule = new events.Rule(this, "TranslateStartRule", {
      eventPattern: {
        source: ["aws.transcribe"],
        detailType: ["Transcribe Job State Change"],
        detail: {
          TranscriptionJobStatus: ["COMPLETED"],
        },
      },
    });
    translateStartRule.addTarget(
      new targets.LambdaFunction(translateStartFunction),
    );
    translateStartFunction.addPermission("TranslateStartFunctionPermission", {
      action: "lambda:InvokeFunction",
      principal: new iam.ServicePrincipal("events.amazonaws.com"),
      sourceArn: translateStartRule.ruleArn,
    });

    // Reacts to Amazon Translate batch job state changes (the analogue of the
    // Transcribe job-state-change rule): on COMPLETED it assembles the translated
    // transcript artifact; on failure it records the failure on the job.
    const translateJobStateChangeFunction = new NodejsFunction(
      this,
      "TranslateJobStateChangeFunction",
      {
        runtime: lambda.Runtime.NODEJS_24_X,
        description: "Processes Amazon Translate batch job completion",
        timeout: cdk.Duration.minutes(5),
        memorySize: 1024,
        entry: "../api/src/event/translateJobStateChangeHandler.ts",
        handler: "handler",
        bundling: {
          minify: true,
          sourceMap: true,
          target: "es2020",
        },
        environment: {
          TABLE_NAME: dataTable.tableName,
          BUCKET_NAME: dataBucket.bucketName,
          APPLICATION_NAME: props.parameters.ApplicationName,
          ENVIRONMENT: props.parameters.Environment,
          ...localHandlerEnvironment,
        },
      },
    );
    translateJobStateChangeFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["translate:DescribeTextTranslationJob"],
        resources: ["*"],
        effect: iam.Effect.ALLOW,
      }),
    );
    dataBucket.grantReadWrite(translateJobStateChangeFunction);
    dataTable.grantReadWriteData(translateJobStateChangeFunction);

    const translateJobStateChangeRule = new events.Rule(
      this,
      "TranslateJobStateChangeRule",
      {
        eventPattern: {
          source: ["aws.translate"],
          detailType: ["Translate TextTranslationJob State Change"],
          detail: {
            jobStatus: [
              "COMPLETED",
              "COMPLETED_WITH_ERROR",
              "FAILED",
              "STOPPED",
            ],
          },
        },
      },
    );
    translateJobStateChangeRule.addTarget(
      new targets.LambdaFunction(translateJobStateChangeFunction),
    );
    translateJobStateChangeFunction.addPermission(
      "TranslateJobStateChangeFunctionPermission",
      {
        action: "lambda:InvokeFunction",
        principal: new iam.ServicePrincipal("events.amazonaws.com"),
        sourceArn: translateJobStateChangeRule.ruleArn,
      },
    );

    const usageProjectionFunction = new NodejsFunction(
      this,
      "UsageProjectionFunction",
      {
        runtime: lambda.Runtime.NODEJS_24_X,
        description:
          "Projects transcription records into the permanent usage table",
        timeout: cdk.Duration.seconds(30),
        memorySize: 512,
        entry: "../api/src/event/usageProjectionHandler.ts",
        handler: "handler",
        bundling: {
          minify: true,
          sourceMap: true,
          target: "es2020",
        },
        environment: {
          USAGE_TABLE_NAME: usageTable.tableName,
          APPLICATION_NAME: props.parameters.ApplicationName,
          ENVIRONMENT: props.parameters.Environment,
        },
      },
    );
    const usageProjectionDlq = new sqs.Queue(this, "UsageProjectionDlq", {
      retentionPeriod: cdk.Duration.days(14),
      enforceSSL: true,
    });

    usageProjectionFunction.addEventSource(
      new eventsources.DynamoEventSource(dataTable, {
        startingPosition: lambda.StartingPosition.LATEST,
        batchSize: 100,
        maxBatchingWindow: cdk.Duration.seconds(10),
        retryAttempts: 3,
        bisectBatchOnError: true,
        reportBatchItemFailures: true,
        onFailure: new eventsources.SqsDlq(usageProjectionDlq),
      }),
    );
    usageTable.grantWriteData(usageProjectionFunction);

    // Deduplicated because a local deploy serves the frontend from
    // localhost:3000 over http, which is already the first entry, and Cognito
    // rejects a callback list with a repeated URL.
    const redirectUrls = [
      ...new Set([
        "http://localhost:3000/",
        `${frontEndScheme}://${props.parameters.FrontEndDomainName}/`,
      ]),
    ];

    const userPoolClient = userPool.addClient("UserPoolClient", {
      supportedIdentityProviders:
        props.parameters.SupportedIdentityProviders.map((provider) =>
          cognito.UserPoolClientIdentityProvider.custom(provider),
        ),
      oAuth: {
        callbackUrls: redirectUrls,
        logoutUrls: redirectUrls,
        flows: {
          authorizationCodeGrant: true,
          implicitCodeGrant: false,
        },
        scopes: [
          cognito.OAuthScope.EMAIL,
          cognito.OAuthScope.OPENID,
          cognito.OAuthScope.PHONE,
          cognito.OAuthScope.PROFILE,
        ],
      },
    });
    (
      userPoolClient.node.defaultChild as cognito.CfnUserPoolClient
    ).explicitAuthFlows = ["ALLOW_REFRESH_TOKEN_AUTH"];

    const providerName = cdk.Fn.importValue(
      `${props.parameters.UserPoolStackName}-UserPoolProviderName`,
    );
    const identityPool = new cognito.CfnIdentityPool(this, "IdentityPool", {
      allowUnauthenticatedIdentities: true,
      cognitoIdentityProviders: [
        {
          clientId: userPoolClient.userPoolClientId,
          providerName: providerName,
        },
      ],
    });

    const amplifyAuthorizedRole = new iam.Role(this, "AuthorizedRole", {
      assumedBy: new iam.FederatedPrincipal(
        "cognito-identity.amazonaws.com",
        {
          StringEquals: {
            "cognito-identity.amazonaws.com:aud": identityPool.ref,
          },
          "ForAnyValue:StringLike": {
            "cognito-identity.amazonaws.com:amr": "authenticated",
          },
        },
        "sts:AssumeRoleWithWebIdentity",
      ).withSessionTags(),
      inlinePolicies: {
        "s3-authorized-policy": new iam.PolicyDocument({
          statements: [
            // Access files stored under the qutIdentityId prefix
            new iam.PolicyStatement({
              actions: ["s3:ListBucket"],
              resources: [dataBucket.bucketArn],
              conditions: {
                StringLike: {
                  "s3:prefix": [
                    // biome-ignore lint/suspicious/noTemplateCurlyInString: AWS IAM policy variable, not a JS template literal
                    "users/${aws:PrincipalTag/qutIdentityId}/",
                    // biome-ignore lint/suspicious/noTemplateCurlyInString: AWS IAM policy variable, not a JS template literal
                    "users/${aws:PrincipalTag/qutIdentityId}/*",
                  ],
                },
              },
            }),
            new iam.PolicyStatement({
              actions: ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
              resources: [
                `${dataBucket.bucketArn}/users/\${aws:PrincipalTag/qutIdentityId}/*`,
              ],
            }),
          ],
        }),
      },
    });

    const amplifyUnAuthorizedRole = new iam.Role(this, "UnAuthorizedRole", {
      assumedBy: new iam.FederatedPrincipal("cognito-identity.amazonaws.com", {
        StringEquals: {
          "cognito-identity.amazonaws.com:aud": identityPool.ref,
        },
        "ForAnyValue:StringLike": {
          "cognito-identity.amazonaws.com:amr": "unauthenticated",
        },
      }),
    });

    new cognito.CfnIdentityPoolRoleAttachment(
      this,
      "IdentityPoolRoleAttachment",
      {
        identityPoolId: identityPool.ref,
        roles: {
          authenticated: amplifyAuthorizedRole.roleArn,
          unauthenticated: amplifyUnAuthorizedRole.roleArn,
        },
      },
    );

    new cognito.CfnIdentityPoolPrincipalTag(this, "IdentityPoolPrincipalTag", {
      identityPoolId: identityPool.ref,
      identityProviderName: providerName,
      useDefaults: false,
      principalTags: {
        qutIdentityId: "custom:qutIdentityId",
      },
    });

    // The emulator has no custom domain or certificate, so the API is reached
    // on its execute-api route rather than behind the real deployment's TLS
    // fronted domain.
    const apiEndpoint = emulator
      ? `${emulator.endpoint.replace(/\/$/, "")}/_aws/execute-api/${api.restApiId}/${api.deploymentStage.stageName}`
      : `https://${props.parameters.ApiDomainName}`;
    const frontEndOrigin = `${frontEndScheme}://${props.parameters.FrontEndDomainName}/`;

    new cdk.CfnOutput(this, "FrontEndEnvironment", {
      description: "The environment variables to build the front end",
      value: envFormat({
        NEXT_PUBLIC_ENV: props.parameters.Environment,
        NEXT_PUBLIC_APPLICATION_NAME: props.parameters.ApplicationName,
        NEXT_PUBLIC_API_ENDPOINT: apiEndpoint,
        NEXT_PUBLIC_AUTH_IDENTITY_POOL_ID: identityPool.ref,
        NEXT_PUBLIC_AUTH_USER_POOL_ID: userPool.userPoolId,
        NEXT_PUBLIC_AUTH_USER_POOL_CLIENT_ID: userPoolClient.userPoolClientId,
        NEXT_PUBLIC_AUTH_SIGN_IN_REDIRECT: frontEndOrigin,
        NEXT_PUBLIC_AUTH_SIGN_OUT_REDIRECT: frontEndOrigin,
        NEXT_PUBLIC_AUTH_DOMAIN: cdk.Fn.importValue(
          `${props.parameters.UserPoolStackName}-DomainName`,
        ),
        NEXT_PUBLIC_TRANSCRIPTION_BUCKET: dataBucket.bucketName,
        ...emulatorFrontEndEnvironment,
        ...(props.parameters.SplunkRumAccessToken
          ? {
              NEXT_PUBLIC_SPLUNK_RUM_ACCESS_TOKEN:
                props.parameters.SplunkRumAccessToken,
            }
          : {}),
        ...(props.parameters.DmpWebUrl
          ? { NEXT_PUBLIC_DMP_URL: props.parameters.DmpWebUrl }
          : {}),
        ...(props.parameters.UmamiWebsiteId && props.parameters.UmamiUrl
          ? {
              NEXT_PUBLIC_UMAMI_WEBSITE_ID: props.parameters.UmamiWebsiteId,
              NEXT_PUBLIC_UMAMI_URL: props.parameters.UmamiUrl,
            }
          : {}),
      }),
    });
  }
}
