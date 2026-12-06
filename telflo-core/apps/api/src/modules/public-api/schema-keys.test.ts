import * as contracts from "@telflo/contracts";
import { createDb, createPool } from "@telflo/db";
import type { FastifyInstance, RouteOptions } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { TEST_RATE_LIMITS } from "../../http/rate-limits.js";
import { createInMemoryMailer } from "../../mail/in-memory-mailer.js";
import { buildServer } from "../../server.js";
import { loadSettings } from "../../settings.js";
import { useFakeOpampServer } from "../../testing/opamp-server.js";
import { UNCALLED_FILE_STORE } from "../../testing/file-store.js";
import { UNCALLED_TESTING } from "../../testing/otelcol-testing.js";
import { UNCALLED_OTELCOL_VALIDATOR } from "../../testing/otelcol-validator.js";

/*
 * A public 400's details name each issue's path, and errors.ts shows a path
 * segment as itself only when it looks like a schema's camelCase key. That
 * holds only while no public schema takes KEYS from the caller: a record's
 * (z.record), a map's (z.map) or an object's catchall keys are caller text,
 * which a camelCase-shaped value would pass through. So every public schema
 * a caller's request is checked against is walked, the contracts'
 * request-side Public…Schema exports (requests, queries, params, a
 * version's number, a pipeline's name) and the body, query, params and
 * headers schemas the real server's public routes register, and none may
 * hold one. Replies aren't validated against the caller, so a reply's
 * record (a run's mutation details) is outside.
 */

const opamp = useFakeOpampServer();

const ADVICE =
  "a public schema takes keys from the caller: mask such keys in errors.ts' publicValidationDetails before adding it";

/** The places in `schema` (a dotted trail) that take keys from the caller. */
function callerKeyedPlaces(schema: z.ZodType, trail = "", seen = new Set<z.ZodType>()): string[] {
  if (seen.has(schema)) return [];
  seen.add(schema);
  const walk = (inner: z.core.$ZodType, step: string) => callerKeyedPlaces(inner as z.ZodType, `${trail}${step}`, seen);
  if (schema instanceof z.ZodRecord || schema instanceof z.ZodMap) return [trail || "(root)"];
  if (schema instanceof z.ZodObject) {
    const places: string[] = [];
    // A strict object's catchall is never; a stripping one has none.
    const catchall = schema.def.catchall;
    if (catchall !== undefined && !(catchall instanceof z.ZodNever)) places.push(`${trail}.(catchall)`);
    for (const [key, value] of Object.entries(schema.shape)) places.push(...walk(value, `.${key}`));
    return places;
  }
  if (schema instanceof z.ZodArray) return walk(schema.element, "[]");
  if (schema instanceof z.ZodSet) return walk(schema.def.valueType, "[]");
  if (schema instanceof z.ZodTuple) {
    const items = schema.def.items.flatMap((item, index) => walk(item, `[${index}]`));
    return schema.def.rest === null ? items : [...items, ...walk(schema.def.rest, "[]")];
  }
  if (schema instanceof z.ZodUnion) return schema.options.flatMap((option, index) => walk(option, `|${index}`));
  if (schema instanceof z.ZodIntersection) return [...walk(schema.def.left, "&0"), ...walk(schema.def.right, "&1")];
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable || schema instanceof z.ZodNonOptional) return walk(schema.def.innerType, "");
  if (schema instanceof z.ZodDefault || schema instanceof z.ZodPrefault || schema instanceof z.ZodCatch || schema instanceof z.ZodReadonly) {
    return walk(schema.def.innerType, "");
  }
  if (schema instanceof z.ZodPipe) return [...walk(schema.def.in, ""), ...walk(schema.def.out, "")];
  if (schema instanceof z.ZodLazy) return walk(schema.def.getter(), "");
  if (schema instanceof z.ZodPromise) return walk(schema.def.innerType, "");
  return [];
}

describe("no public schema takes keys from the caller", () => {
  const routeSchemas: Array<[string, z.ZodType]> = [];
  let server: FastifyInstance;
  let destroy: () => Promise<void>;

  beforeAll(async () => {
    const settings = loadSettings(process.env);
    const db = createDb(createPool(settings.databaseUrl));
    destroy = () => db.destroy();
    server = buildServer({
      opampServer: opamp.client,
      otelcolValidator: UNCALLED_OTELCOL_VALIDATOR,
      fileStore: UNCALLED_FILE_STORE,
      testing: UNCALLED_TESTING,
      settings,
      db,
      mailer: createInMemoryMailer(),
      rateLimits: TEST_RATE_LIMITS,
    });
    // Before ready: the public plugin registers its routes as the server readies, under this root hook too.
    server.addHook("onRoute", (route: RouteOptions) => {
      if (!route.url.toLowerCase().startsWith("/api/public/v1")) return;
      const schema = (route.schema ?? {}) as Record<string, unknown>;
      for (const part of ["body", "querystring", "params", "headers"]) {
        if (schema[part] instanceof z.ZodType) routeSchemas.push([`${String(route.method)} ${route.url} ${part}`, schema[part]]);
      }
    });
    await server.ready();
  });

  afterAll(async () => {
    await server.close();
    await destroy();
  });

  it("the walk finds a record, a map and a catchall wherever they sit", () => {
    const sample = z
      .strictObject({
        labels: z.record(z.string(), z.string()).optional(),
        rules: z.array(z.object({ byName: z.map(z.string(), z.number()) })),
        extra: z.object({ name: z.string() }).catchall(z.string()),
        choice: z.union([z.object({ a: z.string() }), z.object({ b: z.lazy(() => z.record(z.string(), z.number())) })]),
        piped: z.string().transform((value) => value.length),
      });
    expect(callerKeyedPlaces(sample).sort()).toEqual([".choice|1.b", ".extra.(catchall)", ".labels", ".rules[].byName"]);
    expect(callerKeyedPlaces(z.strictObject({ a: z.string(), b: z.array(z.number()) }))).toEqual([]);
    expect(callerKeyedPlaces(z.looseObject({ a: z.string() }))).toEqual([".(catchall)"]);
  });

  it("holds for every request-side Public…Schema the contracts export", () => {
    const schemas = (Object.entries(contracts) as Array<[string, unknown]>).flatMap(([name, value]): Array<[string, z.ZodType]> =>
      /^Public.*(Request|Query|Params|Number|Name)Schema$/.test(name) && value instanceof z.ZodType ? [[name, value]] : [],
    );
    expect(schemas.length).toBeGreaterThan(10);
    const offenders = schemas.flatMap(([name, schema]) => callerKeyedPlaces(schema).map((place) => `${name}${place}`));
    expect(offenders, ADVICE).toEqual([]);
  });

  it("holds for the body, query, params and headers of every route the real server registers under /api/public/v1", () => {
    expect(routeSchemas.length).toBeGreaterThan(10);
    const offenders = routeSchemas.flatMap(([name, schema]) => callerKeyedPlaces(schema).map((place) => `${name}${place}`));
    expect(offenders, ADVICE).toEqual([]);
  });
});
