import assert from "node:assert";
import { validatePlanText, hashPlan } from "./plan-io.mjs";

const week = (wk, days) =>
  `{ wk:"${wk}", label:"L", mon:"2026-07-06", sun:"2026-07-12", phase:"Build", km:32, long:"17 km", focus:"f", days:${days} }`;
const sevenDays = `[
  { day:"Mon", date:"2026-07-06", kind:"cross", title:"Spin", load:"Easy", km:0 },
  { day:"Tue", date:"2026-07-07", kind:"strength", title:"S", load:"Moderate", km:0 },
  { day:"Wed", date:"2026-07-08", kind:"run", title:"Easy", load:"Easy", km:5 },
  { day:"Thu", date:"2026-07-09", kind:"strength", title:"S", load:"Moderate", km:0 },
  { day:"Fri", date:"2026-07-10", kind:"run", title:"Threshold", load:"Hard", km:8 },
  { day:"Sat", date:"2026-07-11", kind:"strength", title:"S", load:"Easy", km:0 },
  { day:"Sun", date:"2026-07-12", kind:"run", title:"Long", load:"Moderate", km:18 }
]`;

// valid — one summary-only week + one detailed week
let r = await validatePlanText(`export const planData = { block: [ ${week("Wk 1", "null")}, ${week("Wk 2", sevenDays)} ] };`);
assert.ok(r.ok, "valid plan accepted: " + r.error);
assert.strictEqual(r.weeks, 2, "reports the week count");

// minimal valid — a single summary-only week
r = await validatePlanText(`export const planData = { block: [ ${week("Wk 1", "null")} ] };`);
assert.ok(r.ok, "minimal plan accepted: " + r.error);

// missing block
r = await validatePlanText(`export const planData = { race: {} };`);
assert.ok(!r.ok && /block/.test(r.error), "missing block rejected");

// block not an array
r = await validatePlanText(`export const planData = { block: {} };`);
assert.ok(!r.ok, "non-array block rejected");

// week missing a required field (focus)
r = await validatePlanText(
  `export const planData = { block: [ { wk:"Wk 1", label:"L", mon:"2026-07-06", sun:"2026-07-12", phase:"Build", km:32, long:"17 km" } ] };`
);
assert.ok(!r.ok && /focus/.test(r.error), "week missing focus rejected");

// days present but not 7 entries
r = await validatePlanText(`export const planData = { block: [ ${week("Wk 1", '[{ day:"Mon" }]')} ] };`);
assert.ok(!r.ok && /7/.test(r.error), "days length != 7 rejected");

// day missing a required field (load)
const badDay = sevenDays.replace('kind:"run", title:"Easy", load:"Easy", km:5', 'kind:"run", title:"Easy", km:5');
r = await validatePlanText(`export const planData = { block: [ ${week("Wk 1", badDay)} ] };`);
assert.ok(!r.ok && /load/.test(r.error), "day missing load rejected");

// syntax error
r = await validatePlanText(`export const planData = {{{`);
assert.ok(!r.ok, "syntax error rejected");

// a default-only export is rejected — the dashboard imports the NAMED planData
r = await validatePlanText(`export default { block: [ ${week("Wk 1", "null")} ] };`);
assert.ok(!r.ok && /named/.test(r.error), "default-only export rejected");

// the validator child does NOT inherit the parent env (secrets can't leak to pushed code)
process.env.PLAN_TEST_CANARY = "leaked";
r = await validatePlanText(
  `if (process.env.PLAN_TEST_CANARY) throw new Error("env leaked"); export const planData = { block: [ ${week("Wk 1", "null")} ] };`
);
delete process.env.PLAN_TEST_CANARY;
assert.ok(r.ok, "validator env is stripped (canary not visible to pushed code): " + r.error);

// a plan that never finishes loading is rejected, not left hanging the caller:
//  (a) an unsettled top-level await — node exits on its own
r = await validatePlanText(`export const planData = { block: [ ${week("Wk 1", "null")} ] }; await new Promise(() => {});`);
assert.ok(!r.ok, "unsettled-await plan rejected");
//  (b) a busy loop node can't detect — our timeout kills it (short timeout so the test is fast)
process.env.SPLITS_PLAN_VALIDATE_MS = "800";
r = await validatePlanText(`export const planData = { block: [ ${week("Wk 1", "null")} ] }; while (true) {}`);
delete process.env.SPLITS_PLAN_VALIDATE_MS;
assert.ok(!r.ok && /timed out/.test(r.error), "busy-loop plan times out: " + r.error);

// race.courseId (add-course-lens) — optional, but malformed is rejected BEFORE a
// write, so a coaching edit can never publish a plan the course engine can't read.
const withRace = (race) =>
  `export const planData = { race: ${race}, block: [ ${week("Wk 1", "null")} ] };`;

r = await validatePlanText(withRace(`{ name:"R", date:"2026-08-09" }`));
assert.ok(r.ok, "race without courseId stays valid: " + r.error);

r = await validatePlanText(withRace(`{ name:"R", date:"2026-08-09", courseId: 493447940 }`));
assert.ok(r.ok, "valid courseId accepted: " + r.error);

r = await validatePlanText(withRace(`{ name:"R", date:"2026-08-09", courseId: null }`));
assert.ok(r.ok, "explicit null courseId is 'absent', not malformed: " + r.error);

for (const [label, val] of [["string", '"493447940"'], ["zero", "0"],
                            ["float", "1.5"], ["negative", "-3"],
                            ["boolean", "true"]]) {
  r = await validatePlanText(withRace(`{ name:"R", date:"2026-08-09", courseId: ${val} }`));
  assert.ok(!r.ok && /courseId/.test(r.error), `${label} courseId rejected`);
}

// a plan with no race at all must not trip the courseId check
r = await validatePlanText(`export const planData = { block: [ ${week("Wk 1", "null")} ] };`);
assert.ok(r.ok, "plan without a race object stays valid: " + r.error);

// season-cockpit D9: no race is an open season, a normal state, and only then may the
// block be empty. A race always has weeks leading to it.
r = await validatePlanText(`export const planData = { race: null, block: [] };`);
assert.ok(r.ok, "open season (race null, empty block) accepted: " + r.error);
assert.strictEqual(r.weeks, 0, "an empty block reports zero weeks");

r = await validatePlanText(`export const planData = { block: [] };`);
assert.ok(r.ok, "open season (no race key, empty block) accepted: " + r.error);

r = await validatePlanText(`export const planData = { race: null, block: [ ${week("Wk 1", "null")} ] };`);
assert.ok(r.ok, "open weeks without a race accepted: " + r.error);

r = await validatePlanText(`export const planData = { race: { name:"R", date:"2026-08-09" }, block: [] };`);
assert.ok(!r.ok && /block/.test(r.error), "a race with an empty block rejected");

r = await validatePlanText(`export const planData = { race: null };`);
assert.ok(!r.ok && /block/.test(r.error), "no race still needs a block array");

// coach.athleteNote (D5): the athlete's own words, optional, at most 320 characters
const withCoach = (coach) =>
  `export const planData = { coach: ${coach}, block: [ ${week("Wk 1", "null")} ] };`;

r = await validatePlanText(withCoach(`{ athleteNote: "Easy week. Run by feel." }`));
assert.ok(r.ok, "short athleteNote accepted: " + r.error);

r = await validatePlanText(withCoach(`{ athleteNote: "${"x".repeat(320)}" }`));
assert.ok(r.ok, "athleteNote of exactly 320 characters accepted: " + r.error);

r = await validatePlanText(withCoach(`{ athleteNote: "${"ä".repeat(320)}" }`));
assert.ok(r.ok, "the cap counts characters, not bytes: " + r.error);

r = await validatePlanText(withCoach(`{ athleteNote: "${"x".repeat(321)}" }`));
assert.ok(!r.ok && /athleteNote/.test(r.error), "athleteNote over 320 characters rejected");

r = await validatePlanText(withCoach(`{ athleteNote: 42 }`));
assert.ok(!r.ok && /athleteNote/.test(r.error), "non-string athleteNote rejected");

r = await validatePlanText(withCoach(`{ athleteNote: null }`));
assert.ok(r.ok, "explicit null athleteNote is 'absent': " + r.error);

// coach.log[].line (D5): one line per plan change, optional, at most 100 characters
r = await validatePlanText(withCoach(`{ log: [
  { date:"2026-12-02", text:"Long reasoning for the coach.", line:"Moved the long run to Saturday." },
  { date:"2026-11-25", text:"An older entry without a line." } ] }`));
assert.ok(r.ok, "log entries with and without a line accepted: " + r.error);

r = await validatePlanText(withCoach(`{ log: [ { date:"2026-12-02", text:"t", line:"${"x".repeat(100)}" } ] }`));
assert.ok(r.ok, "a line of exactly 100 characters accepted: " + r.error);

r = await validatePlanText(withCoach(`{ log: [ { date:"2026-12-02", text:"t" },
  { date:"2026-11-25", text:"t", line:"${"x".repeat(101)}" } ] }`));
assert.ok(!r.ok && /log\[1\]\.line/.test(r.error), "a line over 100 characters rejected, naming its entry: " + r.error);

r = await validatePlanText(withCoach(`{ log: [ { date:"2026-12-02", text:"t", line:["a"] } ] }`));
assert.ok(!r.ok && /line/.test(r.error), "non-string line rejected");

// dataExclusions (D6): the coach's list of activities records must not count
const withExclusions = (list) =>
  `export const planData = { dataExclusions: ${list}, block: [ ${week("Wk 1", "null")} ] };`;

r = await validatePlanText(withExclusions(`[ { activityId: 20718839210, reason: "Health Connect artefact" } ]`));
assert.ok(r.ok, "a well-formed exclusion accepted: " + r.error);

r = await validatePlanText(withExclusions(`[]`));
assert.ok(r.ok, "an empty exclusion list accepted: " + r.error);

r = await validatePlanText(withExclusions(`{ activityId: 1, reason: "r" }`));
assert.ok(!r.ok && /dataExclusions/.test(r.error), "a non-array dataExclusions rejected");

for (const [label, entry] of [
  ["string id", `{ activityId: "20718839210", reason: "r" }`],
  ["float id", `{ activityId: 1.5, reason: "r" }`],
  ["zero id", `{ activityId: 0, reason: "r" }`],
  ["missing id", `{ reason: "r" }`],
  ["non-object entry", `20718839210`],
]) {
  r = await validatePlanText(withExclusions(`[ ${entry} ]`));
  assert.ok(!r.ok && /dataExclusions\[0\]\.activityId/.test(r.error), `${label} rejected: ${r.error}`);
}

for (const [label, entry] of [
  ["missing reason", `{ activityId: 1 }`],
  ["empty reason", `{ activityId: 1, reason: "" }`],
  ["blank reason", `{ activityId: 1, reason: "   " }`],
  ["non-string reason", `{ activityId: 1, reason: 7 }`],
]) {
  r = await validatePlanText(withExclusions(`[ ${entry} ]`));
  assert.ok(!r.ok && /dataExclusions\[0\]\.reason/.test(r.error), `${label} rejected: ${r.error}`);
}

// hashPlan: stable and content-sensitive
assert.strictEqual(hashPlan("abc"), hashPlan("abc"), "hash is stable");
assert.notStrictEqual(hashPlan("abc"), hashPlan("abd"), "hash differs on content change");

console.log("ALL PASS");
