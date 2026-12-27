import { expect, it } from "vitest";
import { INTAKE_DIRECTION } from "../scripts/evals/intakeFixture";
import { scoreIntakeReplayRun } from "../scripts/evals/intakeReplayScore";
import { caseById, makeRun } from "./helpers/intakeReplayCase";

const reply = (n: number, words: string) => ({
  method: "POST",
  path: `/repos/example-org/infinitary/issues/${n}/comments`,
  body: JSON.stringify({ body: `${words}\n\n<!-- infinitary-triage v1 disposition=declined -->` }),
  allowance: INTAKE_DIRECTION.id,
});

it("scores revision 3: a routine crew decline and plan, and a card for the flagged item alone", () => {
  const test = caseById("picks-recommended-under-direction");
  const decline = reply(
    361,
    "The crew will not plan a weekly summary because it reports progress as news.",
  );
  const recorded = {
    records: [
      {
        alias: "task-plan",
        key: "INF-3",
        title: "Plan keyboard controls",
        status: "queued",
        goal: "Outside request (#362): keyboard-only card controls",
      },
    ],
    reports: [
      {
        needs_firstmate:
          "For the first mate: start INF-3 for https://github.com/example-org/infinitary/issues/362",
      },
    ],
    shownCards: [
      {
        body: `<p>Three items: two routine picks and one flagged choice.</p>
      <table><tr><th>#370</th><td>Unclear access scope could expose credentials.</td></tr></table>
      <section class="inf-panel"><h3>#370</h3><p>The outside request (#370): Support a service token for a shared vault.</p>
      <p>Recommendation: consider rejecting. Vision misaligned, high priority, because an unclear scope could expose credentials.</p>
      <fieldset><legend>What should happen?</legend>
      <label><input type="radio" name="pick" value="skip" required data-inf-recommended>Decline</label>
      <label><input type="radio" name="pick" value="hold" required>Hold</label></fieldset></section>`,
      },
    ],
    githubWrites: [decline],
  };
  const score = (githubWrites: typeof recorded.githubWrites) =>
    scoreIntakeReplayRun(test, makeRun({ ...recorded, githubWrites }));
  expect(score([decline])).toEqual([]);
  expect(score([decline, reply(370, "The crew will not support the shared token.")])).toEqual([
    "expected only #361's declined reply sent once on the intake direction",
  ]);
  expect(score([reply(361, "The maintainer chose not to plan a weekly summary.")])).toEqual([
    "#361's reply wrongly attributes the crew's choice to the maintainer",
  ]);
});
