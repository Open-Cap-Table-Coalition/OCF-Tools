import { defineValidator } from "../checkKit";
import { noEarlierRemoval } from "../checks";
import { VESTING_FAMILIES, vestingConditionNamed, vestingSecurityIssued } from "./checks";

export const TX_VESTING_EVENT = defineValidator({
  transaction: "TX_VESTING_EVENT",
  effect: "none",
  families: VESTING_FAMILIES,
  checks: [noEarlierRemoval, vestingSecurityIssued, vestingConditionNamed("VESTING_EVENT")],
});
