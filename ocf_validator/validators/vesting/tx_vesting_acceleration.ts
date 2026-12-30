import { defineValidator } from "../checkKit";
import { noEarlierRemoval } from "../checks";
import { VESTING_FAMILIES, vestingSecurityIssued } from "./checks";

export const TX_VESTING_ACCELERATION = defineValidator({
  transaction: "TX_VESTING_ACCELERATION",
  effect: "none",
  families: VESTING_FAMILIES,
  checks: [noEarlierRemoval, vestingSecurityIssued],
});
