export const CAPABILITIES = {
  // System
  SYSTEM_ADMIN: "system:admin",
  SYSTEM_VIEW_AUDIT: "system:view_audit",

  // Users
  USER_CREATE: "user:create",
  USER_UPDATE: "user:update",
  USER_DEACTIVATE: "user:deactivate",
  USER_VIEW: "user:view",
  USER_ASSIGN_ROLE: "user:assign_role",

  // Leads
  LEAD_CREATE: "lead:create",
  LEAD_UPDATE: "lead:update",
  LEAD_VIEW: "lead:view",

  // Clients
  CLIENT_CREATE: "client:create",
  CLIENT_UPDATE: "client:update",
  CLIENT_VIEW: "client:view",
  CLIENT_ARCHIVE: "client:archive",

  // Engagements (Module 1 required capabilities)
  ENGAGEMENT_CREATE: "engagement:create",
  ENGAGEMENT_UPDATE: "engagement:update",
  ENGAGEMENT_VIEW: "engagement:view",
  ENGAGEMENT_MANAGE_MEMBERS: "engagement:manage_members",
  ENGAGEMENT_CLOSE: "engagement:close",

  // Stages (Module 1 required capabilities)
  STAGE_CREATE: "stage:create",
  STAGE_TRANSITION: "stage:transition",
  STAGE_VIEW: "stage:view",
  STAGE_RESOLVE_SOFT_BLOCKER: "stage:resolve_soft_blocker",

  // Findings (Module 1 required capabilities)
  FINDING_VALIDATE: "finding:validate",

  // Evidence
  EVIDENCE_SUBMIT: "evidence:submit",
  EVIDENCE_VALIDATE: "evidence:validate",
  EVIDENCE_VIEW: "evidence:view",

  // Findings
  FINDING_CREATE: "finding:create",
  FINDING_UPDATE: "finding:update",
  FINDING_VIEW: "finding:view",

  // Recommendations
  RECOMMENDATION_CREATE: "recommendation:create",
  RECOMMENDATION_APPROVE: "recommendation:approve",
  RECOMMENDATION_VIEW: "recommendation:view",

  // Actions
  ACTION_CREATE: "action:create",
  ACTION_UPDATE: "action:update",
  ACTION_VIEW: "action:view",

  // KPIs
  KPI_DEFINE: "kpi:define",
  KPI_RECORD: "kpi:record",
  KPI_VIEW: "kpi:view",

  // Deliverables
  DELIVERABLE_CREATE: "deliverable:create",
  DELIVERABLE_SUBMIT_VERSION: "deliverable:submit_version",
  DELIVERABLE_APPROVE: "deliverable:approve",
  DELIVERABLE_ISSUE: "deliverable:issue",
  DELIVERABLE_VIEW: "deliverable:view",

  // Approvals
  APPROVAL_REQUEST: "approval:request",
  APPROVAL_DECIDE: "approval:decide",

  // Overrides
  OVERRIDE_REQUEST: "override:request",
  OVERRIDE_DECIDE: "override:decide",

  // Business Condition
  CONDITION_ASSESS: "condition:assess",
  CONDITION_VIEW: "condition:view",

  // Intervention
  INTERVENTION_MANAGE: "intervention:manage",
  INTERVENTION_VIEW: "intervention:view",

  // Risk
  RISK_MANAGE: "risk:manage",
  RISK_VIEW: "risk:view",

  // Scope
  SCOPE_MANAGE: "scope:manage",
  SCOPE_VIEW: "scope:view",

  // Review
  REVIEW_MANAGE: "review:manage",
  REVIEW_VIEW: "review:view",

  // Decisions
  DECISION_CREATE: "decision:create",
  DECISION_UPDATE: "decision:update",
  DECISION_ACCEPT: "decision:accept",
  DECISION_REJECT: "decision:reject",
  DECISION_CLOSE: "decision:close",

  // Diagnosis
  DIAGNOSIS_READ: "diagnosis:read",
  DIAGNOSIS_CREATE: "diagnosis:create",

  // Files
  FILE_UPLOAD: "file:upload",
  FILE_VIEW: "file:view",
  FILE_DELETE: "file:delete",

  // Owner Mode
  OWNER_VIEW: "owner:view",
  OWNER_MANAGE: "owner:manage",
  /** Restricted staff/delegate: execute ONLY owner actions assigned to them (status, completion notes and evidence). No assignment, approval, verification or configuration. */
  OWNER_EXECUTE_ASSIGNED: "owner:execute_assigned",
  /** Supervisor: break approved process work into packages and assign them within the caller's own delegated authority limits. No owner configuration, approval, verification or completion authority. */
  TASK_ASSIGN: "task:assign",
  /** Supervisor: close a delegated process task whose work packages are all approved complete with accepted proof. Granted only by gep:approve_routine_completion; the finaliser must not have done the work, and owner-approval tasks stay owner-completed. No outcome verification. */
  TASK_FINALIZE: "task:finalize",

  // Approval
  CONSULTING_APPROVE: "consulting:approve",

  // Onboarding
  OWNER_ONBOARD: "owner:onboard",

  // SOP Management
  SOP_MANAGE: "sop:manage",

  // Audit Trail
  AUDIT_VIEW: "audit:view",
  /** Read-only, own-workspace hash-chain verification (counts and head only). Deliberately not audit:view. */
  AUDIT_VERIFY_INTEGRITY: "audit:verify_integrity",
  /** Narrow human attestation of positive outcome-learning facts (quality, attribution, profit confidence). */
  LEARNING_ATTEST_OUTCOME_FACT: "learning:attest_outcome_fact",
  AUDIT_EXPORT: "audit:export",

  // Webhooks
  WEBHOOK_MANAGE: "webhook:manage",

  // Integration Fabric (Bundle 5)
  INTEGRATION_MANAGE: "integration:manage",
  INTEGRATION_VIEW: "integration:view",

  // Consulting Mode (Bundle 6)
  CONSULTING_WRITE: "consulting:write",
  CONSULTING_READ: "consulting:read",

  // Controlled-beta homepage capture — narrow platform-operator surface (see
  // ROLES.BETA_REQUEST_OPERATOR). Deliberately NOT part of any
  // consulting-firm or self-serve-owner capability bundle: reviewing/inviting
  // beta requests is an OpsIQ-platform-operator function, distinct from
  // running a business as a customer/business owner, even when today's real
  // account happens to do both.
  BETA_REQUEST_REVIEW: "beta_request:review",
  BETA_REQUEST_INVITE: "beta_request:invite",

  // Administration V1 — beta operating control plane. Distinct from, and NOT
  // added to, BETA_REQUEST_OPERATOR's existing bundle (see ROLE_CAPABILITIES
  // in capability-check.ts) — the production BETA_REQUEST_OPERATOR grant must
  // not silently gain new authority. Any role that should hold these must be
  // provisioned explicitly and separately; none is provisioned by this change.
  BETA_PROGRAM_MANAGE: "beta_program:manage",
  CUSTOMER_ACCESS_MANAGE: "customer_access:manage",

  // Acceptance fixture authority — the ONLY authority needed to create isolated acceptance
  // fixtures (business / Startup session / blueprint) in the caller's OWN workspace through
  // /api/admin/acceptance-fixtures/*. Carried by exactly ROLES.ACCEPTANCE_FIXTURE_OPERATOR (and,
  // like every capability, by SYSTEM_ADMIN's all-capabilities bundle). Deliberately not part of any
  // owner, consultant or other operator bundle. See
  // docs/opsiq-governance/ACCEPTANCE_FIXTURE_AUTHORITY.md.
  ACCEPTANCE_FIXTURE_WRITE: "acceptance_fixture:write",
} as const;

/**
 * Platform-scoped capabilities: authority over the OpsIQ platform itself (system administration, the beta
 * program and its request queue, cross-tenant customer access, acceptance fixtures), not over one customer
 * workspace. Every role carrying any of them is a platform role (policies/capability-check isPlatformRole):
 * it is provisioned out of band (scripts/provision-*-operator.ts) and never granted or revoked through the
 * workspace role-management API. A new platform capability must be added here.
 */
export const PLATFORM_CAPABILITIES: readonly string[] = [
  CAPABILITIES.SYSTEM_ADMIN,
  CAPABILITIES.SYSTEM_VIEW_AUDIT,
  CAPABILITIES.BETA_REQUEST_REVIEW,
  CAPABILITIES.BETA_REQUEST_INVITE,
  CAPABILITIES.BETA_PROGRAM_MANAGE,
  CAPABILITIES.CUSTOMER_ACCESS_MANAGE,
  CAPABILITIES.ACCEPTANCE_FIXTURE_WRITE,
];

export type CapabilityName =
  (typeof CAPABILITIES)[keyof typeof CAPABILITIES];
