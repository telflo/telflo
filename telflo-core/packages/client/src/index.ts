/*
 * @telflo/client: a typed client of the Telflo public API (`/api/public/v1`),
 * and the workflows the Telflo CLI and MCP server share.
 *
 * - generated/: the API's request and reply types, from its OpenAPI document.
 * - api/: TelfloApi, one method per operation, and createTelfloApi over fetch.
 * - workflows/: Workflows, the multi-step operations, over TelfloApi.
 * - spec/: the test spec format, and OTTL expressions given one a line.
 */

export type { components, operations, paths } from "./generated/openapi.js";
export {
  printableMessage,
  TelfloApiError,
  TelfloArgumentError,
  TelfloTransportError,
  type TelfloTransportErrorKind,
} from "./api/errors.js";
export { listAll, MAXIMUM_PAGES, PAGE_LIMIT, type Page } from "./api/paging.js";
export {
  createTelfloApi,
  PUBLIC_API_PREFIX,
  TELFLO_API_OPERATIONS,
  type BodyOf,
  type ConfigurationsApi,
  type FleetsApi,
  type FlowsApi,
  type HealthApi,
  type OrganizationsApi,
  type OttlApi,
  type ReplyOf,
  type SessionApi,
  type TelfloApi,
  type TelfloApiOptions,
  type TestRunsApi,
  type ValidationApi,
  type ValidationPipelinesApi,
} from "./api/telflo-api.js";
export { DEFAULT_TIMEOUT_MS, LONG_TIMEOUT_MS, type Sleep } from "./api/transport.js";
export { createWorkflows, type Workflows, type WorkflowDependencies } from "./workflows/workflows.js";
export {
  LABEL_WITH_VERSION_MESSAGE,
  type ConfigurationVersion,
  type PulledVersion,
  type PullVersionInput,
  type PushVersionInput,
  type PushVersionResult,
  type RulesOfInput,
  type ValidationErrorItem,
  type ValidationPipeline,
  type VersionChoice,
  type VersionRules,
} from "./workflows/configurations.js";
export type { CollectorOfInput, CollectorPin } from "./workflows/collector.js";
export {
  ASSIGN_NEEDS_GROUP_MESSAGE,
  GROUP_NEEDS_VERSION_MESSAGE,
  type AssignVersionInput,
  type CollectorGroup,
  type CreateGroupInput,
  type GroupVersion,
  type KubernetesRole,
} from "./workflows/fleets.js";
export {
  BACKOFF_AFTER_POLLS,
  BACKOFF_MULTIPLIER,
  DEFAULT_TEST_RUN_DURATION_SECONDS,
  ENDED_TEST_RUN_STATUSES,
  POLL_INTERVAL_MS,
  SAVED_RULES_NEED_VERSION_MESSAGE,
  SAVE_NEEDS_VERSION_NUMBER_MESSAGE,
  WAIT_MARGIN_SECONDS,
  type CollectorChoice,
  type RulesChoice,
  type RunCollector,
  type RunSource,
  type RunTestsInput,
  type SavedRules,
  type SaveRulesInput,
  type StartedRun,
  type TestRun,
  type TestRunStatus,
  type TextSource,
  type VersionSource,
  type WaitForRunOptions,
} from "./workflows/test-runs.js";
export { NoSuchVersion, RunTimedOut, SavedNotPublished } from "./workflows/errors.js";
export {
  convertRule,
  normalizeTestSpec,
  parseTestSpec,
  rulePlace,
  TestSpecError,
  type ParseTestSpecOptions,
  type TestSpec,
  type TestSpecRule,
} from "./spec/test-spec.js";
export { parseTestFile, readTestFileLinks, type NamedTest, type TestFile, type TestFileLinks } from "./spec/test-file.js";
export { parseStandardFile, StandardFileError, type StandardFile } from "./spec/standard-file.js";
export { splitExpressions } from "./spec/expressions.js";
export { specRuleRefusal } from "./spec/rule-refusal.js";
