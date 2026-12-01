import { Box, VisuallyHidden } from "@chakra-ui/react";
import {
  type FunctionComponent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { LoadingPage } from "@/components/loadingPage";
import { useFeatures } from "../../hooks/useFeatures";
import { useRpids } from "../../hooks/useRpids";
import {
  NO_PLANS_TITLE,
  PLANS_FAILED_TITLE,
  RpidAlerts,
} from "../../inputs/rpidInput";

export interface RequireResearchPlanProps {
  /**
   * Keeps the children while true, whatever the plans, so a refetch that
   * finds none can't hide uploads in progress.
   */
  inProgress?: boolean;
  children?: ReactNode;
}

type CheckResult = "found" | "none" | "failed";

/**
 * Shows its children only to users who can choose a research plan, or to
 * everyone while the rpid feature is off. Other users see why they can't
 * continue, with a button that checks their plans again.
 */
export const RequireResearchPlan: FunctionComponent<
  RequireResearchPlanProps
> = ({ inProgress = false, children }) => {
  const { features, isLoading: featuresLoading } = useFeatures();
  const { rpids, isError, isFetched, refetch } = useRpids();
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<CheckResult>();
  const childrenRef = useRef<HTMLDivElement>(null);
  const allowed =
    inProgress || (!featuresLoading && (!features?.rpid || !!rpids?.length));

  // The check can settle before its plans reach the page, so wait for the
  // children before moving focus to them.
  useEffect(() => {
    if (allowed && checkResult === "found") {
      childrenRef.current?.focus();
      setCheckResult(undefined);
    }
  }, [allowed, checkResult]);

  const onCheckAgain = () => {
    setChecking(true);
    setCheckResult(undefined);
    void refetch().then((answer) => {
      setChecking(false);
      setCheckResult(
        answer.rpids?.length
          ? "found"
          : answer.isError || !answer.rpids
            ? "failed"
            : "none",
      );
    });
  };

  if (allowed) {
    return (
      <Box ref={childrenRef} tabIndex={-1} outline={"none"}>
        {children}
      </Box>
    );
  }
  // A retry after a failure clears isError until it settles, but the plans
  // stay undefined, so the failure stays on screen while the retry runs.
  const failed = isError || rpids === undefined;
  return (
    <>
      {featuresLoading || !isFetched ? (
        <LoadingPage label={"Loading..."} />
      ) : (
        <RpidAlerts
          rpids={rpids}
          isLoading={false}
          isError={failed}
          onCheckAgain={onCheckAgain}
          isChecking={checking}
        />
      )}
      {/* These stay mounted and are emptied when a check starts, so each
          check's result is announced, even when it matches the last. */}
      <VisuallyHidden role={"status"}>
        {checkResult === "none" && !failed && NO_PLANS_TITLE}
      </VisuallyHidden>
      <VisuallyHidden role={"alert"}>
        {checkResult === "failed" && failed && PLANS_FAILED_TITLE}
      </VisuallyHidden>
    </>
  );
};

export default RequireResearchPlan;
