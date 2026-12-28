// Reads a test plan as Playwright's planner agent saves it (its tool
// planner_save_plan writes a fixed layout), and names the files of an area.
//
//   # <name>
//   ## Application Overview
//   <text>
//   ## Test Scenarios
//   ### 1. <group>
//   **Seed:** `e2e/seed.spec.ts`
//   #### 1.1. <scenario>
//   **File:** `<where the planner would put the test>`
//   **Steps:**
//     1. <what to do>
//       - expect: <what should happen>
import { GENERATED_DIR, PLANS_DIR } from "./playwright.ts";

export interface PlanStep { perform: string; expect: string[] }

export interface PlanScenario {
  /** Its place in the plan, as "s1-2": second scenario of the first group. */
  id: string;
  group: string;
  name: string;
  /** The file the planner proposed; the console decides the real one (testFile). */
  proposedFile: string;
  steps: PlanStep[];
}

export interface Plan { name: string; overview: string; scenarios: PlanScenario[] }

export function parsePlan(markdown: string): Plan | null {
  const lines = markdown.replace(/\r/g, "").split("\n");
  const plan: Plan = { name: "", overview: "", scenarios: [] };
  let part: "" | "overview" | "scenarios" = "";
  let group = "";
  let groupNumber = 0;
  let scenario: PlanScenario | null = null;
  let step: PlanStep | null = null;
  const overview: string[] = [];
  for (const line of lines) {
    const title = /^# (.+)$/.exec(line);
    if (title && !plan.name) { plan.name = title[1].trim(); continue; }
    if (/^## Application Overview\s*$/.test(line)) { part = "overview"; continue; }
    if (/^## Test Scenarios\s*$/.test(line)) { part = "scenarios"; continue; }
    if (part === "overview") { overview.push(line); continue; }
    if (part !== "scenarios") continue;
    const groupHead = /^### (\d+)\.\s+(.+)$/.exec(line);
    if (groupHead) { groupNumber = Number(groupHead[1]); group = groupHead[2].trim(); scenario = null; step = null; continue; }
    const scenarioHead = /^#### (\d+)\.(\d+)\.?\s+(.+)$/.exec(line);
    if (scenarioHead) {
      scenario = { id: `s${scenarioHead[1] || groupNumber}-${scenarioHead[2]}`, group, name: scenarioHead[3].trim(), proposedFile: "", steps: [] };
      plan.scenarios.push(scenario);
      step = null;
      continue;
    }
    if (!scenario) continue;
    const file = /^\*\*File:\*\*\s*`([^`]+)`/.exec(line);
    if (file) { scenario.proposedFile = file[1]; continue; }
    const expectation = /^\s+-\s+expect:\s*(.+)$/.exec(line);
    if (expectation && step) { step.expect.push(expectation[1].trim()); continue; }
    const stepHead = /^\s+(\d+)\.\s+(.+)$/.exec(line);
    if (stepHead) {
      step = { perform: stepHead[2].trim() === "-" ? "" : stepHead[2].trim(), expect: [] };
      scenario.steps.push(step);
    }
  }
  plan.overview = overview.join("\n").trim();
  if (plan.scenarios.length === 0) return null;
  // Two scenarios with the same place (a plan numbered by hand) would be one tick box.
  const seen = new Set<string>();
  for (const [index, item] of plan.scenarios.entries()) {
    if (seen.has(item.id)) item.id = `s0-${index + 1}`;
    seen.add(item.id);
  }
  return plan;
}

/** A scenario in plain words, one line per step and per expectation. */
export function scenarioLines(scenario: PlanScenario): string[] {
  const lines: string[] = [];
  scenario.steps.forEach((step, index) => {
    if (step.perform) lines.push(`${index + 1}. ${step.perform}`);
    for (const expectation of step.expect) lines.push(`   Expects: ${expectation}`);
  });
  return lines;
}

/** The scenario as the generator agent is given it. */
export function scenarioText(scenario: PlanScenario): string {
  return scenario.steps.map((step, index) => [`${index + 1}. ${step.perform || "-"}`, ...step.expect.map((item) => `   - expect: ${item}`)].join("\n")).join("\n");
}

function slug(text: string, most: number): string {
  return text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, most).replace(/-+$/, "");
}

/** An area's name as it is used in file names: "Payments" is "payments". "" when nothing usable is left. */
export function areaName(text: string): string {
  const name = slug(text, 30);
  return /^[a-z][a-z0-9-]*$/.test(name) ? name : "";
}

export function planFile(area: string): string {
  return `${PLANS_DIR}/${area}.md`;
}

/** Where the planner is told to save: a draft, which becomes the plan once it is approved. */
export function draftFile(area: string): string {
  return `${PLANS_DIR}/${area}.draft.md`;
}

/** The file of a generated test: one test per file, in the folder of its area. */
export function testFile(area: string, scenario: PlanScenario, taken: ReadonlySet<string> = new Set()): string {
  const base = slug(scenario.name, 60) || scenario.id;
  let file = `${GENERATED_DIR}/${area}/${base}.spec.ts`;
  for (let number = 2; taken.has(file); number += 1) file = `${GENERATED_DIR}/${area}/${base}-${number}.spec.ts`;
  return file;
}
