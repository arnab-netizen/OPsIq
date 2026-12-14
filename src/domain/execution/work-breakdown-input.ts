import { z } from "zod";

/** One package of a supervisor/owner work breakdown (shared by /api/owner/process-execution/delegate and /api/supervisor/work-breakdown). */
export const workPackageInputSchema = z.object({
  key: z.string().trim().min(1).max(40),
  title: z.string().trim().min(1).max(200).optional(),
  assignedUserId: z.string().uuid(),
  locationId: z.string().uuid().optional(),
  taskType: z.string().trim().min(1).max(80).optional(),
  amountCents: z.number().int().min(0).max(1_000_000_000_00).optional(),
  dependsOn: z.array(z.string().trim().min(1).max(40)).max(19).optional(),
  requiredFields: z.array(z.string().trim().min(1).max(60)).max(10).optional(),
  evidenceFor: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
});

export const workBreakdownInputSchema = z.object({
  taskKey: z.string().trim().min(1).max(300),
  packages: z.array(workPackageInputSchema).min(2).max(20),
});
