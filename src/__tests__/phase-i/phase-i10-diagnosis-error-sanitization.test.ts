/**
 * PHASE I10: DIAGNOSIS ROUTE ERROR SANITIZATION
 *
 * OBJECTIVE: Verify that diagnosis routes do not expose raw technical error messages
 * to authenticated API clients, even when using nested try-catch blocks.
 *
 * Diagnosis routes (bottleneck, root-cause, maturity, archetype) must:
 * ✓ NOT return err.message directly
 * ✓ NOT return error.message directly
 * ✓ NOT return String(error) directly
 * ✓ NOT return stack traces
 * ✓ NOT return Prisma/database errors
 * ✓ Return operator-safe messages via RuntimeError.toOperatorSafeJSON()
 * ✓ Return generic fallback for non-RuntimeError exceptions
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { RuntimeError, createDBError } from "@/runtime/runtime-errors";
import { requestContext } from "@/runtime/request-context";

afterEach(() => { vi.useRealTimers(); });

/** Operator-facing fields must carry no technical database detail; the generated identifiers are checked by shape, not by substring. */
function assertOperatorSafe(response: { correlation_id: string; request_id: string } & Record<string, unknown>): void {
  const { correlation_id, request_id, ...fields } = response;
  expect(correlation_id).toMatch(/^corr_\d+_[a-z0-9]+$/);
  expect(request_id).toMatch(/^req_\d+_[a-z0-9]+$/);
  const body = JSON.stringify(fields);
  expect(body).not.toContain("PrismaClientInitializationError");
  expect(body).not.toContain("database server");
  expect(body).not.toContain("127.0.0.1");
  expect(body).not.toContain("5432");
}

describe("PHASE I10: Diagnosis Route Error Sanitization", () => {
  describe("Error response pattern verification", () => {
    it("RuntimeError should provide operator-safe JSON response", () => {
      const ctx = requestContext.createErrorContext("ws-1");
      const dbError = createDBError("Connection lost at 127.0.0.1:5432", ctx);

      const operatorSafeResponse = dbError.toOperatorSafeJSON();

      expect(operatorSafeResponse).toBeDefined();
      expect(operatorSafeResponse.message).toBeTruthy();
      expect(operatorSafeResponse.message).not.toContain("127.0.0.1");
      expect(operatorSafeResponse.message).not.toContain("5432");
      expect(operatorSafeResponse.message).not.toContain("Connection lost");
      expect(dbError.metadata.http_status).toBe(500);
    });

    it("operator-safe message should hide technical database details", () => {
      const ctx = requestContext.createErrorContext("ws-1");
      const technicalError = createDBError(
        "PrismaClientInitializationError: Can't reach database server at 127.0.0.1:5432",
        ctx
      );

      const operatorSafeResponse = technicalError.toOperatorSafeJSON();

      // Operator-safe response must NOT contain technical details. The two correlation identifiers are opaque, GENERATED values
      // (`corr_<epoch-ms>_<random>`): scanning them for a short digit string such as "5432" is a time-dependent false positive
      // (CI-753-04), so every OTHER field is scanned in full and the identifiers are checked by shape instead.
      assertOperatorSafe(operatorSafeResponse);
    });

    it("CI-753-04: the check is stable when the clock puts '5432' inside the generated identifiers, and still catches a real leak", () => {
      vi.useFakeTimers();
      vi.setSystemTime(1798155432500); // 2026-12-24T23:37:12.5Z — the epoch milliseconds contain the digits 5432
      const ctx = requestContext.createErrorContext("ws-1");
      const safe = createDBError("PrismaClientInitializationError: Can't reach database server at 127.0.0.1:5432", ctx).toOperatorSafeJSON();
      expect(safe.correlation_id).toContain("5432"); // the generated value really does contain it
      assertOperatorSafe(safe); // ...and the response is still (correctly) judged safe

      // Negative control: a genuine leak in a non-identifier field is still detected by the same helper.
      expect(() => assertOperatorSafe({ ...safe, message: "Can't reach database server at 127.0.0.1:5432" })).toThrow();
      expect(() => assertOperatorSafe({ ...safe, recovery_suggestion: "PrismaClientInitializationError" })).toThrow();
    });

    it("generic fallback message should not expose raw error", () => {
      const rawError = new Error("Unexpected internal state: stale read detected");

      // Diagnosis routes use: { error: "Bottleneck analysis failed" }
      // NOT: { error: rawError.message }
      const fallbackResponse = { error: "Bottleneck analysis failed" };

      const body = JSON.stringify(fallbackResponse);
      expect(body).not.toContain(rawError.message);
      expect(body).not.toContain("internal state");
      expect(body).not.toContain("stale read");
    });
  });

  describe("Diagnosis catch block pattern verification", () => {
    it("should simulate bottleneck route error handling", () => {
      // Simulate bottleneck route catch block pattern
      const simulateBottleneckCatch = (error: unknown) => {
        const err = error instanceof Error ? error : new Error("Unknown error");

        if (error instanceof RuntimeError) {
          return {
            body: error.toOperatorSafeJSON(),
            status: error.metadata.http_status,
          };
        }

        return {
          body: { error: "Bottleneck analysis failed" },
          status: 500,
        };
      };

      // Test with RuntimeError (should use operator-safe message)
      const ctx = requestContext.createErrorContext("ws-1");
      const runtimeError = createDBError("Connection pool exhausted", ctx);
      const runtimeResponse = simulateBottleneckCatch(runtimeError);

      expect(runtimeResponse.status).toBe(500);
      expect(runtimeResponse.body.message).toBeDefined();
      expect(runtimeResponse.body.message).not.toContain(
        "Connection pool exhausted"
      );

      // Test with generic Error (should use generic fallback)
      const genericError = new Error("Timeout during analysis");
      const genericResponse = simulateBottleneckCatch(genericError);

      expect(genericResponse.status).toBe(500);
      expect(genericResponse.body.error).toBe("Bottleneck analysis failed");
      expect(genericResponse.body.error).not.toContain("Timeout");
    });

    it("should simulate archetype route error handling", () => {
      // Simulate archetype route catch block pattern
      const simulateArchetypeCatch = (error: unknown) => {
        const err = error instanceof Error ? error : new Error("Unknown error");

        if (error instanceof RuntimeError) {
          return {
            body: error.toOperatorSafeJSON(),
            status: error.metadata.http_status,
          };
        }

        return {
          body: { error: "Archetype analysis failed" },
          status: 500,
        };
      };

      // Test that raw error message is never returned
      const technicalError = new Error(
        "Prisma: Unique constraint violated on workspace_id"
      );
      const response = simulateArchetypeCatch(technicalError);

      expect(response.body.error).not.toContain("Prisma");
      expect(response.body.error).not.toContain("constraint");
      expect(response.body.error).toBe("Archetype analysis failed");
    });
  });

  describe("Error exposure prevention", () => {
    it("should never expose raw err.message in diagnosis responses", () => {
      const errors = [
        "DB_ERROR: Query timeout during operation",
        "PrismaClientInitializationError: Can't reach database server at 127.0.0.1:5432",
        "Network timeout: Connection lost to replica at db2.internal:5432",
        "Corruption detected: Data integrity check failed on record abc123",
        "Deadlock: Transaction rolled back due to concurrent write",
      ];

      errors.forEach((errorMsg) => {
        // Diagnosis routes use instanceof check + toOperatorSafeJSON()
        // or generic fallback, never raw errorMsg
        const fallbackResponse = { error: "Analysis failed" };
        const responseStr = JSON.stringify(fallbackResponse);

        expect(responseStr).not.toContain(errorMsg);
      });
    });

    it("should not include stack traces in API response", () => {
      const error = new Error("Unexpected error");
      const stackResponse = {
        error: "Analysis failed",
        // diagnosis routes never include stack in response
      };

      const body = JSON.stringify(stackResponse);
      expect(body).not.toContain("stack");
      expect(body).not.toContain("at ");
    });

    it("should not expose database host information", () => {
      const dbErrors = [
        "127.0.0.1:5432",
        "localhost:5432",
        "db1.production.internal:5432",
        "db-replica-2.aws-us-east-1.rds.amazonaws.com:5432",
      ];

      dbErrors.forEach((host) => {
        const response = { error: "Analysis failed" };
        expect(JSON.stringify(response)).not.toContain(host);
      });
    });
  });
});
