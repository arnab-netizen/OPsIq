/**
 * Content for the public, no-registration product walkthrough (/demo).
 *
 * Every screen shown here is an unaltered capture of the shipped owner workspace running against a disposable
 * database holding one invented business ("Sunrise Laundry (example business)"). A step that could not be
 * captured genuinely carries no image and says so; nothing is mocked up. Availability is never stated here
 * separately: each step names the capabilities it demonstrates and its status is read from the single definition shared
 * with the homepage capability map (src/domain/website/capability-availability.ts).
 */
import { CAPABILITY_STATUS_LABEL, getCapability, type CapabilityId, type CapabilityStatus } from "@/domain/website/capability-availability";

export interface DemoStep {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly question: string;
  /** The capabilities this step demonstrates. Their status and label come from the shared availability definition. */
  readonly capabilities: readonly CapabilityId[];
  /** How much of the step the walkthrough itself shows. "partial": part was not shown or was set through an internal endpoint. */
  readonly demonstration: "shown" | "partial";
  /** Required when `demonstration` is "partial": what the walkthrough does not show. */
  readonly partialNote?: string;
  readonly statusNote: string;
  readonly caption: string;
  /** Real screens (paths under /public), each with its own caption. Absent when the step is not demonstrated. */
  readonly images?: readonly DemoImage[];
}

export interface DemoImage {
  readonly src: string;
  readonly width: number;
  readonly height: number;
  readonly alt: string;
  /** Specific to this screen; shown under it. */
  readonly caption?: string;
}

export const DEMO_BUSINESS_LABEL = "Sunrise Laundry (example business)";

export interface DemoCapabilityStatus {
  readonly id: CapabilityId;
  readonly title: string;
  readonly status: CapabilityStatus;
  readonly label: string;
}

/** The status of every capability a step demonstrates, read from the shared definition (never stored on the step). */
export function demoStepCapabilityStatuses(step: DemoStep): readonly DemoCapabilityStatus[] {
  return step.capabilities.map((id) => {
    const c = getCapability(id);
    return { id, title: c.title, status: c.status, label: CAPABILITY_STATUS_LABEL[c.status] };
  });
}

export const DEMO_STEPS: readonly DemoStep[] = [
  {
    id: "business-information",
    number: 1,
    title: "Business information",
    question: "What does OpsIQ need to know?",
    capabilities: ["business-diagnosis"],
    demonstration: "shown",
    statusNote: "You enter a few numbers and say how reliable they are. Estimates are accepted.",
    caption: "Revenue, costs and cash for the example laundry, entered as a good estimate for last month.",
    images: [{ src: "/marketing/demo/demo-1-business-info.webp", width: 1280, height: 820, alt: "OpsIQ first-read form with example revenue, costs and cash for a fictional laundry, and a reliability choice." }],
  },
  {
    id: "diagnosis",
    number: 2,
    title: "Diagnosis",
    question: "What does the data say?",
    capabilities: ["business-diagnosis"],
    demonstration: "shown",
    statusNote: "OpsIQ states what it can and cannot conclude. It does not guess missing figures.",
    caption: "With these numbers OpsIQ does not invent a money problem. It reports profit and margin, shows low data confidence and asks for the inputs it is missing.",
    images: [{ src: "/marketing/demo/demo-2-diagnosis.webp", width: 1280, height: 820, alt: "OpsIQ first read showing the example laundry's profit, margin, low data confidence and a recommended data-completeness action." }],
  },
  {
    id: "evidence",
    number: 3,
    title: "Evidence",
    question: "Why should I believe it?",
    capabilities: ["evidence-and-trust"],
    demonstration: "shown",
    statusNote: "Each finding lists the data used, the calculation, confidence, risk if ignored and how to verify it.",
    caption: "Evidence & Trust for the same example: source data, calculation, confidence and the missing inputs are explicit, and nothing is filled in by assumption.",
    images: [{ src: "/marketing/demo/demo-3-evidence.webp", width: 1280, height: 760, alt: "OpsIQ Evidence and Trust page listing why a finding matters, the source data used, the calculation and a verification method." }],
  },
  {
    id: "prioritized-decision",
    number: 4,
    title: "Prioritized decision",
    question: "What comes first?",
    capabilities: ["decision-priority"],
    demonstration: "shown",
    statusNote: "One main target at a time, with the reason it outranks the others.",
    caption: "The main business target, why it comes first compared with the other finding, and the caution that the evidence is incomplete.",
    images: [{ src: "/marketing/demo/demo-4-priority.webp", width: 1280, height: 760, alt: "OpsIQ Owner Home showing one main business target, why it comes first and a confidence label." }],
  },
  {
    id: "governed-execution",
    number: 5,
    title: "Governed execution",
    question: "Who does it, by when, with what proof?",
    capabilities: ["work-execution-and-proof"],
    demonstration: "partial",
    partialNote: "Two status steps between submitting proof and approval have no button in this beta screen, so they were set through the product's own status endpoint for the walkthrough.",
    statusNote: "A task carries an owner role, a deadline and the proof it needs. Proof is submitted by one person and reviewed by a different one; the server refuses a self-review. The recommended action can also be assigned, started and completed from the Money screen.",
    caption: "A fictional task created by the owner, proof submitted by a second signed-in identity (a manager), the proof accepted by the owner, and the task approved.",
    images: [
      { src: "/marketing/demo/demo-5a-proof-submitted.webp", width: 1280, height: 760, alt: "OpsIQ task page: a short-note proof has been submitted by the manager and is waiting for review.", caption: "The manager submits a short note as proof." },
      { src: "/marketing/demo/demo-5b-proof-accepted.webp", width: 1280, height: 760, alt: "OpsIQ task page: proof review outcome Accepted, reviewed by the owner after submission by a different person.", caption: "A different person (the owner) reviews and accepts it. When the submitter tried to accept their own proof, the server refused." },
      { src: "/marketing/demo/demo-5c-task-approved.webp", width: 1280, height: 760, alt: "OpsIQ task page showing the task approved with its accepted proof.", caption: "The owner approves the task. In this beta screen the two steps between submitting proof and approval (proof submitted, pending review) have no button, so they were set through the product's own status endpoint." },
    ],
  },
  {
    id: "independent-verification",
    number: 6,
    title: "Independent verification",
    question: "Did it really happen?",
    capabilities: ["work-execution-and-proof"],
    demonstration: "shown",
    statusNote: "The owner completed the recommended action; a second identity then verified the result. Verification records the before and after values and says whether the metric improved.",
    caption: "Verified by a manager who did not complete the action.",
    images: [
      { src: "/marketing/demo/demo-6-verified.webp", width: 1280, height: 760, alt: "OpsIQ Money screen: the completed recommendation shows Verified, improved, data confidence 45 to 55, with the diagnosis history and new proposals below.", caption: "Data confidence rose from 45 to 55 after receivables and payables were entered, and the next proposals appear (the new main target is Convert receivables to cash). The first verification attempt in this example was entered with the wrong goal direction and is recorded as such in the history; the corrected one is shown." },
    ],
  },
  {
    id: "outcome-learning",
    number: 7,
    title: "Outcome learning",
    question: "What happened afterwards?",
    capabilities: ["outcome-record", "governed-automation-learning"],
    demonstration: "partial",
    partialNote: "The measurement window was still open, so no outcome is claimed and no learning candidate exists yet; the walkthrough shows that state, not a measured result.",
    statusNote: "Results tracks the decision, the commitment and later measurement. OpsIQ does not claim an outcome until a measurement window has passed, and learning candidates appear only after a verified outcome.",
    caption: "After the action was completed, Results says execution is Completed and that the observation window is still open, so the outcome is not yet measurable and the recommendation is not yet eligible to learn from.",
    images: [
      { src: "/marketing/demo/demo-7a-results.webp", width: 1280, height: 1180, alt: "OpsIQ Results screen: execution Completed, measurement window open, outcome not measurable yet, not eligible to learn from.", caption: "Execution Completed; the window ends a week later, so nothing is claimed yet." },
      { src: "/marketing/demo/demo-7b-learning.webp", width: 1280, height: 760, alt: "OpsIQ Learning Governance screen with no learning candidates yet.", caption: "Learning governance: no candidate exists yet, because none has a verified outcome." },
    ],
  },
];
