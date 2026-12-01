import * as cdk from "aws-cdk-lib";
import { Capture, Match, Template } from "aws-cdk-lib/assertions";
import { ApiStack, type ApiStackProps } from "../lib/api-stack";

const parameters: ApiStackProps["parameters"] = {
  ApiDomainName: "transcription-api.example.com",
  ApplicationName: "Transcription",
  AwsRoute53CloudFrontHostedZoneId: "Z2FDTNDATAQYW2",
  DmpApiUrl: "https://dmp-api.example.com",
  DmpCredentialsParameter: "/app/dev/transcription/dmp-credentials",
  DmpTokenUrl: "https://dmp-auth.example.com/oauth2/token",
  DmpWebUrl: "https://dmp.example.com",
  Environment: "dev",
  FrontEndDomainName: "transcription.example.com",
  GlobalCertificateArn:
    "arn:aws:acm:us-east-1:111111111111:certificate/11111111-1111-1111-1111-111111111111",
  GlobalWafArn:
    "arn:aws:wafv2:us-east-1:111111111111:global/webacl/global/11111111-1111-1111-1111-111111111111",
  HostedZoneName: "example.com",
  IdentityProviderLogoutURL: "https://idp.example.com/logout",
  LogBucketSuffix: "logs",
  RegionalCertificateArn:
    "arn:aws:acm:ap-southeast-2:111111111111:certificate/22222222-2222-2222-2222-222222222222",
  RegionalWafArn:
    "arn:aws:wafv2:ap-southeast-2:111111111111:regional/webacl/regional/22222222-2222-2222-2222-222222222222",
  SubnetIds: ["subnet-11111111", "subnet-22222222", "subnet-33333333"],
  SupportedIdentityProviders: ["COGNITO"],
  UserPoolStackName: "dev-user-pool",
  VpcId: "vpc-11111111",
};

const env = { account: "111111111111", region: "ap-southeast-2" };

const FEATURE_FLAGS_PARAMETER = "/app/dev/transcription/features";

/**
 * A local deploy is described by its configuration, not by a flag: the emulator
 * endpoint is set and the parameters for resources with no local counterpart
 * are empty. Mirrors deployment/config/local.json.
 */
const localProps: Partial<ApiStackProps> = {
  emulator: { endpoint: "http://localhost:20005" },
  parameters: {
    ...parameters,
    ApiDomainName: "",
    DmpApiUrl: "http://transcription-dmp:8080",
    DmpCredentialsParameter: "/app/local/transcription/dmp-credentials",
    DmpTokenUrl: "http://transcription-dmp:8080/oauth2/token",
    DmpWebUrl: undefined,
    Environment: "local",
    FrontEndDomainName: "localhost:3000",
    HostedZoneName: "",
    RegionalCertificateArn: "",
    RegionalWafArn: "",
    SubnetIds: [],
    VpcId: "",
  },
};

const synthesise = (props?: Partial<ApiStackProps>): Template => {
  const app = new cdk.App();
  const stack = new ApiStack(app, "TranscriptionStack", {
    stackName: "dev-transcription",
    parameters,
    featureFlagsParameterName: FEATURE_FLAGS_PARAMETER,
    env,
    ...props,
  });
  return Template.fromStack(stack);
};

describe("ApiStack", () => {
  describe("under a real deploy", () => {
    const template = () => synthesise();

    it("puts the api function in a vpc", () => {
      template().resourceCountIs("AWS::EC2::SecurityGroup", 1);
      template().hasResourceProperties("AWS::Lambda::Function", {
        VpcConfig: Match.objectLike({
          SubnetIds: parameters.SubnetIds,
        }),
      });
    });

    it("associates a web acl", () => {
      template().hasResourceProperties("AWS::WAFv2::WebACLAssociation", {
        WebACLArn: parameters.RegionalWafArn,
      });
    });

    it("creates a custom domain and alias record", () => {
      template().hasResourceProperties("AWS::ApiGateway::DomainName", {
        DomainName: parameters.ApiDomainName,
        RegionalCertificateArn: parameters.RegionalCertificateArn,
      });
      template().resourceCountIs("AWS::ApiGateway::BasePathMapping", 1);
      template().hasResourceProperties("AWS::Route53::RecordSet", {
        Name: `${parameters.ApiDomainName}.`,
        Type: "A",
      });
    });

    it("lets the functions that check rpids read the dmp credentials", () => {
      const synthesised = template();
      const dmpFunctions = Object.values(
        synthesised.findResources("AWS::Lambda::Function"),
      ).filter((fn) => fn.Properties.Environment?.Variables?.DMP_API_URL);
      expect(dmpFunctions).toHaveLength(2);
      dmpFunctions.forEach((fn) => {
        expect(fn.Properties.Environment.Variables).toMatchObject({
          DMP_API_URL: parameters.DmpApiUrl,
          DMP_TOKEN_URL: parameters.DmpTokenUrl,
          DMP_CREDENTIALS_PARAMETER: parameters.DmpCredentialsParameter,
        });
      });
      const policies = JSON.stringify(
        synthesised.findResources("AWS::IAM::Policy"),
      );
      expect(policies).toContain("ssm:GetParameter");
      expect(policies).toContain(
        `:parameter${parameters.DmpCredentialsParameter}`,
      );
    });

    it("links the front end to the dmp", () => {
      expect(
        JSON.stringify(template().findOutputs("FrontEndEnvironment")),
      ).toContain(`NEXT_PUBLIC_DMP_URL=${parameters.DmpWebUrl}`);
    });

    it("lets the functions that check feature flags read them at runtime", () => {
      const synthesised = template();
      const flagFunctions = Object.values(
        synthesised.findResources("AWS::Lambda::Function"),
      ).filter(
        (fn) => fn.Properties.Environment?.Variables?.FEATURE_FLAGS_PARAMETER,
      );
      expect(flagFunctions).toHaveLength(2);
      flagFunctions.forEach((fn) => {
        expect(
          fn.Properties.Environment.Variables.FEATURE_FLAGS_PARAMETER,
        ).toBe(FEATURE_FLAGS_PARAMETER);
      });
      expect(
        JSON.stringify(synthesised.findResources("AWS::IAM::Policy")),
      ).toContain(`:parameter${FEATURE_FLAGS_PARAMETER}`);
      synthesised.resourceCountIs("AWS::SSM::Parameter", 0);
    });

    it("deploys before the feature flags parameter exists", () => {
      const synthesised = template();
      expect(JSON.stringify(synthesised.toJSON())).not.toContain(
        `{{resolve:ssm:${FEATURE_FLAGS_PARAMETER}}}`,
      );
      expect(JSON.stringify(synthesised.findParameters("*"))).not.toContain(
        FEATURE_FLAGS_PARAMETER,
      );
    });

    it("serves the feature flags without a token", () => {
      const synthesised = template();
      const [featuresResource] = Object.keys(
        synthesised.findResources("AWS::ApiGateway::Resource", {
          Properties: { PathPart: "features" },
        }),
      );
      synthesised.hasResourceProperties("AWS::ApiGateway::Method", {
        HttpMethod: "GET",
        AuthorizationType: "NONE",
        ResourceId: { Ref: featuresResource },
      });
    });

    it("projects job records into a usage table that never expires", () => {
      const synthesised = template();
      synthesised.hasResource("AWS::DynamoDB::Table", {
        DeletionPolicy: "Retain",
        Properties: Match.objectLike({
          DeletionProtectionEnabled: true,
          PointInTimeRecoverySpecification: {
            PointInTimeRecoveryEnabled: true,
          },
          TimeToLiveSpecification: Match.absent(),
          GlobalSecondaryIndexes: [
            Match.objectLike({ IndexName: "byRpid" }),
            Match.objectLike({ IndexName: "byPeriod" }),
          ],
        }),
      });
      synthesised.hasResourceProperties("AWS::Lambda::EventSourceMapping", {
        EventSourceArn: { "Fn::GetAtt": ["Table", "StreamArn"] },
        FunctionResponseTypes: ["ReportBatchItemFailures"],
        BisectBatchOnFunctionError: true,
        DestinationConfig: { OnFailure: { Destination: Match.anyValue() } },
      });
    });

    it("lets the api write usage profiles, the upload handler read them, and the measuring handlers add to usage records", () => {
      const synthesised = template();
      const usageTable = Object.keys(
        synthesised.findResources("AWS::DynamoDB::Table"),
      ).find((id) => id.startsWith("UsageTable"));
      const usageTableActions = (description: string) => {
        const [fn] = Object.values(
          synthesised.findResources("AWS::Lambda::Function", {
            Properties: { Description: description },
          }),
        );
        expect(fn.Properties.Environment.Variables.USAGE_TABLE_NAME).toEqual({
          Ref: usageTable,
        });
        const [role] = fn.Properties.Role["Fn::GetAtt"];
        return Object.values(synthesised.findResources("AWS::IAM::Policy"))
          .filter((policy) =>
            policy.Properties.Roles.some(
              (policyRole: { Ref: string }) => policyRole.Ref === role,
            ),
          )
          .flatMap((policy) => policy.Properties.PolicyDocument.Statement)
          .filter((statement) =>
            JSON.stringify(statement.Resource).includes(`"${usageTable}"`),
          )
          .flatMap((statement) => [statement.Action].flat());
      };

      const apiActions = usageTableActions("Serve the HTTP API");
      expect(apiActions).toEqual(["dynamodb:PutItem"]);
      const uploadActions = usageTableActions(
        "Starts transcription jobs when triggered by S3 events",
      );
      expect(uploadActions).toEqual(["dynamodb:GetItem"]);
      // For a job the user deleted while they measured it.
      for (const description of [
        "Copies transcription job output to the user's readable folder",
        "Generates a summary of the transcription output",
        "Starts an Amazon Translate batch job for completed transcriptions",
      ]) {
        expect(usageTableActions(description)).toEqual(["dynamodb:UpdateItem"]);
      }
    });

    it("leaves the x-ray daemon address at the lambda default", () => {
      Object.values(template().findResources("AWS::Lambda::Function")).forEach(
        (fn) => {
          expect(fn.Properties.Environment?.Variables ?? {}).not.toHaveProperty(
            "AWS_XRAY_CONTEXT_MISSING",
          );
        },
      );
    });

    it("answers cors preflights from api gateway", () => {
      template().hasResourceProperties("AWS::ApiGateway::Method", {
        HttpMethod: "OPTIONS",
        AuthorizationType: "NONE",
      });
    });

    it("allows only refresh token auth", () => {
      template().hasResourceProperties("AWS::Cognito::UserPoolClient", {
        ExplicitAuthFlows: ["ALLOW_REFRESH_TOKEN_AUTH"],
      });
    });

    it("collects incomplete multipart uploads", () => {
      template().hasResourceProperties("AWS::S3::Bucket", {
        LifecycleConfiguration: {
          Rules: Match.arrayWith([
            Match.objectLike({
              AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 },
            }),
          ]),
        },
      });
    });

    it("allows summarisation through the Australian inference profile", () => {
      const stack = template();
      const role = new Capture();
      stack.hasResourceProperties("AWS::Lambda::Function", {
        Description: "Generates a summary of the transcription output",
        Role: { "Fn::GetAtt": role },
      });
      stack.hasResourceProperties("AWS::IAM::Policy", {
        Roles: [{ Ref: role.asArray()[0] }],
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Action: "bedrock:InvokeModel",
              Effect: "Allow",
              Resource: [
                `arn:aws:bedrock:${env.region}:${env.account}:inference-profile/au.anthropic.claude-haiku-5-5`,
                "arn:aws:bedrock:ap-southeast-2::foundation-model/anthropic.claude-haiku-5-5",
                "arn:aws:bedrock:ap-southeast-4::foundation-model/anthropic.claude-haiku-5-5",
              ],
            }),
          ]),
        },
      });
    });

    it("lets the api delete a job's objects and its transcribe job", () => {
      const stack = template();
      const role = new Capture();
      const objects = (pattern: string) => ({
        "Fn::Join": [
          "",
          [{ "Fn::GetAtt": ["TranscriptionBucket", "Arn"] }, pattern],
        ],
      });
      stack.hasResourceProperties("AWS::Lambda::Function", {
        Description: "Serve the HTTP API",
        Role: { "Fn::GetAtt": role },
      });
      stack.hasResourceProperties("AWS::IAM::Policy", {
        Roles: [{ Ref: role.asArray()[0] }],
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Action: [
                "transcribe:GetTranscriptionJob",
                "transcribe:DeleteTranscriptionJob",
              ],
              Effect: "Allow",
              Resource: `arn:aws:transcribe:${env.region}:${env.account}:transcription-job/*`,
            }),
            Match.objectLike({
              Action: "s3:DeleteObject",
              Effect: "Allow",
              Resource: [
                objects("/users/*/*.upload"),
                objects("/users/*/*.json"),
                objects("/users/*/summary/*"),
                objects("/users/*/translations/*"),
                objects("/transcription/*"),
                objects("/translations/input/*"),
                objects("/translations/output/*"),
              ],
            }),
            Match.objectLike({
              Action: "s3:ListBucket",
              Effect: "Allow",
              Resource: { "Fn::GetAtt": ["TranscriptionBucket", "Arn"] },
              Condition: {
                StringLike: {
                  "s3:prefix": [
                    "users/*/translations/*",
                    "translations/input/*",
                    "translations/output/*",
                  ],
                },
              },
            }),
          ]),
        },
      });
    });
  });

  describe("with no dmp configured", () => {
    const { DmpApiUrl, DmpCredentialsParameter, DmpTokenUrl, ...withoutDmp } =
      parameters;

    it("gives the functions neither the dmp nor its credentials", () => {
      const template = synthesise({ parameters: withoutDmp });
      Object.values(template.findResources("AWS::Lambda::Function")).forEach(
        (fn) => {
          expect(fn.Properties.Environment?.Variables ?? {}).not.toHaveProperty(
            "DMP_API_URL",
          );
        },
      );
      expect(
        JSON.stringify(template.findResources("AWS::IAM::Policy")),
      ).not.toContain(`:parameter${DmpCredentialsParameter}`);
    });

    it("refuses a partly configured dmp", () => {
      expect(() =>
        synthesise({ parameters: { ...withoutDmp, DmpApiUrl } }),
      ).toThrow(
        "Set all of DmpApiUrl, DmpCredentialsParameter and DmpTokenUrl, or none of them.",
      );
    });
  });

  describe("with an individual parameter left empty", () => {
    it("omits only the web acl when no regional waf is configured", () => {
      const template = synthesise({
        parameters: { ...parameters, RegionalWafArn: "" },
      });
      template.resourceCountIs("AWS::WAFv2::WebACLAssociation", 0);
      template.resourceCountIs("AWS::Route53::RecordSet", 1);
      template.resourceCountIs("AWS::ApiGateway::DomainName", 1);
    });

    it("omits only the alias record when no hosted zone is configured", () => {
      const template = synthesise({
        parameters: { ...parameters, HostedZoneName: "" },
      });
      template.resourceCountIs("AWS::Route53::RecordSet", 0);
      template.resourceCountIs("AWS::WAFv2::WebACLAssociation", 1);
      template.resourceCountIs("AWS::ApiGateway::DomainName", 1);
    });
  });

  describe("under local deploy", () => {
    const localTemplate = () => synthesise(localProps);

    it("does not put the api function in a vpc", () => {
      localTemplate().resourceCountIs("AWS::EC2::SecurityGroup", 0);
      localTemplate().hasResourceProperties("AWS::Lambda::Function", {
        VpcConfig: Match.absent(),
      });
    });

    it("does not associate a web acl", () => {
      localTemplate().resourceCountIs("AWS::WAFv2::WebACLAssociation", 0);
    });

    it("does not create a custom domain or alias record", () => {
      localTemplate().resourceCountIs("AWS::ApiGateway::DomainName", 0);
      localTemplate().resourceCountIs("AWS::ApiGateway::BasePathMapping", 0);
      localTemplate().resourceCountIs("AWS::Route53::RecordSet", 0);
    });

    it("summarises with the foundation model id, which AWS rejects", () => {
      const summariseEnvironment = (template: Template) =>
        Object.values(template.findResources("AWS::Lambda::Function")).find(
          (fn) =>
            fn.Properties.Description ===
            "Generates a summary of the transcription output",
        )?.Properties.Environment.Variables;
      expect(summariseEnvironment(localTemplate())).toMatchObject({
        BEDROCK_MODEL_ID: "anthropic.claude-haiku-5-5",
      });
      expect(summariseEnvironment(synthesise())).not.toHaveProperty(
        "BEDROCK_MODEL_ID",
      );
    });

    it("tolerates a missing x-ray daemon in the application functions", () => {
      const applicationFunctions = Object.values(
        localTemplate().findResources("AWS::Lambda::Function"),
      ).filter((fn) => fn.Properties.Environment?.Variables?.APPLICATION_NAME);
      expect(applicationFunctions).toHaveLength(8);
      applicationFunctions.forEach((fn) => {
        expect(fn.Properties.Environment.Variables).toMatchObject({
          AWS_XRAY_CONTEXT_MISSING: "LOG_ERROR",
        });
      });
    });

    // A preflight carries no credentials, so it has to reach an unauthenticated
    // OPTIONS method. Without one it matches the authorized proxy method and is
    // rejected, and the browser blocks every API call the frontend makes.
    it("answers cors preflights without requiring a token", () => {
      localTemplate().hasResourceProperties("AWS::ApiGateway::Method", {
        HttpMethod: "OPTIONS",
        AuthorizationType: "NONE",
      });
      localTemplate().hasResourceProperties("AWS::ApiGateway::Method", {
        HttpMethod: "ANY",
        AuthorizationType: "COGNITO_USER_POOLS",
      });
    });

    it("signs in through the hosted ui rather than with a password", () => {
      localTemplate().hasResourceProperties("AWS::Cognito::UserPoolClient", {
        ExplicitAuthFlows: ["ALLOW_REFRESH_TOKEN_AUTH"],
      });
    });

    // `next dev` serves the frontend over http on localhost:3000, which every
    // client already registers, so the list holds it once.
    it("registers the callback urls over http", () => {
      localTemplate().hasResourceProperties("AWS::Cognito::UserPoolClient", {
        CallbackURLs: ["http://localhost:3000/"],
      });
    });

    it("points the front end at the emulator over http", () => {
      const output = JSON.stringify(
        localTemplate().findOutputs("FrontEndEnvironment"),
      );
      expect(output).toContain(
        "NEXT_PUBLIC_AWS_ENDPOINT=http://localhost:20005",
      );
      expect(output).toContain(
        "NEXT_PUBLIC_AUTH_SIGN_IN_REDIRECT=http://localhost:3000/",
      );
      expect(output).toContain("/_aws/execute-api/");
    });
  });
});
