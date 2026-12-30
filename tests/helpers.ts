// Shared test helpers: a full empty context, a whole-validator run over a
// temporary package, an actor seeded straight into `capTable`, the test-only
// event cast, and the family-agnostic validator helpers every migrated-family
// suite builds on. Imported by every suite that drives the machine or a graded
// validator, so each family's tests share one definition.

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { expect } from "vitest";
import { createActor } from "xstate";
import { validateOcfPackage } from "../ocf_validator";
import { readOcfPackage } from "../read_ocf_package";
import { applyTransaction, emptyNodes, outstanding, type NodeMap } from "../ocf_validator/nodes";
import { earliestRemovals, ocfMachine, type OcfMachineEvent } from "../ocf_validator/ocfMachine";
import { TX_DESCRIPTORS, type CollectionKey, type Descriptor } from "../ocf_validator/validators";
import type { Finding } from "../types/finding";
import { expectShadowExplained } from "./lifecycleShadow";
import type { Check, GradedValidator, OcfMachineContext } from "../types/validator";

/** Security families use the original collection names. */
const FAMILIES = ["stockIssuances", "convertibleIssuances", "warrantIssuances", "equityCompensation"] as const satisfies readonly CollectionKey[];

/**
 * Tests can supply starting issuances by family. baseContext stores them in the same form as the
 * validator.
 */
export type ContextSeed = Partial<OcfMachineContext> & { [C in CollectionKey]?: readonly unknown[] };

/** The reducer needs only a collection and an issuance effect to seed this family. */
const issues = (collection: CollectionKey) => ({ effect: "append", collection }) as unknown as Descriptor;

/** Add the starting issuances using the production reducer. */
const seededNodes = (seed: ContextSeed): NodeMap =>
  FAMILIES.reduce(
    (nodes, family) =>
      (seed[family] ?? []).reduce<NodeMap>((map, issuance) => applyTransaction(map, issues(family), issuance as any), nodes),
    seed.nodes ?? emptyNodes(),
  );

/**
 * Start with an empty context, apply test overrides and index removals from the package as the START
 * event does.
 */
export const baseContext = (overrides: ContextSeed = {}): OcfMachineContext => {
  const { stockIssuances, convertibleIssuances, warrantIssuances, equityCompensation, ...fields } = overrides;
  const ocfPackageContent =
    fields.ocfPackageContent ??
    ({
      manifest: { issuer: { legal_name: "Test Co" } },
      stakeholders: [],
      stockClasses: [],
      transactions: [],
      stockLegends: [],
      stockPlans: [],
      vestingTerms: [],
      valuations: [],
    } as OcfMachineContext["ocfPackageContent"]);
  return {
    ocfPackageContent,
    removals: earliestRemovals(ocfPackageContent.transactions),
    findings: [],
    snapshots: [],
    result: "Incomplete",
    nodesAtStartOfDay: emptyNodes(),
    ...fields,
    nodes: seededNodes(overrides),
  };
};

/** Read the family's outstanding issuances in issuance order. */
export const collection = <C extends CollectionKey>(context: OcfMachineContext, family: C) =>
  outstanding(context.nodes, family);

export const validateWithShadow = (dir: string) => {
  const visits: Finding[][] = [];
  const context = validateOcfPackage(readOcfPackage(dir), (findings) => visits.push(findings));
  return { ...context, shadow: expectShadowExplained(context.ocfPackageContent.transactions, { context, visits }) };
};

/** Run a validator on a temporary OCF package written to disk. */
export const validatePackageWith = <T>(validate: (dir: string) => T) => (
  transactions: Record<string, unknown>[],
  stakeholders: { id: string }[] = [],
  stockClasses: { id: string }[] = [],
  stockPlans: Record<string, unknown>[] = [],
  { stockLegends = [], vestingTerms = [] }: { stockLegends?: { id: string }[]; vestingTerms?: { id: string }[] } = {},
) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ocf-tools-test-"));
  try {
    const write = (name: string, content: unknown) =>
      fs.writeFileSync(path.join(dir, name), JSON.stringify(content));
    write("Stakeholders.ocf.json", { items: stakeholders });
    write("StockClasses.ocf.json", { items: stockClasses });
    if (stockPlans.length) write("StockPlans.ocf.json", { items: stockPlans });
    if (stockLegends.length) write("StockLegends.ocf.json", { items: stockLegends });
    if (vestingTerms.length) write("VestingTerms.ocf.json", { items: vestingTerms });
    write("Transactions.ocf.json", { items: transactions });
    write("Manifest.ocf.json", {
      issuer: { legal_name: "Test Co" },
      stakeholders_files: [{ filepath: "Stakeholders.ocf.json" }],
      transactions_files: [{ filepath: "Transactions.ocf.json" }],
      stock_classes_files: [{ filepath: "StockClasses.ocf.json" }],
      vesting_terms_files: vestingTerms.length ? [{ filepath: "VestingTerms.ocf.json" }] : [],
      stock_plans_files: stockPlans.length ? [{ filepath: "StockPlans.ocf.json" }] : [],
      stock_legend_templates_files: stockLegends.length ? [{ filepath: "StockLegends.ocf.json" }] : [],
      valuations_files: [],
    });
    return validate(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

export const validatePackage = validatePackageWith(validateWithShadow);

/** Seed an applied removal for checks that run directly against a context. */
export function contextAfterCancellation(family: string, security_id = "sec1") {
  return validatePackage([
    { ...txRecord(`TX_${family}_ISSUANCE`, "issue", security_id, "2020-01-01"), stakeholder_id: "sh1" },
    txRecord(`TX_${family}_CANCELLATION`, "cancel", security_id, "2020-06-01"),
  ], [{ id: "sh1" }]);
}

/** Start the machine in capTable with the supplied records and issuances. */
export const startSeeded = (context: OcfMachineContext & ContextSeed) =>
  createActor(ocfMachine, {
    snapshot: ocfMachine.resolveState({ value: "capTable", context: baseContext(context) }),
  }).start();

/** Cast a hand-built event to the typed event union (test-only boundary). */
export const ev = (type: string, data: Record<string, unknown> = {}): OcfMachineEvent =>
  ({ type, data } as unknown as OcfMachineEvent);

/** A context whose package `transactions`, `stakeholders` and `vestingTerms` lists are the ones given. */
export const contextWith = (
  overrides: ContextSeed & { transactions?: any[]; stakeholders?: { id: string }[]; vestingTerms?: { id: string }[] } = {},
): OcfMachineContext => {
  const { transactions = [], stakeholders = [], vestingTerms = [], ...rest } = overrides;
  return baseContext({
    ...rest,
    ocfPackageContent: {
      ...baseContext().ocfPackageContent,
      stakeholders,
      transactions,
      vestingTerms,
    } as OcfMachineContext["ocfPackageContent"],
  });
};

/** A context whose stakeholder file holds one stakeholder, `id`. */
export const withStakeholder = (id: string): OcfMachineContext => contextWith({ stakeholders: [{ id }] });

/** Vesting terms with a condition for a vesting start (`vc-start`) and one for a vesting event (`vc-1`). */
export const vestingTermsRecord = (id = "vt-1") => ({
  id,
  object_type: "VESTING_TERMS",
  vesting_conditions: [
    { id: "vc-start", trigger: { type: "VESTING_START_DATE" }, next_condition_ids: ["vc-1"] },
    { id: "vc-1", trigger: { type: "VESTING_EVENT" }, next_condition_ids: [] },
  ],
});

/** A transaction record of the given type on `security_id`, for building offenders and exempt records. */
export const txRecord = (object_type: string, id: string, security_id = "sec1", date = "2021-06-01") => ({
  id,
  object_type,
  security_id,
  date,
});

/** Invoke the graded validator a migrated descriptor carries. */
export const runValidator = (
  key: string,
  context: OcfMachineContext,
  data: Record<string, unknown>,
): Finding[] => {
  const descriptor = TX_DESCRIPTORS[key as keyof typeof TX_DESCRIPTORS] as {
    validate?: GradedValidator<any>;
  };
  if (!descriptor.validate) throw new Error(`${key} carries no graded validate`);
  return descriptor.validate(context, data);
};

/** The checks a descriptor declares, gaps included; empty for a legacy or passthrough descriptor. */
export const declaredChecks = (key: string): readonly Check[] => {
  const descriptor = TX_DESCRIPTORS[key as keyof typeof TX_DESCRIPTORS] as { checks?: readonly Check[] };
  return descriptor.checks ?? [];
};

/** The check ids a descriptor declares as implemented (drops `implemented: false`). */
export const implementedCheckIds = (key: string): string[] =>
  declaredChecks(key).filter((c) => c.implemented !== false).map((c) => c.id);

/**
 * For each of a family's transaction types, scenarios that each fail at least
 * one implemented check. A family suite pairs these with `emittedCheckIds` to
 * show that the checks a descriptor declares implemented are exactly the ones
 * its validator can emit.
 */
export type FailingScenarios<K extends string> = Record<
  K,
  { context: OcfMachineContext; data: Record<string, unknown> }[]
>;

/** Every check id emitted across the failing scenarios for `key`. */
export const emittedCheckIds = <K extends string>(scenarios: FailingScenarios<K>, key: K): Set<string> => {
  const emitted = new Set<string>();
  for (const { context, data } of scenarios[key]) {
    for (const finding of runValidator(key, context, data)) emitted.add(finding.check);
  }
  return emitted;
};

/** Check the error level, outcome, check ID and transaction named in the finding. */
export const expectFindingShape = (
  finding: Finding,
  check: string,
  subject: { object_type: string; id: string },
) => {
  expect(finding.check).toBe(check);
  expect(finding.severity).toBe("error");
  expect(finding.outcome).toBe("failed");
  expect(finding.subject).toEqual(subject);
};
