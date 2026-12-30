import type { OCFVestingAcceleration, OCFVestingEvent, OCFVestingStart } from "@opencaptablecoalition/ocf-types";
import { describe, expect, it } from "vitest";
import { implementedCheckIds, validatePackage } from "./helpers";

// A vesting transaction names a security, and a start or event also names a condition in that
// security's vesting terms. These packages check that both exist (#252).

const VALID = "The validation of the OCF package for Test Co is complete and the package appears valid.";

const terms = {
  id: "four-year-with-milestone", object_type: "VESTING_TERMS", name: "Four years with a milestone", allocation_type: "CUMULATIVE_ROUNDING",
  description: "10% vests at the Series A closing. The rest vests one year after the vesting start date.",
  vesting_conditions: [
    { id: "vesting-start", quantity: "0", trigger: { type: "VESTING_START_DATE" }, next_condition_ids: ["series-a-closing", "cliff"] },
    { id: "series-a-closing", portion: { numerator: "1", denominator: "10" }, trigger: { type: "VESTING_EVENT" }, next_condition_ids: [] },
    {
      id: "cliff", portion: { numerator: "9", denominator: "10" },
      trigger: { type: "VESTING_SCHEDULE_RELATIVE", period: { length: 12, type: "MONTHS", occurrences: 1, day_of_month: "VESTING_START_DAY_OR_LAST_DAY_OF_MONTH" }, relative_to_condition_id: "vesting-start" },
      next_condition_ids: [],
    },
  ],
};

const stock = {
  id: "issue-stock", object_type: "TX_STOCK_ISSUANCE", security_id: "maya-stock", date: "2021-02-01",
  stakeholder_id: "maya", stock_class_id: "common", quantity: "100", stock_legend_ids: [], vesting_terms_id: terms.id,
};
const warrant = { id: "issue-warrant", object_type: "TX_WARRANT_ISSUANCE", security_id: "maya-warrant", date: "2021-02-01", stakeholder_id: "maya", vesting_terms_id: terms.id };
const grant = { id: "issue-grant", object_type: "TX_EQUITY_COMPENSATION_ISSUANCE", security_id: "maya-grant", date: "2021-02-01", stakeholder_id: "maya", quantity: "100", vesting_terms_id: terms.id };
const convertible = { id: "issue-safe", object_type: "TX_CONVERTIBLE_ISSUANCE", security_id: "maya-safe", date: "2021-02-01", stakeholder_id: "maya" };

const start = { id: "start", object_type: "TX_VESTING_START", security_id: stock.security_id, date: "2021-02-01", vesting_condition_id: "vesting-start" } satisfies OCFVestingStart;
const event = { id: "event", object_type: "TX_VESTING_EVENT", security_id: stock.security_id, date: "2021-11-15", vesting_condition_id: "series-a-closing" } satisfies OCFVestingEvent;
const acceleration = { id: "accelerate", object_type: "TX_VESTING_ACCELERATION", security_id: stock.security_id, date: "2022-07-20", quantity: "10", reason_text: "Approved by the Board" } satisfies OCFVestingAcceleration;

const validate = (transactions: Record<string, unknown>[], vestingTerms: { id: string }[] = [terms]) =>
  validatePackage(transactions, [{ id: "maya" }], [{ id: "common" }], [], { vestingTerms });

const summary = (context: ReturnType<typeof validate>) => context.findings.map(({ subject, check, outcome, message }) => [subject.id, check, outcome, message]);

describe("vesting transactions that name an issued security and its conditions", () => {
  it.each([stock, warrant, grant, { ...grant, object_type: "TX_PLAN_SECURITY_ISSUANCE" }])("pass on a $object_type", (issuance) => {
    const context = validate([issuance, ...[start, event, acceleration].map((tx) => ({ ...tx, security_id: issuance.security_id }))]);
    expect(context.findings).toEqual([]);
    expect(context.result).toBe(VALID);
  });

  it("pass on the day the security is issued, whatever the order of the file", () => {
    expect(validate([{ ...event, date: stock.date }, start, stock]).findings).toEqual([]);
  });

  it("allow an acceleration on a security that has no vesting terms", () => {
    // The condition check does not apply, and nothing calculates vested shares yet.
    expect(validate([{ ...stock, vesting_terms_id: undefined }, acceleration]).findings).toEqual([]);
  });
});

describe("vesting-security-issued", () => {
  it.each([start, event, acceleration])("reports a $object_type on a security the package never issues", (tx) => {
    const context = validate([stock, { ...tx, security_id: "missing" }]);
    expect(summary(context)).toEqual([
      [tx.id, "vesting-security-issued", "failed", "No stock, warrant or equity compensation issuance with security_id missing appears in the package."],
    ]);
    expect(context.nodes.security.has("missing")).toBe(false);
  });

  it("reports a vesting event dated before the issuance, and still applies the issuance", () => {
    const context = validate([stock, { ...event, date: "2020-02-01" }]);
    expect(summary(context)).toEqual([
      ["event", "vesting-security-issued", "failed", "The security maya-stock is issued on 2021-02-01, after this transaction (2020-02-01)."],
    ]);
    expect(context.snapshots.at(-1)?.stockIssuances).toMatchObject([{ quantity: "100" }]);
    expect(context.snapshots.at(-1)?.stockIssuances[0]).not.toHaveProperty("defects");
  });

  it("reports vesting on a convertible, which OCF gives no vesting terms", () => {
    const context = validate([convertible, { ...start, security_id: convertible.security_id }]);
    expect(summary(context)).toEqual([
      ["start", "vesting-security-issued", "failed", "The security maya-safe was issued by TX_CONVERTIBLE_ISSUANCE issue-safe, which has no vesting terms in OCF."],
    ]);
  });

  it("reports vesting on a convertible transferred that day", () => {
    const transfer = { id: "transfer", object_type: "TX_CONVERTIBLE_TRANSFER", security_id: convertible.security_id, date: "2021-11-15" };
    const context = validate([convertible, transfer, { ...event, security_id: convertible.security_id }]);
    expect(summary(context).filter(([id]) => id === "event").map(([, check, outcome]) => [check, outcome])).toEqual([["vesting-security-issued", "failed"]]);
  });

  it("leaves vesting after a removal to no-earlier-removal", () => {
    const cancellation = { id: "cancel", object_type: "TX_WARRANT_CANCELLATION", security_id: warrant.security_id, date: "2021-06-01" };
    const context = validate([warrant, cancellation, { ...event, security_id: warrant.security_id, vesting_condition_id: "other-terms" }]);
    expect(summary(context).map(([id, check]) => [id, check])).toEqual([["event", "no-earlier-removal"]]);
  });
});

describe("vesting-condition-named", () => {
  const messageFor = (tx: Record<string, unknown>, issuance: Record<string, unknown> = stock, vestingTerms?: { id: string }[]) =>
    summary(validate([issuance, tx], vestingTerms));

  it("reports a condition the vesting terms do not have", () => {
    expect(messageFor({ ...event, vesting_condition_id: "series-b-closing" })).toEqual([
      ["event", "vesting-condition-named", "failed", "Vesting terms four-year-with-milestone of security maya-stock have no condition series-b-closing."],
    ]);
  });

  it.each([
    { tx: { ...start, vesting_condition_id: "series-a-closing" }, has: "VESTING_EVENT", expected: "VESTING_START_DATE" },
    { tx: { ...event, vesting_condition_id: "vesting-start" }, has: "VESTING_START_DATE", expected: "VESTING_EVENT" },
    { tx: { ...event, vesting_condition_id: "cliff" }, has: "VESTING_SCHEDULE_RELATIVE", expected: "VESTING_EVENT" },
  ])("reports a $tx.object_type that names a $has condition", ({ tx, has, expected }) => {
    expect(messageFor(tx)).toEqual([
      [tx.id, "vesting-condition-named", "failed", `Condition ${tx.vesting_condition_id} of vesting terms four-year-with-milestone has trigger type ${has}, expected ${expected}.`],
    ]);
  });

  it("reports a start on a security with no vesting terms", () => {
    expect(messageFor(start, { ...stock, vesting_terms_id: undefined })).toEqual([
      ["start", "vesting-condition-named", "failed", "The security maya-stock has no vesting_terms_id, so vesting condition vesting-start can't be one of its conditions."],
    ]);
  });

  it("reports vesting terms missing from the package", () => {
    expect(messageFor(start, stock, [{ ...terms, id: "other" }])).toEqual([
      ["start", "vesting-condition-named", "failed", "The package has no vesting terms four-year-with-milestone, which security maya-stock names, so vesting condition vesting-start can't be found."],
    ]);
  });

  it("reports a start or event that names no condition", () => {
    const { vesting_condition_id: _start, ...bareStart } = start;
    const { vesting_condition_id: _event, ...bareEvent } = event;
    expect(summary(validate([stock, bareStart, bareEvent])).filter(([, , outcome]) => outcome === "failed")).toEqual([
      ["start", "vesting-condition-named", "failed", "The transaction has no vesting_condition_id."],
      ["event", "vesting-condition-named", "failed", "The transaction has no vesting_condition_id."],
    ]);
  });

  it("reports a start that names an event_id instead of a condition", () => {
    const { vesting_condition_id: _, ...rest } = start;
    expect(messageFor({ ...rest, event_id: "ipo" })).toEqual([
      ["start", "vesting-condition-named", "failed", "The transaction has no vesting_condition_id."],
    ]);
  });

  it.each([[null], ["not a list"], [[null, {}, { id: "vesting-start" }]]])("reads malformed conditions (%j) without throwing", (vesting_conditions) => {
    const findings = messageFor(start, stock, [{ ...terms, vesting_conditions } as unknown as { id: string }]);
    expect(findings).toHaveLength(1);
    expect(findings[0].slice(0, 3)).toEqual(["start", "vesting-condition-named", "failed"]);
    expect(findings[0][3]).not.toContain("threw");
  });

  it("leaves a version 2 event, which names an event in a vesting template, unchecked", () => {
    const { vesting_condition_id: _, ...rest } = event;
    const v2Grant = { ...grant, vesting_terms_id: undefined, vesting_template_id: "template", vesting_start_date: "2021-02-01" };
    const v2Terms = { id: "template", object_type: "VESTING_TERMS", statements: [{ order: 1, event_condition: { event_id: "ipo" }, percentage: "1" }] };
    expect(messageFor({ ...rest, security_id: grant.security_id, event_id: "ipo" }, v2Grant, [v2Terms])).toEqual([]);
  });
});

describe("vesting checks and other failures", () => {
  it("point to the failed issuance of the security they name", () => {
    const context = validate([{ ...stock, stakeholder_id: "nobody" }, start, acceleration]);
    const vesting = context.findings.filter((finding) => finding.subject.id !== stock.id);
    expect(vesting.map((finding) => [finding.subject.id, finding.check])).toEqual([
      ["start", "no-earlier-removal"], ["start", "vesting-security-issued"], ["start", "vesting-condition-named"],
      ["accelerate", "no-earlier-removal"], ["accelerate", "vesting-security-issued"],
    ]);
    for (const finding of vesting) expect(finding).toMatchObject({ outcome: "blocked", roots: [{ object_type: "TX_STOCK_ISSUANCE", id: stock.id }] });
  });

  it("report each bad reference and leave an unrelated security alone", () => {
    const wrong = { ...event, vesting_condition_id: "series-b-closing" };
    const context = validate([
      stock, warrant, start,
      wrong, { ...wrong, id: "event-again", date: "2021-12-15" },
      { ...event, id: "warrant-event", security_id: warrant.security_id },
    ]);
    expect(context.findings.filter((finding) => finding.outcome === "failed").map((finding) => finding.subject.id)).toEqual(["event", "event-again"]);
    expect(context.findings.filter((finding) => finding.subject.id === "warrant-event")).toEqual([]);
    expect(context.snapshots.at(-1)?.stockIssuances).toMatchObject([{ defects: { lifecycle: [{ id: "event" }, { id: "event-again" }] } }]);
    expect(context.snapshots.at(-1)?.warrants[0]).not.toHaveProperty("defects");
  });

  it("find every problem in the package from issue #252", () => {
    const plain = { ...stock, vesting_terms_id: undefined };
    const context = validate([
      plain,
      { ...event, date: "2020-02-01" },
      { ...acceleration, quantity: "5000" },
      { ...start, date: "2022-08-01", vesting_condition_id: "nothing" },
    ]);
    // The event precedes the issuance and the start names a condition of a security that has none.
    // Comparing the acceleration with the shares issued needs a vested-share calculation (#165).
    expect(context.findings.map((finding) => [finding.subject.id, finding.check])).toEqual([
      ["event", "vesting-security-issued"], ["start", "vesting-condition-named"],
    ]);
  });
});

it.each([
  ["TX_VESTING_START", ["no-earlier-removal", "vesting-security-issued", "vesting-condition-named"]],
  ["TX_VESTING_EVENT", ["no-earlier-removal", "vesting-security-issued", "vesting-condition-named"]],
  ["TX_VESTING_ACCELERATION", ["no-earlier-removal", "vesting-security-issued"]],
])("%s declares its checks", (type, checks) => {
  expect(implementedCheckIds(type)).toEqual(checks);
});
