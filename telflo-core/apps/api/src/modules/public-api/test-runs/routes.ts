import {
  ErrorResponseSchema,
  PublicQueuedTestRunSchema,
  PublicQueueTestRunRequestSchema,
  PublicTestRunSchema,
  type PublicTestRun,
} from "@telflo/contracts";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AnyTestRun } from "../../test-runs/repositories/test-run-repository.js";
import { apiActorOf } from "../actor.js";
import { requireApiTokenAuthentication } from "../authenticate-api-token.js";
import type { PublicApiArea } from "../area.js";

/*
 * The public surface's test runs, registered into the `/api/public/v1`
 * plugin (routes.ts), so each runs the token check, the per-token limit and
 * its access check first. Each goes through the shared test runs and test
 * files services (one instance, so the copy places, the runs' limiter and
 * the uploads' are counted once) as the token's user in its organization
 * (`apiActorOf`). Its OpenAPI fragment is `openapi/test-runs.yaml`.
 *
 * `POST /test-runs` checks the body (strict: exactly one source, the
 * pipeline's signal, exactly one of rules and useSavedRules, 400), then
 * hands it to the run request service (test-runs/run-request-service.ts),
 * which checks and queues it; a person's sample stays in their My Files, a
 * service account's is removed once the run holds its copy.
 *
 * The text, the sample and the rules are configuration text: they reach a
 * reply's body alone, never a log line, an error's message, an audit row or
 * a URL. The routes log nothing; the services log ids.
 */

const NO_STORE = "no-store";

/** The queue's body: a JSON-escaped 1 MiB sample, up to six times larger, beside a text and 20 rules. */
const QUEUE_BODY_LIMIT = 8 * 1024 * 1024;

const RunParamsSchema = z.object({ runId: z.string() });

/** The reads' refusals: a personal token's organization (400, 403), the token's 401, the 404s and the per-token limit. */
const readErrorResponses = {
  400: ErrorResponseSchema,
  401: ErrorResponseSchema,
  403: ErrorResponseSchema,
  404: ErrorResponseSchema,
  429: ErrorResponseSchema,
};

/** The queue's: a read token's 403, 413 for the body or the sample, 422 for the text, 503 while testing or the rules can't run. */
const queueErrorResponses = {
  ...readErrorResponses,
  413: ErrorResponseSchema,
  422: ErrorResponseSchema,
  503: ErrorResponseSchema,
};




/** Ended: succeeded, failed or validation_failed. */
const isEnded = (status: AnyTestRun["status"]) => status !== "queued" && status !== "running";

/** A run as the public surface answers it, from the stored run, one for one. */
function toPublicRun(run: AnyTestRun): PublicTestRun {
  const totalMs = run.timings?.totalMs;
  return {
    id: run.id,
    status: run.status,
    success: isEnded(run.status) ? run.status === "succeeded" : null,
    signal: run.signal,
    pipeline: run.pipeline,
    durationMs: typeof totalMs === "number" ? totalMs : null,
    collectorVersion: run.collectorVersion,
    distribution: run.collectorDistribution,
    // As the dispatcher stored them, within the contract's bounds; the reply's schema checks them.
    validationResults: run.validationResults as PublicTestRun["validationResults"],
    mutations: run.mutations as PublicTestRun["mutations"],
    compatibility: run.compatibility as PublicTestRun["compatibility"],
    errorMessage: run.errorMessage,
    createdAt: run.queuedAt.toISOString(),
  };
}

export const registerTestRunPublicRoutes: PublicApiArea = (api, { deps }) => {
  const { runs, requests } = deps.services.testRuns;
  const typed = api.withTypeProvider<ZodTypeProvider>();

  typed.post(
    "/test-runs",
    {
      config: { access: "write" },
      bodyLimit: QUEUE_BODY_LIMIT,
      schema: {
        body: PublicQueueTestRunRequestSchema,
        response: { 202: PublicQueuedTestRunSchema, ...queueErrorResponses },
      },
    },
    async (request, reply) => {
      const actor = apiActorOf(request);
      // A person's sample stays in their My Files; a service account has none.
      const keepSample = requireApiTokenAuthentication(request).kind !== "service_account";
      const { id: runId } = await requests.queue(actor, actor.context.organizationId, request.body, { keepSample });
      return reply.status(202).header("cache-control", NO_STORE).send({ id: runId, status: "queued" });
    },
  );

  typed.get(
    "/test-runs/:runId",
    {
      config: { access: "read" },
      schema: { params: RunParamsSchema, response: { 200: PublicTestRunSchema, ...readErrorResponses } },
    },
    async (request, reply) => {
      const actor = apiActorOf(request);
      const run = await runs.find(actor, actor.context.organizationId, request.params.runId);
      return reply.header("cache-control", NO_STORE).send(toPublicRun(run));
    },
  );

  // The output as text, never sniffed, never cached.
  typed.get(
    "/test-runs/:runId/output",
    // No response schema: the answer is a stream, and a refusal the envelope.
    { config: { access: "read" }, schema: { params: RunParamsSchema } },
    async (request, reply) => {
      const actor = apiActorOf(request);
      const { sizeBytes, stream } = await runs.openOutput(actor, actor.context.organizationId, request.params.runId);
      // The file stays open until the stream ends: a client that goes away first must not leave it open.
      const destroy = () => {
        if (!stream.destroyed) stream.destroy();
      };
      reply.raw.once("close", destroy);
      try {
        return await reply
          .header("content-type", "text/plain; charset=utf-8")
          .header("x-content-type-options", "nosniff")
          .header("cache-control", NO_STORE)
          .header("content-length", sizeBytes)
          .send(stream);
      } catch (error) {
        destroy();
        throw error;
      }
    },
  );
};
