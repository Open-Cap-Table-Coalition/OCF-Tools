import { defineValidator } from "../checkKit";
import { noEarlierRemoval } from "../checks";
import { VESTING_FAMILIES, vestingConditionNamed, vestingSecurityIssued } from "./checks";

export const TX_VESTING_START = defineValidator({
  transaction: "TX_VESTING_START",
  effect: "none",
  families: VESTING_FAMILIES,
  checks: [noEarlierRemoval, vestingSecurityIssued, vestingConditionNamed("VESTING_START_DATE")],
});
