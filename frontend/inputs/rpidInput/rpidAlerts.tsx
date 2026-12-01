import { Button, Spinner, Text } from "@chakra-ui/react";
import type { FunctionComponent } from "react";
import { ExternalLink } from "@/components/externalLink";
import { Alert } from "@/components/ui/alert";
import type { UseRpidsState } from "../../hooks/useRpids";
import { DMP_URL } from "../../utils/dmp";

export const NO_PLANS_TITLE = "You have no active research plans.";
export const PLANS_FAILED_TITLE = "Your research plans could not be retrieved.";

export interface RpidAlertsProps
  extends Pick<UseRpidsState, "rpids" | "isLoading" | "isError"> {
  /** Shows a button that checks the user's plans again. */
  onCheckAgain?: () => void;
  isChecking?: boolean;
}

/** Explains why there is no RPID to choose when the user's list is unavailable or empty. */
export const RpidAlerts: FunctionComponent<RpidAlertsProps> = ({
  rpids,
  isLoading,
  isError,
  onCheckAgain,
  isChecking = false,
}) => {
  // aria-disabled rather than disabled keeps focus on the button while it
  // checks, so screen reader users stay where they were.
  const checkAgain = onCheckAgain && (
    <Button
      variant={"outline"}
      size={"sm"}
      mt={3}
      aria-disabled={isChecking}
      aria-busy={isChecking}
      onClick={() => !isChecking && onCheckAgain()}
    >
      {isChecking && <Spinner size={"inherit"} color={"inherit"} />}
      {isChecking ? "Checking..." : "Check again"}
    </Button>
  );

  if (isError) {
    return (
      <Alert status={"error"} title={PLANS_FAILED_TITLE}>
        <Text>
          A Research Plan Identifier (RPID) is required to use this service.
          Please try again later, or check your plans in the{" "}
          <ExternalLink href={DMP_URL}>Data Management Planner</ExternalLink>.
          If the problem persists, contact eResearch support at{" "}
          <ExternalLink
            href={"mailto:eresearch@qut.edu.au"}
            target={undefined}
            withIcon={false}
          >
            eresearch@qut.edu.au
          </ExternalLink>
          .
        </Text>
        {checkAgain}
      </Alert>
    );
  }
  if (!isLoading && rpids?.length === 0) {
    return (
      <Alert status={"warning"} title={NO_PLANS_TITLE}>
        <Text>
          A Research Plan Identifier (RPID) is required to use this service.
          Create a data management plan in the{" "}
          <ExternalLink href={DMP_URL}>Data Management Planner</ExternalLink>,
          or ask the lead of a project you work on to add you to its plan.
        </Text>
        {checkAgain}
      </Alert>
    );
  }
  return null;
};

export default RpidAlerts;
