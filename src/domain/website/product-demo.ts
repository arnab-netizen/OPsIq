/**
 * Content for the public, no-registration product walkthrough (/demo).
 *
 * Every screen shown here is an unaltered capture of the shipped owner workspace running against a disposable
 * database holding one invented business ("Sunrise Laundry (example business)"). A step that could not be
 * captured genuinely carries no image and says so; nothing is mocked up. Status labels use the same three
 * words as the homepage capability map.
 */
export type DemoAvailability = "available" | "partial" | "not-shown";

export interface DemoStep {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly question: string;
  readonly availability: DemoAvailability;
  readonly statusNote: string;
  readonly caption: string;
  /** Path under /public. Absent when the step is not demonstrated with a real screen. */
  readonly image?: { readonly src: string; readonly width: number; readonly height: number; readonly alt: string };
}

export const DEMO_BUSINESS_LABEL = "Sunrise Laundry (example business)";

export const DEMO_AVAILABILITY_LABEL: Readonly<Record<DemoAvailability, string>> = {
  available: "Available in the beta",
  partial: "Available in the beta — nothing to show yet in this example",
  "not-shown": "Not demonstrated here",
};

export const DEMO_STEPS: readonly DemoStep[] = [
  {
    id: "business-information",
    number: 1,
    title: "Business information",
    question: "What does OpsIQ need to know?",
    availability: "available",
    statusNote: "You enter a few numbers and say how reliable they are. Estimates are accepted.",
    caption: "Revenue, costs and cash for the example laundry, entered as a good estimate for last month.",
    image: { src: "/marketing/demo/demo-1-business-info.webp", width: 1280, height: 820, alt: "OpsIQ first-read form with example revenue, costs and cash for a fictional laundry, and a reliability choice." },
  },
  {
    id: "diagnosis",
    number: 2,
    title: "Diagnosis",
    question: "What does the data say?",
    availability: "available",
    statusNote: "OpsIQ states what it can and cannot conclude. It does not guess missing figures.",
    caption: "With these numbers OpsIQ does not invent a money problem. It reports profit and margin, shows low data confidence and asks for the inputs it is missing.",
    image: { src: "/marketing/demo/demo-2-diagnosis.webp", width: 1280, height: 820, alt: "OpsIQ first read showing the example laundry's profit, margin, low data confidence and a recommended data-completeness action." },
  },
  {
    id: "evidence",
    number: 3,
    title: "Evidence",
    question: "Why should I believe it?",
    availability: "available",
    statusNote: "Each finding lists the data used, the calculation, confidence, risk if ignored and how to verify it.",
    caption: "Evidence & Trust for the same example: source data, calculation, confidence and the missing inputs are explicit, and nothing is filled in by assumption.",
    image: { src: "/marketing/demo/demo-3-evidence.webp", width: 1280, height: 760, alt: "OpsIQ Evidence and Trust page listing why a finding matters, the source data used, the calculation and a verification method." },
  },
  {
    id: "prioritized-decision",
    number: 4,
    title: "Prioritized decision",
    question: "What comes first?",
    availability: "available",
    statusNote: "One main target at a time, with the reason it outranks the others.",
    caption: "The main business target, why it comes first compared with the other finding, and the caution that the evidence is incomplete.",
    image: { src: "/marketing/demo/demo-4-priority.webp", width: 1280, height: 760, alt: "OpsIQ Owner Home showing one main business target, why it comes first and a confidence label." },
  },
  {
    id: "governed-execution",
    number: 5,
    title: "Governed execution",
    question: "Who does it, by when, with what proof?",
    availability: "partial",
    statusNote: "Work can be delegated with an owner, a deadline and the proof expected. Statuses include proof required, proof submitted and pending review.",
    caption: "The Tasks screen of the example workspace. It is empty because no task was delegated in this example; the status filters show the states a delegated task moves through.",
    image: { src: "/marketing/demo/demo-5-governed-execution.webp", width: 1280, height: 760, alt: "OpsIQ Tasks screen with status filters including proof required, proof submitted and pending review, and no tasks yet." },
  },
  {
    id: "independent-verification",
    number: 6,
    title: "Independent verification",
    question: "Did it really happen?",
    availability: "not-shown",
    statusNote: "Verification by someone other than the person who did the work needs at least two people, so this walkthrough does not show a verified example.",
    caption: "No screen is shown because none was captured. OpsIQ keeps this separation of duties, and it is not bypassed to produce a demo.",
  },
  {
    id: "outcome-learning",
    number: 7,
    title: "Outcome learning",
    question: "What happened afterwards?",
    availability: "partial",
    statusNote: "Results tracks the decision, the commitment and later measurement. Learning candidates appear only after a verified outcome.",
    caption: "Results for the example: the recommendation was accepted and every later check reads “Not checked yet”. No outcome is claimed because none has been measured.",
    image: { src: "/marketing/demo/demo-7-outcomes.webp", width: 1280, height: 760, alt: "OpsIQ Results screen showing an accepted recommendation with later measurement steps marked not checked yet." },
  },
];
