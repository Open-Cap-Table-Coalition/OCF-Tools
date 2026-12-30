import type { OCFVestingTriggerType } from "@opencaptablecoalition/ocf-types";
import type { DeepReadonly } from "../../../types/validator";
import type { VestingFamily } from "..";
import { securityField } from "../../nodes";
import { text, type CheckContext, type CheckObject, type ReadField } from "../checkKit";
import { removalBefore, transactionsOn } from "../checks";

/**
 * Keep this list in step with the issuance types that have vesting terms. The build checks the
 * match.
 */
export const VESTING_FAMILIES = [
  "stockIssuances",
  "warrantIssuances",
  "equityCompensation",
] as const satisfies readonly VestingFamily[];

type Vesting = { object_type: string; security_id: string; date: string };

/** Both checks read the security's issuance and whether an earlier transaction removed it. */
const issuanceReads = ({ security_id }: DeepReadonly<Vesting>) => [
  securityField(undefined, security_id, "issuance"),
  securityField(undefined, security_id, "removal"),
  ...VESTING_FAMILIES.map((family) => securityField(family, security_id, "issuance")),
];

/** The security's issuance, if it is in a family that vests. */
const vestingIssuance = (read: ReadField, securityId: string) =>
  VESTING_FAMILIES.map((family) => read(securityField(family, securityId, "issuance"))).find(Boolean);

/** A security removed earlier that day still counts, because vesting on the removal date is allowed. */
export const vestingSecurityIssued = {
  id: "vesting-security-issued",
  severity: "error",
  description:
    "The transaction's security_id names stock, a warrant or equity compensation issued on or before the transaction's date.",
  reads: issuanceReads,
  run: (context, data, read) => {
    const { security_id, date } = data;
    // no-earlier-removal already reports vesting on a security removed on an earlier day.
    if (removalBefore(data, read)) return [];
    if (vestingIssuance(read, security_id)) return [];

    const issued = read(securityField(undefined, security_id, "issuance"));
    if (issued) {
      return [text`The security ${security_id} was issued by ${issued.object_type} ${issued.id}, which has no vesting terms in OCF.`];
    }
    const later = transactionsOn(context, security_id).find((ele) => ele.object_type.endsWith("_ISSUANCE"));
    return later && later.date > date
      ? [text`The security ${security_id} is issued on ${later.date}, after this transaction (${date}).`]
      : [text`No stock, warrant or equity compensation issuance with security_id ${security_id} appears in the package.`];
  },
} satisfies CheckObject<Vesting>;

/** The parts of a vesting condition this check reads. Nothing checks a condition's shape first. */
type Condition = { id?: unknown; trigger?: { type?: unknown } } | null | undefined;

/** List the conditions of the vesting terms with this ID, or undefined if the package has no such terms. */
function conditionsOf(context: DeepReadonly<CheckContext>, termsId: string): Condition[] | undefined {
  const terms = context.ocfPackageContent.vestingTerms.filter((item) => item?.id === termsId);
  if (!terms.length) return undefined;
  return terms.flatMap((item) => "vesting_conditions" in item && Array.isArray(item.vesting_conditions) ? item.vesting_conditions : []);
}

/**
 * Build the check for one transaction type. A vesting start names a condition that waits for the
 * vesting start date, and a vesting event names a condition that waits for an event.
 */
export const vestingConditionNamed = (trigger: Extract<OCFVestingTriggerType, "VESTING_START_DATE" | "VESTING_EVENT">) =>
  ({
    id: "vesting-condition-named",
    severity: "error",
    description: `The transaction's vesting_condition_id names a ${trigger} condition in the security's vesting terms.`,
    reads: issuanceReads,
    run: (context, data, read) => {
      const { security_id, vesting_condition_id: conditionId, event_id } = data;
      // Version 2 of a vesting event names an event in a vesting template instead of a condition.
      if (trigger === "VESTING_EVENT" && conditionId == null && event_id != null) return [];
      // After a partial removal, vesting belongs to the balance security, which can have other terms.
      if (removalBefore(data, read)) return [];
      const issuance = vestingIssuance(read, security_id);
      if (!issuance) return []; // vesting-security-issued reports a missing security.

      if (conditionId == null) return ["The transaction has no vesting_condition_id."];
      const termsId = "vesting_terms_id" in issuance ? issuance.vesting_terms_id : undefined;
      if (termsId == null) {
        return [text`The security ${security_id} has no vesting_terms_id, so vesting condition ${conditionId} can't be one of its conditions.`];
      }
      const conditions = conditionsOf(context, termsId);
      if (!conditions) {
        return [text`The package has no vesting terms ${termsId}, which security ${security_id} names, so vesting condition ${conditionId} can't be found.`];
      }
      const named = conditions.filter((condition) => condition?.id === conditionId);
      if (!named.length) return [text`Vesting terms ${termsId} of security ${security_id} have no condition ${conditionId}.`];
      return named.some((condition) => condition?.trigger?.type === trigger)
        ? []
        : [text`Condition ${conditionId} of vesting terms ${termsId} has trigger type ${named[0]?.trigger?.type}, expected ${trigger}.`];
    },
  }) satisfies CheckObject<Vesting & { vesting_condition_id?: string; event_id?: string }>;
