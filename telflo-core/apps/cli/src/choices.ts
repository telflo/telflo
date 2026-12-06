/*
 * A flag's choices (`--type`, `--platform`, `--context`), listed for
 * commander's help and its usage check, and held to the API's own list at
 * compile time: the OpenAPI document's enum, through the client's generated
 * types. A value the API drops, or one it adds that the list lacks, fails
 * the typecheck, so the copy can't drift.
 */

type Missing<T extends string, V extends readonly string[]> = Exclude<T, V[number]>;

/** `values`, which must list every member of `T` and nothing else. */
export function everyOf<T extends string>() {
  return <const V extends readonly T[]>(values: V & ([Missing<T, V>] extends [never] ? unknown : { missing: Missing<T, V> })): V => values;
}
